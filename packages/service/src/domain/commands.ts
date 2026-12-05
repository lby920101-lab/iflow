import { randomUUID } from 'node:crypto';
import {
  DEFAULT_COMMAND_LONG_POLL_MS,
  DEFAULT_COMMAND_REDELIVERY_MS,
  ERROR_CODES,
  type DispatchCommand,
  type DispatchCommandAckResponse,
  type DispatchCommandKind,
  type Project,
} from '@iflow/shared';
import type { Logger } from '../logger.js';
import type { ProjectStore } from '../store/project.js';
import { createDispatchCommandRepository } from '../store/commands.js';
import type { DispatchCommandRepository } from '../store/commands.js';
import { withTransaction } from '../store/transaction.js';
import { DomainError } from './errors.js';
import type { ProjectService } from './projects.js';
import type { WorkerService } from './workers.js';

export interface CommandServiceOptions {
  /** 长轮询上限；默认 25s。 */
  longPollMaxMs?: number;
  /** delivered 未 ack 的重投间隔；默认 10s。 */
  redeliveryMs?: number;
  /** 一次最多取多少条（插件逐个执行）；默认 10。 */
  batchSize?: number;
  /** 测试注入时钟；默认 Date.now。 */
  now?: () => number;
}

export interface EnqueueCommandInput {
  workerId: string;
  kind: DispatchCommandKind;
  reason?: string | null;
}

/**
 * 服务 → 插件指令通道（P3 T3.0 / D15）。
 *
 * 与事件流分开：定向到工人、长轮询取走、ack 前可重投、按 id 幂等。
 * 超限中断（T3.4）、频道级强制中断（T3.5）、P4 预算中止共用本服务。
 */
export class CommandService {
  private readonly options: Required<CommandServiceOptions>;
  private readonly waiters = new Set<() => void>();

  constructor(
    private readonly deps: {
      projects: ProjectService;
      workers: WorkerService;
      logger: Logger;
    },
    options: CommandServiceOptions = {},
  ) {
    this.options = {
      longPollMaxMs: options.longPollMaxMs ?? DEFAULT_COMMAND_LONG_POLL_MS,
      redeliveryMs: options.redeliveryMs ?? DEFAULT_COMMAND_REDELIVERY_MS,
      batchSize: options.batchSize ?? 10,
      now: options.now ?? (() => Date.now()),
    };
  }

  /** 内部入口：频道超限/强制中断/预算中止调用；插件离线时保持 queued。 */
  enqueue(slug: string, input: EnqueueCommandInput): DispatchCommand {
    const project = this.writableProject(slug);
    const worker = this.deps.workers.get(slug, input.workerId);
    const store = this.deps.projects.projectStore(project);
    const repo = createDispatchCommandRepository(store.db, project.id);
    const now = new Date(this.options.now()).toISOString();

    const command = withTransaction(store.db, () => {
      const created = repo.insert({
        id: randomUUID(),
        workerId: worker.id,
        kind: input.kind,
        reason: input.reason ?? null,
        createdAt: now,
      });
      store.appendEvent('dispatch_command/queued', {
        commandId: created.id,
        workerId: created.workerId,
        kind: created.kind,
        reason: created.reason,
      });
      return created;
    });
    this.notify();
    this.deps.logger.info('dispatch command queued', {
      project: slug,
      commandId: command.id,
      workerId: command.workerId,
      kind: command.kind,
    });
    return command;
  }

  /**
   * `GET /commands?workerId=&waitMs=`：长轮询取可投递指令。
   * 超时返回空数组（路由映射 204）；返回前在同一事务里标 delivered。
   */
  async poll(
    slug: string,
    workerId: string,
    waitMsRaw: number | undefined,
    signal?: AbortSignal,
  ): Promise<DispatchCommand[]> {
    const project = this.deps.projects.get(slug);
    const worker = this.deps.workers.get(slug, workerId);
    const store = this.deps.projects.projectStore(project);
    const waitMs = Math.min(
      waitMsRaw === undefined ? this.options.longPollMaxMs : waitMsRaw,
      this.options.longPollMaxMs,
    );
    const deadline = this.options.now() + Math.max(0, waitMs);

    for (;;) {
      this.assertOpen(signal);
      const delivered = this.tryTake(store, project.id, worker.id);
      if (delivered.length > 0) return delivered;
      const now = this.options.now();
      if (now >= deadline) return [];
      await this.waitForWake(Math.min(Math.max(1, deadline - now), 1_000), signal);
    }
  }

