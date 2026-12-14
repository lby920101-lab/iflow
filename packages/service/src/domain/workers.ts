import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  BudgetPatchSchema,
  canTransition,
  DEFAULT_ROLEPLAY,
  DEFAULT_WORKER_SESSION_POLICY,
  IFLOW_PROJECT_WORKSPACES,
  createInitialWorkerStatus,
  normalizeRoleplay,
  normalizeSessionPolicy,
  WorkerCreateSchema,
  WorkerDeleteSchema,
  WorkerPatchSchema,
  WorkerSessionCreateSchema,
  WorkerSessionEndSchema,
  WorkerSessionTaskSwitchSchema,
  WorkerSessionTaskSwitchFailedSchema,
  WorkerStatusUpdateSchema,
  type AttentionReason,
  type Project,
  type Worker,
  type WorkerDeleteCounts,
  type WorkerDeleteResult,
  type WorkerPatchInput,
  type WorkerSession,
  type WorkerStatusUpdate,
} from '@iflow/shared';
import type { Logger } from '../logger.js';
import type { ProjectService } from './projects.js';
import { DomainError } from './errors.js';
import type { ProjectStore } from '../store/project.js';
import type { WorkerRepository } from '../store/worker.js';
import { createWorkerRepository, WorkerSessionConflictError } from '../store/worker.js';
import { createDispatchCommandRepository } from '../store/commands.js';
import { createAccountRepository } from '../store/account.js';
import { createTemplateRepository } from '../store/collaboration.js';
import { withTransaction } from '../store/transaction.js';
import { syncProjectSkillsToWorkspace } from './skill-files.js';

/** 模板 `defaultBudget` 落到 `worker_budget` 的端口（由 server 装配，避免与预算域循环依赖）。 */
export interface WorkerBudgetPort {
  update(slug: string, workerId: string, raw: unknown, operator?: string): unknown;
}

/** 删除运行中工人前先中断（由 server 装配到 AdminService，避免域之间循环依赖）。 */
export interface WorkerInterruptPort {
  /** 返回本次中断指令 id；运行中工人必须返回，否则视为未送达。 */
  interrupt(slug: string, workerId: string, reason: string): string | undefined;
}

export interface WorkerServiceOptions {
  projects: ProjectService;
  logger: Logger;
  budget?: WorkerBudgetPort;
  /** running 工人删除前等待 interrupt ack 的上限；默认 5s。 */
  interruptTimeoutMs?: number;
}

export interface WorkerStatusResult {
  worker: Worker;
  changed: boolean;
}

/**
 * 工人域（P2 T2.2）：CRUD、状态 CAS、会话登记。
 * 项目隔离：所有查询都带 project_id，workerId 跨项目一律 404。
 */
export class WorkerService {
  private budgetPort: WorkerBudgetPort | undefined;
  private interruptPort: WorkerInterruptPort | undefined;
  private readonly interruptTimeoutMs: number;

  constructor(private readonly options: WorkerServiceOptions) {
    this.budgetPort = options.budget;
    this.interruptTimeoutMs = options.interruptTimeoutMs ?? 5_000;
  }

  /** server 在预算域构造后注入（模板 defaultBudget 落库用）。 */
  setBudgetPort(port: WorkerBudgetPort): void {
    this.budgetPort = port;
  }

  /** server 在后台管理域构造后注入（删除运行中工人前先走统一中断通道）。 */
  setInterruptPort(port: WorkerInterruptPort): void {
    this.interruptPort = port;
  }

  list(slug: string): Worker[] {
    const { repo } = this.context(slug);
    return repo.list();
  }

  get(slug: string, workerId: string): Worker {
    const { repo } = this.context(slug);
    const worker = repo.find(workerId);
    if (!worker) throw DomainError.notFound(`工人不存在: ${workerId}`, { workerId });
    return worker;
  }

