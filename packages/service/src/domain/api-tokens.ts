import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  ApiTokenCreateSchema,
  apiTokenDisplayPrefix,
  normalizeScopes,
  parseApiToken,
  type ApiScope,
  type ApiTokenCreateInput,
  type ApiTokenCreated,
  type ApiTokenSummary,
  type Project,
} from '@iflow/shared';
import type { Logger } from '../logger.js';
import { redactValue } from '../http/redact.js';
import type { ProjectService } from './projects.js';
import type { ProjectStore } from '../store/project.js';
import { createApiTokenRepository, type ApiTokenRepository, type ApiTokenRecord } from '../store/api-token.js';
import { withTransaction } from '../store/transaction.js';
import { DomainError } from './errors.js';

export interface ApiTokenServiceOptions {
  projects: ProjectService;
  logger: Logger;
  /** 测试注入时钟。 */
  now?: () => number;
}

/** 鉴权结果：`invalid` 不含项目上下文（无法写审计）；`revoked` 可审计。 */
export type ExtAuthentication =
  | { kind: 'ok'; record: ApiTokenRecord; project: Project }
  | { kind: 'revoked'; record: ApiTokenRecord; project: Project }
  | { kind: 'invalid' };

/** 每个项目最多保留的历史 token 数（防误建把表撑爆）。 */
export const MAX_API_TOKENS_PER_PROJECT = 100;

/** `last_used_at` 写放大节流：同一 token 60s 内只落一次库。 */
const TOUCH_INTERVAL_MS = 60_000;

const TOKEN_HASH_ALGORITHM = 'sha256';

/** token 哈希（hex）；仓储只存它，任何响应/日志都不出现。 */
export function hashApiToken(raw: string): string {
  return createHash(TOKEN_HASH_ALGORITHM).update(raw, 'utf8').digest('hex');
}

/** 常量时间比较两个 sha256 十六进制串。 */
export function hashesEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

function summary(record: ApiTokenRecord): ApiTokenSummary {
  return {
    id: record.id,
    name: record.name,
    prefix: record.prefix,
    scopes: record.scopes,
    createdAt: record.createdAt,
    lastUsedAt: record.lastUsedAt,
    revokedAt: record.revokedAt,
  };
}

/**
 * 对外 token 领域（T6.1）。
 *
 * - 创建：仅本地通道（路由层保证），返回一次明文；
 * - 吊销：幂等；已吊销再吊销不重复记审计；
 * - 鉴权：按前缀在**所有**项目库查找（ext 请求不带 slug），再常量时间比哈希；
 * - 审计：token 元数据可入库，明文/哈希永不入库事件。
 */
export class ApiTokenService {
  private readonly now: () => number;
  private readonly touched = new Map<string, number>();

  constructor(private readonly options: ApiTokenServiceOptions) {
    this.now = options.now ?? (() => Date.now());
  }

