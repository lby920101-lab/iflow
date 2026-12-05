import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ERROR_CODES,
  AccountBindSchema,
  AccountCreateSchema,
  AccountPatchSchema,
  type Account,
  type AccountPatchInput,
  type Project,
} from '@iflow/shared';
import type { Logger } from '../logger.js';
import type { ProjectService } from './projects.js';
import type { WorkerService } from './workers.js';
import { DomainError } from './errors.js';
import { createAccountRepository, type AccountRow } from '../store/account.js';
import { createWorkerRepository } from '../store/worker.js';
import { withTransaction } from '../store/transaction.js';

export interface AccountServiceOptions {
  projects: ProjectService;
  workers: WorkerService;
  logger: Logger;
  /** 测试注入口（默认真写文件）。 */
  secureFile?: (file: string) => void;
}

/**
 * 账户域（T4.6）。
 *
 * 安全约束：
 * - 密码正文只写 `<project.root>/files/accounts/<id>.secret`，权限 600 / Windows ACL；
 * - API 返回体只有 `hasPassword`，不含正文与文件路径；
 * - 事件与日志只记 id/name/是否有密码，永不记正文。
 */
export class AccountService {
  constructor(private readonly options: AccountServiceOptions) {}

  list(slug: string): Account[] {
    const project = this.project(slug);
    return createAccountRepository(this.store(project).db, project.id)
      .list()
      .map((row) => this.toView(row));
  }

  get(slug: string, accountId: string): Account {
    const project = this.project(slug);
    const row = createAccountRepository(this.store(project).db, project.id).find(accountId);
    if (!row) throw DomainError.notFound(`账户不存在: ${accountId}`, { accountId });
    return this.toView(row);
  }

  create(slug: string, raw: unknown): Account {
    const project = this.writableProject(slug);
    const input = parse(AccountCreateSchema, raw);
    const store = this.store(project);
    const repo = createAccountRepository(store.db, project.id);
    if (repo.findByName(input.name)) {
      throw DomainError.conflict(`账户名已存在: ${input.name}`, { name: input.name });
    }
    const id = randomUUID();
    const now = new Date().toISOString();
    let secretRef: string | null = null;
    if (input.password !== undefined) {
      secretRef = this.writeSecret(project, id, input.password);
    }
    try {
      const created = withTransaction(store.db, () => {
        const row = repo.insert({
          id,
          name: input.name,
          note: input.note ?? null,
          secretRef,
          createdAt: now,
          updatedAt: now,
        });
        store.appendEvent('account/created', { accountId: id, name: row.name, hasPassword: secretRef !== null });
        return row;
      });
      this.options.logger.info('account created', { project: slug, accountId: id, hasPassword: secretRef !== null });
      return this.toView(created);
    } catch (error) {
      if (secretRef) this.removeSecret(secretRef);
      throw error;
    }
  }

  update(slug: string, accountId: string, raw: unknown): Account {
    const project = this.writableProject(slug);
    const input: AccountPatchInput = parse(AccountPatchSchema, raw);
    const store = this.store(project);
    const repo = createAccountRepository(store.db, project.id);
    const current = repo.find(accountId);
    if (!current) throw DomainError.notFound(`账户不存在: ${accountId}`, { accountId });
    if (input.name !== undefined && input.name !== current.name && repo.findByName(input.name)) {
      throw DomainError.conflict(`账户名已存在: ${input.name}`, { name: input.name });
    }
    const now = new Date().toISOString();
    let nextSecretRef = current.secretRef;
    let wroteSecret = false;
    if (input.password === null) {
      nextSecretRef = null;
    } else if (input.password !== undefined) {
      nextSecretRef = this.writeSecret(project, accountId, input.password);
      wroteSecret = true;
    }
    try {
      const updated = withTransaction(store.db, () => {
        const row = repo.update(
          accountId,
          {
            ...(input.name === undefined ? {} : { name: input.name }),
            ...(input.note === undefined ? {} : { note: input.note }),
            ...(input.password === undefined ? {} : { secretRef: nextSecretRef }),
          },
          now,
        );
        if (!row) throw DomainError.notFound(`账户不存在: ${accountId}`, { accountId });
        store.appendEvent('account/updated', {
          accountId,
          fields: Object.keys(input),
          hasPassword: row.secretRef !== null,
        });
        return row;
      });
      if (input.password === null && current.secretRef) this.removeSecret(current.secretRef);
      this.options.logger.info('account updated', { project: slug, accountId, fields: Object.keys(input) });
      return this.toView(updated);
    } catch (error) {
      if (wroteSecret && nextSecretRef) this.removeSecret(nextSecretRef);
      throw error;
    }
  }

