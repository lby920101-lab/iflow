import { randomUUID } from 'node:crypto';
import {
  ChannelCreateSchema,
  ChannelHumanMemberAddSchema,
  ChannelInterruptSchema,
  ChannelMemberAddSchema,
  ChannelMemberPatchSchema,
  ChannelPatchSchema,
  DEFAULT_CHANNEL_MSG_LIMIT,
  MessageSendSchema,
  SYSTEM_SENDER,
  USER_SENDER,
  channelOverflowWarning,
  hasMentionAll,
  messageSearchMode,
  resolveMentions,
  shouldDeliver,
  toFtsMatchExpression,
  toLikePattern,
  type Channel,
  type ChannelHumanMember,
  type ChannelInterruptInput,
  type ChannelInterruptResponse,
  type ChannelMember,
  type ChannelPatchInput,
  type Message,
  type MessageSearchHit,
  type MessageSendInput,
  type Project,
  type Worker,
} from '@iflow/shared';
import type { Logger } from '../logger.js';
import type { DispatchService } from './dispatch.js';
import type { CommandService } from './commands.js';
import { enqueueCommandInTransaction } from './commands.js';
import { DomainError } from './errors.js';
import type { ProjectService } from './projects.js';
import type { WorkerService } from './workers.js';
import type { ProjectStore } from '../store/project.js';
import {
  createChannelRepository,
  type ChannelRepository,
  type MessagePageQuery,
} from '../store/channels.js';
import { createWorkerRepository } from '../store/worker.js';
import { createHumanRepository } from '../store/human.js';
import { withTransaction } from '../store/transaction.js';

export interface ChannelServiceOptions {
  /** 测试注入时钟；默认 Date.now。 */
  now?: () => number;
}

export interface MessageListQuery {
  q?: string;
  sender?: string;
  since?: string;
  until?: string;
  beforeSeq?: number;
  afterSeq?: number;
  limit?: number;
}

export interface MessageListResult {
  items: Message[];
  nextCursor: string | null;
}

export interface MessageSearchResult {
  items: MessageSearchHit[];
  nextCursor: string | null;
  mode: 'trigram' | 'like' | 'none';
}

export interface MessageSendResult {
  message: Message;
  /** 实际入队（扇出）的工人；silent/未命中成员不在其中。 */
  deliveredTo: string[];
}

interface ChannelContext {
  project: Project;
  store: ProjectStore;
  repo: ChannelRepository;
}

/**
 * 频道域（P3 T3.1–T3.6）。
 *
 * - 发送：鉴权 → 上限判定 → 落库 → 扇出（失败不影响落库）；
 * - 超限：同一个 `BEGIN IMMEDIATE` 里中断运行中成员、写一条系统警告、归档；
 * - 归档只读：列表/检索仍可读，写入一律 409 `channel_archived`。
 */
export class ChannelService {
  private readonly now: () => number;

  constructor(
    private readonly deps: {
      projects: ProjectService;
      workers: WorkerService;
      dispatch: DispatchService;
      commands: CommandService;
      logger: Logger;
    },
    options: ChannelServiceOptions = {},
  ) {
    this.now = options.now ?? (() => Date.now());
  }

  create(slug: string, raw: unknown): Channel {
    const { project, store, repo } = this.writableContext(slug);
    const input = parse(ChannelCreateSchema, raw);
    if (repo.findChannelByName(input.name)) {
      throw DomainError.conflict(`频道名已存在: ${input.name}`, { name: input.name });
    }
    const createdBy = input.createdBy ?? USER_SENDER;
    if (createdBy !== USER_SENDER) this.requireWorker(project, createdBy);

    const memberIds = [...new Set(input.memberIds ?? [])];
    for (const workerId of memberIds) this.requireWorker(project, workerId);
    if (createdBy !== USER_SENDER) memberIds.unshift(createdBy);
    const uniqueMembers = [...new Set(memberIds)];
    const now = this.nowIso();

    const channel = withTransaction(store.db, () => {
      const created = repo.insertChannel({
        id: randomUUID(),
        name: input.name,
        topic: input.topic ?? null,
        msgLimit: input.msgLimit ?? DEFAULT_CHANNEL_MSG_LIMIT,
        createdBy,
        createdAt: now,
      });
      for (const workerId of uniqueMembers) {
        repo.insertMember(created.id, {
          workerId,
          listenLevel: 'full',
          joinedAt: now,
          updatedBy: createdBy,
          updatedAt: now,
        });
      }
      store.appendEvent('channel.created', {
        channelId: created.id,
        name: created.name,
        msgLimit: created.msgLimit,
        memberIds: uniqueMembers,
        createdBy,
      });
      return created;
    });
    this.deps.logger.info('channel created', {
      project: slug,
      channelId: channel.id,
      name: channel.name,
      members: uniqueMembers.length,
    });
    return channel;
  }