  create(slug: string, raw: unknown): ApiTokenCreated {
    const project = this.writableProject(slug);
    const input = this.parse(raw);
    const context = this.context(project);
    if (context.repo.count() >= MAX_API_TOKENS_PER_PROJECT) {
      throw DomainError.conflict(`每个项目最多 ${MAX_API_TOKENS_PER_PROJECT} 个 token`, {
        limit: MAX_API_TOKENS_PER_PROJECT,
      });
    }
    const scopes = normalizeScopes(input.scopes);
    let prefix = '';
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const candidate = randomBytes(4).toString('hex');
      if (!context.repo.findByPrefix(candidate)) {
        prefix = candidate;
        break;
      }
    }
    if (prefix.length === 0) {
      throw DomainError.conflict('token 前缀分配失败，请重试', { code: 'prefix_collision' });
    }
    const secret = randomBytes(32).toString('base64url');
    const token = `${apiTokenDisplayPrefix(prefix)}_${secret}`;
    const record = this.insert(context, {
      projectId: project.id,
      name: input.name,
      prefix,
      scopes,
      hash: hashApiToken(token),
    });
    this.audit(project, 'admin/token_created', {
      tokenId: record.id,
      name: record.name,
      prefix: record.prefix,
      scopes: record.scopes,
    });
    this.options.logger.info('api token created', {
      project: slug,
      tokenId: record.id,
      prefix: record.prefix,
      scopes: record.scopes,
    });
    return { ...summary(record), token };
  }

  list(slug: string): ApiTokenSummary[] {
    const project = this.options.projects.get(slug);
    return this.context(project).repo.list().map(summary);
  }

  /** 吊销（幂等）：已吊销返回当前行，不重复写事件。 */
  revoke(slug: string, tokenId: string): ApiTokenSummary {
    const project = this.writableProject(slug);
    const context = this.context(project);
    const current = context.repo.find(tokenId);
    if (!current) throw DomainError.notFound(`token 不存在: ${tokenId}`, { tokenId });
    if (current.revokedAt !== null) return summary(current);
    const revoked = context.repo.revoke(tokenId, new Date(this.now()).toISOString());
    if (!revoked) throw DomainError.notFound(`token 不存在: ${tokenId}`, { tokenId });
    this.audit(project, 'admin/token_revoked', {
      tokenId: revoked.id,
      name: revoked.name,
      prefix: revoked.prefix,
      scopes: revoked.scopes,
    });
    this.options.logger.info('api token revoked', { project: slug, tokenId: revoked.id, prefix: revoked.prefix });
    return summary(revoked);
  }

  /**
   * 解析并校验外部 token。跨项目扫描是有意的：ext 请求只带 token，
   * 项目归属由 token 行决定，调用方无法指定别的项目。
   */
  authenticate(raw: string): ExtAuthentication {
    const parsed = parseApiToken(raw);
    if (!parsed) return { kind: 'invalid' };
    const candidateHash = hashApiToken(raw);
    for (const project of this.options.projects.list(true)) {
      let store: ProjectStore;
      try {
        store = this.options.projects.projectStore(project);
      } catch (error) {
        this.options.logger.warn('api token scan skipped project', {
          project: project.slug,
          error: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
      const repo = createApiTokenRepository(store.db, project.id);
      const record = repo.findByPrefix(parsed.prefix);
      if (!record) continue;
      if (!hashesEqual(record.hash, candidateHash)) continue;
      if (record.revokedAt !== null) return { kind: 'revoked', record, project };
      return { kind: 'ok', record, project };
    }
    return { kind: 'invalid' };
  }

  /** 记录一次成功使用（节流写库）；失败不影响请求。 */
  markUsed(project: Project, record: ApiTokenRecord): void {
    const now = this.now();
    const last = this.touched.get(record.id) ?? 0;
    if (now - last < TOUCH_INTERVAL_MS) return;
    this.touched.set(record.id, now);
    try {
      this.context(project).repo.touch(record.id, new Date(now).toISOString());
    } catch (error) {
      this.options.logger.warn('api token touch failed', {
        tokenId: record.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** 写审计事件（只用于写操作与鉴权失败；绝不写入 token 明文/哈希）。 */
  audit(project: Project, type: string, payload: Record<string, unknown>): void {
    try {
      const store = this.options.projects.projectStore(project);
      // 事件是不可变历史：写前统一 redact，防止异常路径/未来字段把凭据带进 event_log。
      const safe = redactValue(payload) as Record<string, unknown>;
      withTransaction(store.db, () => {
        store.appendEvent(type, safe);
      });
    } catch (error) {
      this.options.logger.warn('audit append failed', {
        project: project.slug,
        type,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** 管理员诊断用：项目内 token 摘要（无哈希/明文）。 */
  summaries(project: Project): ApiTokenSummary[] {
    return this.context(project).repo.list().map(summary);
  }

  private insert(
    context: { project: Project; store: ProjectStore; repo: ApiTokenRepository },
    record: { projectId: string; name: string; prefix: string; scopes: ApiScope[]; hash: string },
  ): ApiTokenRecord {
    const createdAt = new Date(this.now()).toISOString();
    return withTransaction(context.store.db, () =>
      context.repo.insert({
        id: randomUUID(),
        projectId: record.projectId,
        name: record.name,
        prefix: record.prefix,
        hash: record.hash,
        scopes: record.scopes,
        createdAt,
      }),
    );
  }

  private parse(raw: unknown): ApiTokenCreateInput {
    const result = ApiTokenCreateSchema.safeParse(raw);
    if (result.success) {
      if (new Set(result.data.scopes).size !== result.data.scopes.length) {
        throw DomainError.validation('scopes 不能重复', { scopes: result.data.scopes });
      }
      return result.data;
    }
    throw DomainError.validation(
      '请求参数校验失败',
      result.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    );
  }

  private context(project: Project): { project: Project; store: ProjectStore; repo: ApiTokenRepository } {
    const store = this.options.projects.projectStore(project);
    return { project, store, repo: createApiTokenRepository(store.db, project.id) };
  }

  private writableProject(slug: string): Project {
    const project = this.options.projects.get(slug);
    if (project.archivedAt !== null) {
      throw DomainError.archived(`项目已归档，不能管理 token: ${slug}`, { slug });
    }
    return project;
  }
}