  /** `POST /commands/{id}/ack`：重复 ack 幂等，只补时间戳。 */
  ack(slug: string, commandId: string): DispatchCommandAckResponse {
    const project = this.writableProject(slug);
    const store = this.deps.projects.projectStore(project);
    const repo = createDispatchCommandRepository(store.db, project.id);
    const existing = repo.find(commandId);
    if (!existing) throw DomainError.notFound(`指令不存在: ${commandId}`, { commandId });
    if (existing.status === 'acked') return { command: existing, changed: false };

    const now = new Date(this.options.now()).toISOString();
    const command = withTransaction(store.db, () => {
      const acked = repo.ack(commandId, now);
      if (!acked) throw DomainError.notFound(`指令不存在: ${commandId}`, { commandId });
      store.appendEvent('dispatch_command/acked', {
        commandId: acked.id,
        workerId: acked.workerId,
        kind: acked.kind,
      });
      return acked;
    });
    this.deps.logger.info('dispatch command acked', {
      project: slug,
      commandId: command.id,
      workerId: command.workerId,
      kind: command.kind,
    });
    return { command, changed: true };
  }

  /** 供 T3.4/T3.5 在事务提交后唤醒长轮询（事务内用 `enqueueCommandInTransaction`）。 */
  wake(): void {
    this.notify();
  }

  /** 指令视图（UI/测试）；按工人可选过滤。 */
  list(slug: string, workerId?: string): DispatchCommand[] {
    const project = this.deps.projects.get(slug);
    const store = this.deps.projects.projectStore(project);
    return createDispatchCommandRepository(store.db, project.id).list(workerId);
  }

  private tryTake(store: ProjectStore, projectId: string, workerId: string): DispatchCommand[] {
    const repo = createDispatchCommandRepository(store.db, projectId);
    const nowMs = this.options.now();
    const now = new Date(nowMs).toISOString();
    const redeliverBefore = new Date(nowMs - this.options.redeliveryMs).toISOString();
    return withTransaction(store.db, () => {
      const deliverable = repo.listDeliverable(workerId, redeliverBefore, this.options.batchSize);
      const delivered: DispatchCommand[] = [];
      for (const command of deliverable) {
        const next = repo.markDelivered(command.id, now);
        if (next) delivered.push(next);
      }
      return delivered;
    });
  }

  private waitForWake(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.waiters.delete(finish);
        signal?.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      this.waiters.add(finish);
      signal?.addEventListener('abort', finish, { once: true });
    });
  }

  private notify(): void {
    for (const waiter of [...this.waiters]) waiter();
  }

  private assertOpen(signal?: AbortSignal): void {
    if (signal?.aborted) throw new DomainError(ERROR_CODES.SHUTTING_DOWN, '服务正在退出', 503);
  }

  private writableProject(slug: string): Project {
    const project = this.deps.projects.get(slug);
    if (project.archivedAt !== null) {
      throw DomainError.archived(`项目已归档，不能写入指令: ${slug}`, { slug });
    }
    return project;
  }
}

/** 供 T3.4/T3.5 在既有事务里排队指令（不另开事务）。 */
export function enqueueCommandInTransaction(
  store: ProjectStore,
  projectId: string,
  input: EnqueueCommandInput & { id?: string; createdAt: string },
): DispatchCommand {
  const repo: DispatchCommandRepository = createDispatchCommandRepository(store.db, projectId);
  const created = repo.insert({
    id: input.id ?? randomUUID(),
    workerId: input.workerId,
    kind: input.kind,
    reason: input.reason ?? null,
    createdAt: input.createdAt,
  });
  store.appendEvent('dispatch_command/queued', {
    commandId: created.id,
    workerId: created.workerId,
    kind: created.kind,
    reason: created.reason,
  });
  return created;
}