  list(slug: string, includeArchived = true): Channel[] {
    return this.context(slug).repo.listChannels(includeArchived);
  }

  get(slug: string, channelId: string): Channel {
    return this.requireChannel(this.context(slug).repo, channelId);
  }

  patch(slug: string, channelId: string, raw: unknown): Channel {
    const { store, repo } = this.writableContext(slug);
    const current = this.requireActive(repo, channelId);
    const patch: ChannelPatchInput = parse(ChannelPatchSchema, raw);
    if (Object.keys(patch).length === 0) return current;
    if (patch.name !== undefined && patch.name !== current.name && repo.findChannelByName(patch.name)) {
      throw DomainError.conflict(`频道名已存在: ${patch.name}`, { name: patch.name });
    }
    if (patch.msgLimit !== undefined && patch.msgLimit < current.msgCount) {
      throw DomainError.validation(`msgLimit 不能小于已有消息数（${current.msgCount}）`, {
        msgLimit: patch.msgLimit,
        msgCount: current.msgCount,
      });
    }

    const updated = withTransaction(store.db, () => {
      const next = repo.updateChannel(channelId, patch);
      if (!next) throw DomainError.notFound(`频道不存在: ${channelId}`, { channelId });
      store.appendEvent('channel.updated', { channelId, fields: Object.keys(patch) });
      return next;
    });
    return updated;
  }

  /** 手动归档：幂等；频道历史保留，可检索。 */
  archive(slug: string, channelId: string, actorId = USER_SENDER): Channel {
    const { store, repo } = this.writableContext(slug);
    const current = this.requireChannel(repo, channelId);
    if (current.status === 'archived') return current;
    const now = this.nowIso();
    const archived = withTransaction(store.db, () => {
      const changed = repo.archiveChannel(channelId, now);
      if (changed) {
        store.appendEvent('channel.archived', { channelId, reason: 'manual', actorId });
      }
      return repo.findChannel(channelId) ?? current;
    });
    this.deps.logger.info('channel archived', { project: slug, channelId, actorId });
    return archived;
  }

  /** 频道级强制中断（T3.5）：给所有 running 成员入队 interrupt 指令。 */
  interrupt(slug: string, channelId: string, raw: unknown): ChannelInterruptResponse {
    const { project, store, repo } = this.context(slug);
    this.requireChannel(repo, channelId);
    const input: ChannelInterruptInput = parse(ChannelInterruptSchema, raw);
    const actorId = input.actorId ?? USER_SENDER;
    const reason = input.reason ?? 'channel_interrupt';
    const now = this.nowIso();
    const workerRepo = createWorkerRepository(store.db, project.id);

    const result = withTransaction(store.db, () => {
      const interrupted: string[] = [];
      const commandIds: string[] = [];
      for (const member of repo.listMembers(channelId)) {
        const worker = workerRepo.find(member.workerId);
        if (!worker || worker.status !== 'running') continue;
        const command = enqueueCommandInTransaction(store, project.id, {
          workerId: member.workerId,
          kind: 'interrupt',
          reason,
          createdAt: now,
        });
        interrupted.push(member.workerId);
        commandIds.push(command.id);
      }
      store.appendEvent('channel.interrupted', {
        channelId,
        actorId,
        reason,
        workerIds: interrupted,
        commandIds,
      });
      return { channelId, interrupted, commandIds };
    });
    this.deps.commands.wake();
    this.deps.logger.info('channel interrupted', {
      project: slug,
      channelId,
      actorId,
      workers: result.interrupted.length,
    });
    return result;
  }

  members(slug: string, channelId: string): ChannelMember[] {
    const { repo } = this.context(slug);
    this.requireChannel(repo, channelId);
    return repo.listMembers(channelId);
  }