  /** `POST /accounts/{id}/bind`：绑定工人；同一账户可绑多个工人。 */
  bind(slug: string, accountId: string, raw: unknown): Account {
    const project = this.writableProject(slug);
    const input = parse(AccountBindSchema, raw);
    const store = this.store(project);
    const repo = createAccountRepository(store.db, project.id);
    const account = repo.find(accountId);
    if (!account) throw DomainError.notFound(`账户不存在: ${accountId}`, { accountId });
    const workers = createWorkerRepository(store.db, project.id);
    if (!workers.find(input.workerId)) {
      throw DomainError.notFound(`工人不存在: ${input.workerId}`, { workerId: input.workerId });
    }
    withTransaction(store.db, () => {
      workers.update(input.workerId, { accountId });
      store.appendEvent('account/bound', { accountId, workerId: input.workerId });
    });
    this.options.logger.info('account bound', { project: slug, accountId, workerId: input.workerId });
    return this.toView(account);
  }

  delete(slug: string, accountId: string): { ok: true } {
    const project = this.writableProject(slug);
    const store = this.store(project);
    const repo = createAccountRepository(store.db, project.id);
    const account = repo.find(accountId);
    if (!account) throw DomainError.notFound(`账户不存在: ${accountId}`, { accountId });
    const bindings = repo.countBindings(accountId);
    if (bindings > 0) {
      throw DomainError.conflict('账户已绑定工人，先解绑再删除', { accountId, bindings });
    }
    withTransaction(store.db, () => {
      repo.delete(accountId);
      store.appendEvent('account/deleted', { accountId, name: account.name });
    });
    if (account.secretRef) this.removeSecret(account.secretRef);
    this.options.logger.info('account deleted', { project: slug, accountId });
    return { ok: true };
  }

  private toView(row: AccountRow): Account {
    return {
      id: row.id,
      name: row.name,
      note: row.note,
      hasPassword: row.secretRef !== null && fs.existsSync(row.secretRef),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  /** 写密码文件：临时文件 → 收紧权限 → rename，避免半成品被读到。 */
  private writeSecret(project: Project, accountId: string, password: string): string {
    const dir = path.join(project.rootPath, '.iflow', 'accounts');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${accountId}.secret`);
    const temp = path.join(dir, `.${accountId}.${randomUUID()}.tmp`);
    fs.writeFileSync(temp, password, { encoding: 'utf8', mode: 0o600 });
    try {
      this.secure(temp);
      fs.renameSync(temp, file);
      this.secure(file);
    } catch (error) {
      if (fs.existsSync(temp)) fs.rmSync(temp, { force: true });
      throw new DomainError(
        ERROR_CODES.INTERNAL,
        `密码文件权限收紧失败: ${error instanceof Error ? error.message : String(error)}`,
        500,
      );
    }
    return file;
  }

  /** 600（POSIX）/ `icacls /inheritance:r`（Windows；ADR-1 V6 已验证）。 */
  private secure(file: string): void {
    if (this.options.secureFile) {
      this.options.secureFile(file);
      return;
    }
    if (process.platform === 'win32') {
      const user = process.env.USERNAME;
      if (!user) throw new Error('缺少 USERNAME，无法收紧 ACL');
      execFileSync('icacls', [file, '/inheritance:r', '/grant:r', `${user}:F`], {
        stdio: 'ignore',
        windowsHide: true,
      });
      return;
    }
    fs.chmodSync(file, 0o600);
  }

  private removeSecret(file: string): void {
    try {
      fs.rmSync(file, { force: true });
    } catch (error) {
      this.options.logger.warn('remove secret file failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private store(project: Project) {
    return this.options.projects.projectStore(project);
  }

  private project(slug: string): Project {
    return this.options.projects.get(slug);
  }

  private writableProject(slug: string): Project {
    const project = this.options.projects.get(slug);
    if (project.archivedAt !== null) {
      throw DomainError.archived(`项目已归档，不能修改账户: ${slug}`, { slug });
    }
    return project;
  }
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
