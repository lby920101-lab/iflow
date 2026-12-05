import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  BudgetPatchSchema,
  canTransition,
  IFLOW_PROJECT_WORKSPACES,
  createInitialWorkerStatus,
  WorkerCreateSchema,
  WorkerPatchSchema,
  WorkerSessionCreateSchema,
  WorkerSessionEndSchema,
  WorkerStatusUpdateSchema,
  type AttentionReason,
  type Project,
  type Worker,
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
import { createAccountRepository } from '../store/account.js';
import { createTemplateRepository } from '../store/collaboration.js';
import { withTransaction } from '../store/transaction.js';

/** 模板 `defaultBudget` 落到 `worker_budget` 的端口（由 server 装配，避免与预算域循环依赖）。 */
export interface WorkerBudgetPort {
  update(slug: string, workerId: string, raw: unknown, operator?: string): unknown;
}

export interface WorkerServiceOptions {
  projects: ProjectService;
  logger: Logger;
  budget?: WorkerBudgetPort;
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

  constructor(private readonly options: WorkerServiceOptions) {
    this.budgetPort = options.budget;
  }

  /** server 在预算域构造后注入（模板 defaultBudget 落库用）。 */
  setBudgetPort(port: WorkerBudgetPort): void {
    this.budgetPort = port;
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
      listenPolicy: input.listenPolicy ?? template?.listenPolicy ?? {},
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

    const updated = withTransaction(store.db, () => {
      const next = repo.update(workerId, patch);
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