  addMember(slug: string, channelId: string, raw: unknown): ChannelMember {
    const { project, store, repo } = this.writableContext(slug);
    this.requireActive(repo, channelId);
    const input = parse(ChannelMemberAddSchema, raw);
    this.requireWorker(project, input.workerId);
    const now = this.nowIso();
    const member = withTransaction(store.db, () => {
      const created = repo.insertMember(channelId, {
        workerId: input.workerId,
        listenLevel: input.listenLevel ?? 'full',
        joinedAt: now,
        updatedBy: null,
        updatedAt: null,
      });
      store.appendEvent('channel.member_added', {
        channelId,
        workerId: created.workerId,
        listenLevel: created.listenLevel,
      });
      return created;
    });
    return member;
  }

  /** 监听级别变更（T3.3 / D8）：无审批，但 who/when/from→to 全量审计。 */
  setListenLevel(slug: string, channelId: string, workerId: string, raw: unknown): ChannelMember {
    const { project, store, repo } = this.writableContext(slug);
    this.requireActive(repo, channelId);
    const input = parse(ChannelMemberPatchSchema, raw);
    const current = repo.findMember(channelId, workerId);
    if (!current) throw DomainError.notFound(`工人 ${workerId} 不是频道成员`, { channelId, workerId });
    const updatedBy = input.updatedBy ?? workerId;
    if (input.updatedBy !== undefined && input.updatedBy !== USER_SENDER) this.requireWorker(project, input.updatedBy);
    if (current.listenLevel === input.listenLevel) return current;

    const now = this.nowIso();
    const member = withTransaction(store.db, () => {
      const next = repo.updateMemberLevel(channelId, workerId, input.listenLevel, updatedBy, now);
      if (!next) throw DomainError.notFound(`工人 ${workerId} 不是频道成员`, { channelId, workerId });
      store.appendEvent('channel.listen_level_changed', {
        channelId,
        workerId,
        from: current.listenLevel,
        to: next.listenLevel,
        updatedBy,
        at: now,
      });
      return next;
    });
    this.deps.logger.info('channel listen level changed', {
      project: slug,
      channelId,
      workerId,
      from: current.listenLevel,
      to: member.listenLevel,
      updatedBy,
    });
    return member;
  }

  removeMember(slug: string, channelId: string, workerId: string): void {
    const { store, repo } = this.writableContext(slug);
    this.requireActive(repo, channelId);
    const removed = withTransaction(store.db, () => {
      const changed = repo.removeMember(channelId, workerId);
      if (changed) store.appendEvent('channel.member_removed', { channelId, workerId });
      return changed;
    });
    if (!removed) throw DomainError.notFound(`工人 ${workerId} 不是频道成员`, { channelId, workerId });
  }

  /* ---------------- 人工账号成员（P9） ---------------- */

  listHumanMembers(slug: string, channelId: string): ChannelHumanMember[] {
    const { project, store, repo } = this.context(slug);
    this.requireChannel(repo, channelId);
    return createHumanRepository(store.db, project.id).listChannelHumans(channelId);
  }

  addHumanMember(slug: string, channelId: string, raw: unknown): ChannelHumanMember {
    const { project, store, repo } = this.writableContext(slug);
    this.requireActive(repo, channelId);
    const input = parse(ChannelHumanMemberAddSchema, raw);
    const humanRepo = createHumanRepository(store.db, project.id);
    if (!humanRepo.find(input.humanId)) {
      throw DomainError.notFound(`人工账号不存在: ${input.humanId}`, { humanId: input.humanId });
    }
    const now = this.nowIso();
    const member = withTransaction(store.db, () => {
      const created = humanRepo.addChannelHuman(channelId, input.humanId, now);
      store.appendEvent('channel.human_added', { channelId, humanId: created.humanId });
      return created;
    });
    this.deps.logger.info('channel human added', { project: slug, channelId, humanId: member.humanId });
    return member;
  }

  removeHumanMember(slug: string, channelId: string, humanId: string): void {
    const { project, store, repo } = this.writableContext(slug);
    this.requireActive(repo, channelId);
    const removed = withTransaction(store.db, () => {
      const changed = createHumanRepository(store.db, project.id).removeChannelHuman(channelId, humanId);
      if (changed) store.appendEvent('channel.human_removed', { channelId, humanId });
      return changed;
    });
    if (!removed) throw DomainError.notFound(`人工账号 ${humanId} 不是频道成员`, { channelId, humanId });
  }