  create(slug: string, raw: unknown): Worker {
    const { project, store, repo } = this.writableContext(slug);
    const input = parse(WorkerCreateSchema, raw);
    const template = input.templateId
      ? createTemplateRepository(store.db, project.id).find(input.templateId)
      : undefined;
    if (input.templateId && !template) {
      throw DomainError.notFound(`模板不存在: ${input.templateId}`, { templateId: input.templateId });
    }
    const defaultBudget = template?.defaultBudget ?? {};
    const applyDefaultBudget = template !== undefined && Object.keys(defaultBudget).length > 0;
    if (applyDefaultBudget) parse(BudgetPatchSchema, defaultBudget);
    const id = randomUUID();
    const initial = createInitialWorkerStatus();
    const now = new Date().toISOString();
    if (input.accountId) this.assertAccount(store, project.id, input.accountId);
    const workspacePath = path.resolve(
      input.workspacePath ?? path.join(project.rootPath, IFLOW_PROJECT_WORKSPACES, id),
    );
    fs.mkdirSync(workspacePath, { recursive: true });
    // 没有 .git 祖先的项目里，DSH 从工人工作区扫描 .dsh/skills；入职时先复制项目技能。
    try {
      syncProjectSkillsToWorkspace(project.rootPath, workspacePath);
    } catch (error) {
      this.options.logger.warn('project skill sync failed during worker creation', {
        project: slug,
        workspacePath,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    const worker: Worker = {
      id,
      projectId: project.id,
      name: input.name,
      kind: input.kind ?? template?.kind ?? 'normal',
      persona: input.persona ?? template?.persona ?? null,
      presetId: input.presetId ?? template?.presetId ?? null,
      model: input.model ?? template?.model ?? null,
      params: input.params ?? {},
      tools: input.tools ?? template?.tools ?? {},
      skills: input.skills ?? template?.skills ?? [],
      listenPolicy: input.listenPolicy ?? template?.listenPolicy ?? {},
      roleplay: normalizeRoleplay(input.roleplay ?? template?.roleplay ?? DEFAULT_ROLEPLAY),
      sessionPolicy: normalizeSessionPolicy(input.sessionPolicy ?? DEFAULT_WORKER_SESSION_POLICY),
      status: initial.status,
      waitReason: initial.waitReason,
      waitUntil: initial.waitUntil,
      attentionReason: initial.attentionReason,
      statusVersion: initial.statusVersion,
      lastActivityAt: null,
      workspacePath,
      accountId: input.accountId ?? null,
      createdAt: now,
    };

    withTransaction(store.db, () => {
      repo.insert(worker);
      store.appendEvent('worker/created', {
        workerId: worker.id,
        name: worker.name,
        kind: worker.kind,
        presetId: worker.presetId,
        model: worker.model,
        roleplay: worker.roleplay,
        sessionPolicy: worker.sessionPolicy,
        workspacePath: worker.workspacePath,
      });
      // 模板默认预算：与工人创建同一事务，失败整体回滚（预算域自己再开 SAVEPOINT）。
      if (applyDefaultBudget) this.budgetPort?.update(slug, worker.id, defaultBudget, 'template');
    });
    this.options.logger.info('worker created', { project: slug, workerId: worker.id, name: worker.name });
    return worker;
  }

  update(slug: string, workerId: string, raw: unknown): Worker {
    const { project, store, repo } = this.writableContext(slug);
    const current = this.findOrThrow(repo, workerId);
    const patch: WorkerPatchInput = parse(WorkerPatchSchema, raw);
    const fields = Object.keys(patch);
    if (fields.length === 0) return current;
    if (patch.accountId) this.assertAccount(store, project.id, patch.accountId);
    const effectivePatch: WorkerPatchInput =
      patch.roleplay === undefined && patch.sessionPolicy === undefined
        ? patch
        : {
            ...patch,
            ...(patch.roleplay === undefined
              ? {}
              : { roleplay: normalizeRoleplay({ ...current.roleplay, ...patch.roleplay }) }),
            ...(patch.sessionPolicy === undefined
              ? {}
              : { sessionPolicy: normalizeSessionPolicy({ ...current.sessionPolicy, ...patch.sessionPolicy }) }),
          };

    const updated = withTransaction(store.db, () => {
      const next = repo.update(workerId, effectivePatch);
      if (!next) throw DomainError.notFound(`工人不存在: ${workerId}`, { workerId });
      store.appendEvent('worker/updated', { workerId, fields });
      return next;
    });
    this.options.logger.info('worker updated', { project: slug, workerId, fields });
    return updated;
  }

  /** 等待信号到达：waiting → idle，让调度器重新派工（T2.13）。 */
  wake(slug: string, workerId: string): Worker {
    const current = this.get(slug, workerId);
    if (current.status !== 'waiting') return current;
    return this.reportStatus(slug, workerId, {
      status: 'idle',
      statusVersion: current.statusVersion,
    }).worker;
  }

  /**
   * 服务侧发起的强制状态变更（P4 T4.4：预算硬中止 → attention；T4.5：后台重启 → idle）。
   *
   * 与插件上报共用 `status_version` CAS，但由服务自己推进版本：
   * 插件稍后按旧版本上报 idle 会被丢弃，避免「刚中止就被自己复位」。
   */
  systemSetStatus(
    slug: string,
    workerId: string,
    input: {
      status: 'idle' | 'attention' | 'paused';
      attentionReason?: AttentionReason | null;
      reason: string;
      actor?: string;
    },
  ): Worker {
    const { store, repo } = this.writableContext(slug);
    const current = this.findOrThrow(repo, workerId);
    if (input.status === 'attention' && !input.attentionReason) {
      throw DomainError.validation('attention 状态必须带原因', { workerId });
    }
    if (!canTransition(current.status, input.status)) {
      throw DomainError.conflict('非法状态迁移', {
        workerId,
        from: current.status,
        to: input.status,
      });
    }
    const now = new Date().toISOString();
    return withTransaction(store.db, () => {
      const updated = repo.forceStatus(
        workerId,
        input.status,
        input.status === 'attention' ? (input.attentionReason ?? null) : null,
        now,
      );
      if (!updated) {
        throw DomainError.conflict('工人状态在本次操作期间被并发修改，请重试', { workerId });
      }
      store.appendEvent('worker/status_system', {
        workerId,
        from: current.status,
        to: updated.status,
        attentionReason: updated.attentionReason,
        reason: input.reason,
        actor: input.actor ?? 'owner',
        statusVersion: updated.statusVersion,
      });
      return updated;
    });
  }

  /** 插件上报状态：CAS 丢弃乱序；失败不改库（T2.1/T2.2）。 */
  reportStatus(slug: string, workerId: string, raw: unknown): WorkerStatusResult {
    const { store, repo } = this.writableContext(slug);
    const before = this.findOrThrow(repo, workerId);
    const report = parse(WorkerStatusUpdateSchema, raw);
    const now = new Date().toISOString();

    const result = withTransaction(store.db, () => {
      const update = repo.applyStatus(workerId, report, now);
      if (update.ok && update.changed) {
        store.appendEvent('worker/status', {
          workerId,
          from: before.status,
          to: update.state.status,
          statusVersion: update.state.statusVersion,
          waitReason: update.state.waitReason,
          waitUntil: update.state.waitUntil,
          attentionReason: update.state.attentionReason,
        });
      }
      return update;
    });

    if (!result.ok) throw statusError(result, workerId);
    const worker = this.findOrThrow(repo, workerId);
    if (result.changed) {
      this.options.logger.info('worker status', {
        project: slug,
        workerId,
        status: worker.status,
        version: worker.statusVersion,
      });
    }
    return { worker, changed: result.changed };
  }

  startSession(slug: string, workerId: string, raw: unknown): WorkerSession {
    const { store, repo } = this.writableContext(slug);
    this.findOrThrow(repo, workerId);
    const input = parse(WorkerSessionCreateSchema, raw);
    const existing = repo.findSession(input.sessionId);
    if (existing) {
      if (existing.workerId !== workerId) {
        throw DomainError.conflict(`会话 ${input.sessionId} 已属于工人 ${existing.workerId}`, {
          sessionId: input.sessionId,
          ownerWorkerId: existing.workerId,
        });
      }
      return existing;
    }
    const session: WorkerSession = {
      workerId,
      sessionId: input.sessionId,
      cwd: path.resolve(input.cwd),
      startedAt: new Date().toISOString(),
      endedAt: null,
      exitReason: null,
      lastLogRef: input.logRef ?? null,
    };
    try {
      withTransaction(store.db, () => {
        repo.startSession(session);
        store.appendEvent('worker_session/started', {
          workerId,
          sessionId: session.sessionId,
          cwd: session.cwd,
        });
      });
    } catch (error) {
      if (error instanceof WorkerSessionConflictError) {
        throw DomainError.conflict(error.message, { sessionId: error.sessionId, ownerWorkerId: error.ownerWorkerId });
      }
      throw error;
    }
    this.options.logger.info('worker session started', { project: slug, workerId, sessionId: session.sessionId });
    return session;
  }

  endSession(slug: string, workerId: string, sessionId: string, raw: unknown): WorkerSession {
    const { store, repo } = this.writableContext(slug);
    this.findOrThrow(repo, workerId);
    const input = parse(WorkerSessionEndSchema, raw);
    const existing = repo.findSession(sessionId);
    if (!existing || existing.workerId !== workerId) {
      throw DomainError.notFound(`工人会话不存在: ${sessionId}`, { workerId, sessionId });
    }
    if (existing.endedAt !== null) return existing;

    const session = withTransaction(store.db, () => {
      const next = repo.endSession(workerId, sessionId, input, new Date().toISOString());
      if (!next) throw DomainError.notFound(`工人会话不存在: ${sessionId}`, { workerId, sessionId });
      store.appendEvent('worker_session/ended', {
        workerId,
        sessionId,
        exitReason: next.exitReason,
      });
      return next;
    });
    this.options.logger.info('worker session ended', { project: slug, workerId, sessionId, exitReason: session.exitReason });
    return session;
  }

  listSessions(slug: string, workerId: string): WorkerSession[] {
    const { repo } = this.context(slug);
    this.findOrThrow(repo, workerId);
    return repo.listSessions(workerId);
  }

  /** P0-1：插件切任务会话时记录审计事件（不修改会话状态）。 */
  taskSwitch(slug: string, workerId: string, raw: unknown): { ok: true } {
    const { store, repo } = this.context(slug);
    this.findOrThrow(repo, workerId);
    const input = parse(WorkerSessionTaskSwitchSchema, raw);
    store.appendEvent('session/task_switch', {
      workerId,
      from: input.from,
      to: input.to,
      taskKey: input.taskKey,
    });
    return { ok: true };
  }

  /** P0-1：切换失败事件（end 失败时保留旧会话）。 */
  taskSwitchFailed(slug: string, workerId: string, raw: unknown): { ok: true } {
    const { store, repo } = this.context(slug);
    this.findOrThrow(repo, workerId);
    const input = parse(WorkerSessionTaskSwitchFailedSchema, raw);
    store.appendEvent('session/task_switch_failed', {
      workerId,
      from: input.from,
      to: input.to,
      taskKey: input.taskKey,
      reason: input.reason,
    });
    return { ok: true };
  }

  /**
   * 删除工人（P16 A1）：第二确认名 + 工作区白名单 + 单事务清理。
   *
   * 安全不变量：
   * 1. 确认名不一致 / 工作区不在 `<root>/.iflow/workspaces/<workerId>` → 直接报错，**零副作用**；
   * 2. 运行中先走统一中断通道；中断失败返回 `worker_busy`，不做任何删除；
   * 3. DB 清理和一个 `fs.rmSync` 都在同一事务回调里：任何一步失败整体回滚；
   * 4. 只删除该工人的工作区；项目根、`.iflow` 根、其他工人工作区一律不碰。
   *
   * 历史取舍：`worker_session` / `work_request` / `dispatch_lease` / `dispatch_command`
   * / `schedule` 都有 `REFERENCES worker(id)`，删 worker 前必须删掉；卡与 usage 记录
   * 保留（done 卡保留 assignee，usage 作为历史账）。
   */
  async dispose(slug: string, workerId: string, raw: unknown): Promise<WorkerDeleteResult> {
    const { project, store, repo } = this.writableContext(slug);
    const worker = this.findOrThrow(repo, workerId);
    const input = parse(WorkerDeleteSchema, raw);
    if (input.confirmName !== worker.name) {
      throw DomainError.validation('确认名与工人名不一致，未删除', {
        code: 'worker_name_mismatch',
        workerId,
        expectedName: worker.name,
      });
    }
    const workspacePath = resolveDisposableWorkspace(project, worker);

    // 运行中：先中断并**等待插件 ack**，确认 turn 已收到停止信号后再清理。
    // 同步删除会让 commands.poll() 来不及在事件循环里取到指令，因此这里必须 await。
    let interruptCommandId: string | undefined;
    if (worker.status === 'running') {
      if (!this.interruptPort) {
        throw DomainError.conflict('工人正在运行，中断通道不可用，未删除', {
          code: 'worker_busy',
          reason: 'interrupt_port_missing',
          workerId,
        });
      }
      try {
        interruptCommandId = this.interruptPort.interrupt(slug, workerId, 'worker_deleted');
      } catch (error) {
        this.options.logger.warn('worker delete interrupt failed', {
          project: slug,
          workerId,
          error: error instanceof Error ? error.message : String(error),
        });
        throw DomainError.conflict('工人正在运行，中断失败，未删除', {
          code: 'worker_busy',
          reason: 'interrupt_failed',
          workerId,
        });
      }
      if (interruptCommandId === undefined) {
        throw DomainError.conflict('工人正在运行，未生成中断指令，未删除', {
          code: 'worker_busy',
          reason: 'interrupt_not_queued',
          workerId,
        });
      }
    } else {
      // 上次删除可能已把工人置 paused 但指令未 ack；重试时继续等同一条指令。
      interruptCommandId = findPendingInterruptCommand(store, project.id, workerId)?.id;
    }
    if (interruptCommandId !== undefined) {
      const acked = await waitForCommandAck(store, project.id, interruptCommandId, this.interruptTimeoutMs);
      if (!acked) {
        throw DomainError.conflict(
          `中断指令在 ${this.interruptTimeoutMs}ms 内未确认，工人未删除`,
          { code: 'worker_busy', reason: 'interrupt_not_acked', workerId, commandId: interruptCommandId },
        );
      }
    }

    const workspaceExisted = fs.existsSync(workspacePath);
    const now = new Date().toISOString();
    const actor = input.actor ?? 'owner';
    const counts = withTransaction(store.db, (): WorkerDeleteCounts => {
      const sessions = repo.listSessions(workerId);
      let sessionsEnded = 0;
      for (const session of sessions) {
        if (session.endedAt !== null) continue;
        repo.endSession(workerId, session.sessionId, { exitReason: 'disposed' }, now);
        sessionsEnded += 1;
      }
      const sessionsDeleted = countChanges(
        store.db.prepare(`DELETE FROM worker_session WHERE project_id = ? AND worker_id = ?`).run(project.id, workerId),
      );
      const leasesSettled = countChanges(
        store.db
          .prepare(
            `UPDATE dispatch_lease SET status = 'settled'
              WHERE project_id = ? AND worker_id = ? AND status = 'active'`,
          )
          .run(project.id, workerId),
      );
      const requestsCancelled = countChanges(
        store.db
          .prepare(
            `UPDATE work_request
                SET status = 'dead', settled_at = ?, defer_reason = 'worker_deleted'
              WHERE project_id = ? AND worker_id = ?
                AND status IN ('queued','deferred','leased','running')`,
          )
          .run(now, project.id, workerId),
      );
      const leasesDeleted = countChanges(
        store.db.prepare(`DELETE FROM dispatch_lease WHERE project_id = ? AND worker_id = ?`).run(project.id, workerId),
      );
      const requestsDeleted = countChanges(
        store.db.prepare(`DELETE FROM work_request WHERE project_id = ? AND worker_id = ?`).run(project.id, workerId),
      );
      const commandsDeleted = countChanges(
        store.db.prepare(`DELETE FROM dispatch_command WHERE project_id = ? AND worker_id = ?`).run(project.id, workerId),
      );
      const schedulesDeleted = countChanges(
        store.db.prepare(`DELETE FROM schedule WHERE project_id = ? AND worker_id = ?`).run(project.id, workerId),
      );
      const cardsUnassigned = countChanges(
        store.db
          .prepare(
            `UPDATE card
                SET assignee = NULL, rev = rev + 1, updated_at = ?
              WHERE project_id = ? AND assignee = ? AND status != 'done'`,
          )
          .run(now, project.id, workerId),
      );
      const channelMembersRemoved = countChanges(
        store.db.prepare(`DELETE FROM channel_member WHERE worker_id = ?`).run(workerId),
      );
      const budgetsDeleted = countChanges(
        store.db.prepare(`DELETE FROM worker_budget WHERE project_id = ? AND worker_id = ?`).run(project.id, workerId),
      );
      const workerDeleted = countChanges(
        store.db.prepare(`DELETE FROM worker WHERE id = ? AND project_id = ?`).run(workerId, project.id),
      );
      if (workerDeleted !== 1) {
        throw DomainError.conflict('工人在清理期间被并发删除', { code: 'worker_conflict', workerId });
      }
      // 文件系统不可回滚，但放在事务末尾：删除失败会回滚上面的 DB 清理。
      fs.rmSync(workspacePath, { recursive: true, force: true });
      const result: WorkerDeleteCounts = {
        sessionsEnded,
        sessionsDeleted,
        leasesSettled,
        leasesDeleted,
        requestsCancelled,
        requestsDeleted,
        commandsDeleted,
        schedulesDeleted,
        cardsUnassigned,
        channelMembersRemoved,
        budgetsDeleted,
      };
      store.appendEvent('worker/deleted', {
        workerId,
        name: worker.name,
        kind: worker.kind,
        actor,
        workspacePath,
        counts: result,
      });
      return result;
    });

    this.options.logger.info('worker deleted', { project: slug, workerId, name: worker.name, counts });
    return {
      ok: true,
      workerId,
      name: worker.name,
      workspacePath,
      workspaceRemoved: workspaceExisted,
      counts,
    };
  }

  private context(slug: string): { project: Project; store: ProjectStore; repo: WorkerRepository } {
    const project = this.options.projects.get(slug);
    const store = this.options.projects.projectStore(project);
    return { project, store, repo: createWorkerRepository(store.db, project.id) };
  }

  private writableContext(slug: string): { project: Project; store: ProjectStore; repo: WorkerRepository } {
    const context = this.context(slug);
    if (context.project.archivedAt !== null) {
      throw DomainError.archived(`项目已归档，不能修改工人: ${slug}`, { slug });
    }
    return context;
  }

  private findOrThrow(repo: WorkerRepository, workerId: string): Worker {
    const worker = repo.find(workerId);
    if (!worker) throw DomainError.notFound(`工人不存在: ${workerId}`, { workerId });
    return worker;
  }

  /** 账户必须在同一项目里存在（P4 T4.6 绑定校验）。 */
  private assertAccount(store: ProjectStore, projectId: string, accountId: string): void {
    if (!createAccountRepository(store.db, projectId).find(accountId)) {
      throw DomainError.notFound(`账户不存在: ${accountId}`, { accountId });
    }
  }
}

function findPendingInterruptCommand(
  store: ProjectStore,
  projectId: string,
  workerId: string,
): { id: string } | undefined {
  const repo = createDispatchCommandRepository(store.db, projectId);
  const pending = repo
    .list(workerId)
    .filter((command) => command.kind === 'interrupt' && command.status !== 'acked')
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const latest = pending[pending.length - 1];
  return latest === undefined ? undefined : { id: latest.id };
}

/** 等插件 ack 中断指令；轮询间隔 100ms，超时返回 false（调用方回滚为 409）。 */
async function waitForCommandAck(
  store: ProjectStore,
  projectId: string,
  commandId: string,
  timeoutMs: number,
): Promise<boolean> {
  const repo = createDispatchCommandRepository(store.db, projectId);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const command = repo.find(commandId);
    if (!command) return false;
    if (command.status === 'acked') return true;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    await delay(Math.min(100, remaining));
  }
}

function countChanges(result: { changes: number | bigint }): number {
  return Number(result.changes);
}

function samePath(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * 删除白名单：目标必须精确等于 `<project.rootPath>/.iflow/workspaces/<workerId>`。
 * 拒绝项目根、`.iflow` 根、workspaces 根与任何越界路径（含自定义 workspacePath）。
 */
function resolveDisposableWorkspace(project: Project, worker: Worker): string {
  const reject = (reason: string): never => {
    throw DomainError.conflict('工人工作区不在允许删除的白名单内，未删除', {
      code: 'workspace_outside_allowlist',
      reason,
      workerId: worker.id,
      workspacePath: worker.workspacePath,
      allowlistPath: path.join(path.resolve(project.rootPath, IFLOW_PROJECT_WORKSPACES), '<workerId>'),
    });
  };
  if (worker.id === '.' || worker.id === '..' || worker.id.includes('/') || worker.id.includes('\\')) {
    throw DomainError.conflict('工人 id 不能包含路径分隔符', {
      code: 'workspace_outside_allowlist',
      workerId: worker.id,
      workspacePath: worker.workspacePath,
    });
  }
  const projectRoot = path.resolve(project.rootPath);
  const iflowRoot = path.resolve(projectRoot, '.iflow');
  const workspacesRoot = path.resolve(projectRoot, IFLOW_PROJECT_WORKSPACES);
  const target = path.resolve(worker.workspacePath);
  const expected = path.join(workspacesRoot, worker.id);
  const relativeRoot = path.relative(projectRoot, workspacesRoot);
  const forbidden = [projectRoot, iflowRoot, workspacesRoot];
  if (relativeRoot === '..' || relativeRoot.startsWith(`..${path.sep}`) || path.isAbsolute(relativeRoot)) {
    reject('workspaces_root_outside_project');
  }
  if (forbidden.some((candidate) => samePath(candidate, target))) reject('target_is_protected_root');
  if (!samePath(target, expected)) reject('target_not_allowlisted');
  if (!samePath(path.basename(target), worker.id)) reject('target_basename_mismatch');
  if (!samePath(path.dirname(target), workspacesRoot)) reject('target_parent_mismatch');
  return target;
}

function statusError(result: Extract<WorkerStatusUpdate, { ok: false }>, workerId: string): DomainError {
  const details = {
    reason: result.code,
    workerId,
    currentStatus: result.state.status,
    currentVersion: result.state.statusVersion,
  };
  if (result.code === 'stale_status_version') {
    return DomainError.conflict('状态版本过期，已丢弃乱序上报', details);
  }
  if (result.code === 'invalid_transition') {
    return DomainError.conflict('非法状态迁移', details);
  }
  return DomainError.validation('状态原因字段不合法', details);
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