  /**
   * 发送（T3.2）：鉴权 → 上限 → 落库 → 扇出。
   * 扇出失败只记日志，不回滚消息（投递与落库解耦）。
   */
  send(slug: string, channelId: string, raw: unknown): MessageSendResult {
    const { project, store, repo } = this.writableContext(slug);
    const channel = this.requireChannel(repo, channelId);
    if (channel.status === 'archived') throw this.archivedError(channel);
    const input: MessageSendInput = parse(MessageSendSchema, raw);
    const sender = input.sender ?? USER_SENDER;
    const humanRepo = createHumanRepository(store.db, project.id);
    let kind: 'user' | 'worker' | 'human';
    let senderName: string;
    if (sender === USER_SENDER) {
      kind = 'user';
      senderName = '用户';
    } else {
      const worker = createWorkerRepository(store.db, project.id).find(sender);
      if (worker) {
        kind = 'worker';
        senderName = worker.name;
        if (!repo.findMember(channelId, sender)) {
          throw DomainError.forbidden(`工人 ${sender} 不是频道成员，不能发送消息`, { channelId, workerId: sender });
        }
      } else {
        const human = humanRepo.find(sender);
        if (!human) throw DomainError.notFound(`发件人不存在: ${sender}`, { sender });
        kind = 'human';
        senderName = human.name;
        if (!humanRepo.findChannelHuman(channelId, sender)) {
          throw DomainError.forbidden(`人工账号 ${sender} 不是频道成员，不能发送消息`, { channelId, humanId: sender });
        }
      }
    }
    if (input.kind !== undefined && input.kind !== kind) {
      throw DomainError.validation('sender 与 kind 不匹配', { sender, kind: input.kind });
    }

    const refs = [...new Set(input.refs ?? [])];
    if (refs.length > 0) {
      const found = repo.findMessagesByIds(channelId, refs);
      if (found.length !== refs.length) {
        throw DomainError.validation('引用的消息不在该频道内', { refs });
      }
    }

    const mentionAll = hasMentionAll(input.body);
    // P1：全体广播只允许 user/human；工人误触直接 403，且在事务之前，
    // 因此不落库、不分配 seq、不 fanOut（定位是防误触，不是鉴权）。
    if (mentionAll && kind === 'worker') {
      throw DomainError.mentionAllForbidden('含全体广播标记，工人无权限；删除后逐个 @ 重发', {
        channelId,
        workerId: sender,
      });
    }
    const broadcastIds = mentionAll
      ? repo.listMembers(channelId).map((member) => member.workerId).filter((id) => id !== sender)
      : [];
    const mentioned = [
      ...new Set([
        ...broadcastIds,
        ...resolveMentions(input.body, [
          ...this.deps.workers.list(slug).map((worker) => ({ id: worker.id, name: worker.name })),
          ...humanRepo.list().map((human) => ({ id: human.id, name: human.name })),
        ]),
      ]),
    ];
    const now = this.nowIso();
    const outcome = withTransaction(store.db, () => {
      const current = repo.findChannel(channelId);
      if (!current) throw DomainError.notFound(`频道不存在: ${channelId}`, { channelId });
      if (current.status === 'archived') return { kind: 'archived' as const };
      if (current.msgCount + 1 > current.msgLimit) {
        this.overflowInTransaction(project, store, repo, current, now);
        return { kind: 'overflow' as const };
      }
      const seq = repo.allocateSeq(channelId);
      const message = repo.insertMessage({
        id: randomUUID(),
        channelId,
        seq,
        sender,
        kind,
        body: input.body,
        mentions: mentioned,
        refs,
        createdAt: now,
      });
      repo.incrementMsgCount(channelId, 1);
      store.appendEvent('message.created', {
        messageId: message.id,
        channelId,
        seq: message.seq,
        sender: message.sender,
        kind: message.kind,
        mentions: message.mentions,
      });
      return { kind: 'ok' as const, message };
    });

    if (outcome.kind === 'overflow') {
      throw this.archivedError(this.requireChannel(repo, channelId));
    }
    if (outcome.kind === 'archived') throw this.archivedError(channel);

    const deliveredTo = this.fanOut(slug, repo, channel, outcome.message, senderName);
    this.deps.logger.info('message sent', {
      project: slug,
      channelId,
      messageId: outcome.message.id,
      seq: outcome.message.seq,
      deliveredTo: deliveredTo.length,
    });
    return { message: outcome.message, deliveredTo };
  }

  listMessages(slug: string, channelId: string, query: MessageListQuery = {}): MessageListResult | MessageSearchResult {
    const { repo } = this.context(slug);
    this.requireChannel(repo, channelId);
    const normalized = normalizeQuery(query);
    const mode = normalized.q === undefined ? 'none' : messageSearchMode(normalized.q);
    if (mode === 'none') {
      const page = repo.listMessages(channelId, normalized);
      return paginate(page, normalized.limit);
    }
    const searchQuery = {
      ...normalized,
      mode,
      raw: normalized.q ?? '',
      ...(mode === 'trigram'
        ? { match: toFtsMatchExpression(normalized.q ?? '') }
        : { like: toLikePattern(normalized.q ?? '') }),
    };
    const hits = repo.searchMessages(channelId, searchQuery);
    const page = paginateSearch(hits, normalized.limit);
    return { items: page.items, nextCursor: page.nextCursor, mode };
  }

  /**
   * 超限原子事务（T3.4 / D6）：归档 + 一条写死警告 + 中断所有 running 成员。
   * 重复触发由 `archiveChannel` 的 CAS 挡住：只有一次归档、一条警告。
   */
  private overflowInTransaction(
    project: Project,
    store: ProjectStore,
    repo: ChannelRepository,
    channel: Channel,
    now: string,
  ): void {
    const changed = repo.archiveChannel(channel.id, now);
    if (!changed) return;
    const seq = repo.allocateSeq(channel.id);
    const warning = repo.insertMessage({
      id: randomUUID(),
      channelId: channel.id,
      seq,
      sender: SYSTEM_SENDER,
      kind: 'system',
      body: channelOverflowWarning(channel.id),
      mentions: [],
      refs: [],
      createdAt: now,
    });
    store.appendEvent('channel.archived', { channelId: channel.id, reason: 'overflow' });
    store.appendEvent('message.created', {
      messageId: warning.id,
      channelId: channel.id,
      seq: warning.seq,
      sender: warning.sender,
      kind: warning.kind,
      mentions: [],
    });

    const workerRepo = createWorkerRepository(store.db, project.id);
    for (const member of repo.listMembers(channel.id)) {
      const worker = workerRepo.find(member.workerId);
      if (!worker || worker.status !== 'running') continue;
      const command = enqueueCommandInTransaction(store, project.id, {
        workerId: member.workerId,
        kind: 'interrupt',
        reason: 'channel_overflow',
        createdAt: now,
      });
      store.appendEvent('channel.interrupted', {
        channelId: channel.id,
        workerId: member.workerId,
        commandId: command.id,
        reason: 'channel_overflow',
      });
    }
    this.deps.commands.wake();
  }

  /** 投递桥（T3.2）：按三档监听扇出到成员 work_request；失败不回滚消息。 */
  private fanOut(
    slug: string,
    repo: ChannelRepository,
    channel: Channel,
    message: Message,
    senderName: string,
  ): string[] {
    const mentioned = new Set(message.mentions);
    const workersById = new Map(this.deps.workers.list(slug).map((worker) => [worker.id, worker]));
    const recipients = repo
      .listMembers(channel.id)
      .filter((member) => member.workerId !== message.sender)
      .filter((member) => shouldDeliver(member.listenLevel, mentioned.has(member.workerId)));
    const deliveredTo: string[] = [];
    for (const member of recipients) {
      const roleplay = workersById.get(member.workerId)?.roleplay;
      const style = roleplay?.enabled ? (roleplay.style ?? '').trim() : '';
      // P17：roleplay 只进频道派工文本，不进会话 setup；技术判断/工具/卡片保持原样。
      const roleplayHint = style.length > 0
        ? `【频道表达风格】${style}\n（只影响你在这个频道里的表达方式；技术判断、工具调用、卡片/代码/评审内容保持专业原样。目标是让人类同事一眼看懂。）\n\n`
        : '';
      const text = [
        `${roleplayHint}【频道 ${channel.name}（${channel.id}）· #${message.seq}】${senderName}: ${message.body}`,
        `回复请用 message_send 工具（channelId=${channel.id}）。`,
      ].join('\n');
      try {
        this.deps.dispatch.enqueue(slug, {
          workerId: member.workerId,
          source: 'channel',
          sourceRef: message.id,
          priority: mentioned.has(member.workerId) ? 'interactive' : 'batch',
          dedupeKey: `channel:${message.id}:${member.workerId}`,
          payload: {
            text,
            channelId: channel.id,
            channelName: channel.name,
            messageId: message.id,
            seq: message.seq,
            sender: message.sender,
            senderName,
            mentions: message.mentions,
            roleplayStyle: style.length > 0 ? style : null,
          },
        });
        deliveredTo.push(member.workerId);
      } catch (error) {
        this.deps.logger.warn('channel fan-out failed', {
          project: slug,
          channelId: channel.id,
          messageId: message.id,
          workerId: member.workerId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return deliveredTo;
  }

  private archivedError(channel: Channel): DomainError {
    return DomainError.channelArchived(`频道已归档，不能写入: ${channel.id}`, {
      channelId: channel.id,
      status: channel.status,
    });
  }

  private context(slug: string): ChannelContext {
    const project = this.deps.projects.get(slug);
    const store = this.deps.projects.projectStore(project);
    return { project, store, repo: createChannelRepository(store.db, project.id) };
  }

  private writableContext(slug: string): ChannelContext {
    const context = this.context(slug);
    if (context.project.archivedAt !== null) {
      throw DomainError.archived(`项目已归档，不能修改频道: ${slug}`, { slug });
    }
    return context;
  }

  private requireChannel(repo: ChannelRepository, channelId: string): Channel {
    const channel = repo.findChannel(channelId);
    if (!channel) throw DomainError.notFound(`频道不存在: ${channelId}`, { channelId });
    return channel;
  }

  private requireActive(repo: ChannelRepository, channelId: string): Channel {
    const channel = this.requireChannel(repo, channelId);
    if (channel.status === 'archived') throw this.archivedError(channel);
    return channel;
  }

  private requireWorker(project: Project, workerId: string): Worker {
    const store = this.deps.projects.projectStore(project);
    const worker = createWorkerRepository(store.db, project.id).find(workerId);
    if (!worker) throw DomainError.notFound(`工人不存在: ${workerId}`, { workerId });
    return worker;
  }

  private nowIso(): string {
    return new Date(this.now()).toISOString();
  }
}

function normalizeQuery(query: MessageListQuery): MessagePageQuery & { q?: string } {
  const limit = query.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw DomainError.badRequest('limit 必须是 1–200 的整数', { limit });
  }
  if (query.beforeSeq !== undefined && query.afterSeq !== undefined) {
    throw DomainError.badRequest('beforeSeq 与 afterSeq 不能同时使用');
  }
  for (const [name, value] of [
    ['beforeSeq', query.beforeSeq],
    ['afterSeq', query.afterSeq],
  ] as const) {
    if (value !== undefined && (!Number.isInteger(value) || value < 0)) {
      throw DomainError.badRequest(`${name} 必须是非负整数`, { [name]: value });
    }
  }
  for (const [name, value] of [
    ['since', query.since],
    ['until', query.until],
  ] as const) {
    if (value !== undefined && Number.isNaN(Date.parse(value))) {
      throw DomainError.badRequest(`${name} 必须是 ISO-8601 时间`, { [name]: value });
    }
  }
  const q = query.q?.trim();
  if (q !== undefined && q.length > 200) throw DomainError.badRequest('检索词过长（≤200）');
  return {
    ...(typeof query.sender === 'string' && query.sender.length > 0 ? { sender: query.sender } : {}),
    ...(query.since === undefined ? {} : { since: query.since }),
    ...(query.until === undefined ? {} : { until: query.until }),
    ...(query.beforeSeq === undefined ? {} : { beforeSeq: query.beforeSeq }),
    ...(query.afterSeq === undefined ? {} : { afterSeq: query.afterSeq }),
    limit,
    ...(q === undefined || q.length === 0 ? {} : { q }),
  };
}

function paginate<T extends { seq: number }>(
  rows: T[],
  limit: number,
): { items: T[]; nextCursor: string | null } {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items.at(-1);
  return { items, nextCursor: hasMore && last ? String(last.seq) : null };
}

function paginateSearch(
  rows: MessageSearchHit[],
  limit: number,
): { items: MessageSearchHit[]; nextCursor: string | null } {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items.at(-1);
  return { items, nextCursor: hasMore && last ? String(last.message.seq) : null };
}

function parse<T>(
  schema: { safeParse(value: unknown): { success: true; data: T } | { success: false; error: unknown } },
  value: unknown,
): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issues = (result.error as { issues?: Array<{ path: Array<string | number>; message: string }> }).issues ?? [];
  throw DomainError.validation(
    '请求参数校验失败',
    issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
  );
}
