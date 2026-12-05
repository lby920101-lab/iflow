import { randomUUID } from 'node:crypto';
import {
  MAX_WIKI_HISTORY,
  WikiArchiveSchema,
  WikiPageCreateSchema,
  WikiPagePatchSchema,
  WikiRollbackSchema,
  messageSearchMode,
  slugifyTitle,
  toFtsMatchExpression,
  toLikePattern,
  type Project,
  type WikiPage,
  type WikiPageDetail,
  type WikiRevision,
  type WikiRevisionSummary,
  type WikiSearchResponse,
} from '@iflow/shared';
import type { Logger } from '../logger.js';
import type { ProjectService } from './projects.js';
import type { ProjectStore } from '../store/project.js';
import { createWikiRepository, type WikiRepository } from '../store/wiki.js';
import { withTransaction } from '../store/transaction.js';
import { DomainError } from './errors.js';

export interface WikiServiceOptions {
  /** 测试注入时钟；默认 Date.now。 */
  now?: () => number;
}

export interface WikiSearchQuery {
  q: string;
  limit?: number;
  includeArchived?: boolean;
}

interface WikiContext {
  project: Project;
  store: ProjectStore;
  repo: WikiRepository;
}

interface StoredContent {
  title: string;
  bodyMd: string;
  tags: string[];
}

/**
 * 百科域（P5 T5.4/T5.5）。
 *
 * - **版本只增不改**：每次内容保存插入新 `wiki_revision`（rev = current_rev + 1）；
 * - **回滚**：读旧版本内容 → 生成新 rev（note 指向被回滚的 rev），历史不删；
 * - **归档只读**：写操作 409 `page_archived`，读与检索不受影响；
 * - **检索**：复用 `shared/search.ts` 的策略（≥3 码点 trigram、1–2 码点 LIKE 兜底），
 *   标题与正文同表索引，命中片段统一 `[命中]` 包裹。
 */
export class WikiService {
  private readonly now: () => number;

  constructor(
    private readonly deps: { projects: ProjectService; logger: Logger },
    options: WikiServiceOptions = {},
  ) {
    this.now = options.now ?? (() => Date.now());
  }

  create(slug: string, raw: unknown): WikiPageDetail {
    const { store, repo } = this.writableContext(slug);
    const input = parse(WikiPageCreateSchema, raw);
    const author = input.author ?? 'user';
    const tags = dedupeTags(input.tags);
    const baseSlug = input.slug ?? slugifyTitle(input.title);
    const pageSlug = this.uniqueSlug(repo, baseSlug);
    const now = this.nowIso();

    const detail = withTransaction(store.db, () => {
      const page = repo.insertPage({
        id: randomUUID(),
        title: input.title,
        slug: pageSlug,
        tags,
        createdBy: author,
        createdAt: now,
      });
      const revision = repo.insertRevision({
        id: randomUUID(),
        pageId: page.id,
        rev: 1,
        title: page.title,
        bodyMd: input.bodyMd ?? '',
        tags,
        author,
        note: input.note ?? null,
        createdAt: now,
      });
      repo.indexPage(page.id, revision.title, revision.bodyMd);
      store.appendEvent('wiki/page_created', {
        pageId: page.id,
        slug: page.slug,
        title: page.title,
        rev: revision.rev,
        author,
      });
      return { page, revision, history: repo.listRevisions(page.id, MAX_WIKI_HISTORY) };
    });
    this.deps.logger.info('wiki page created', { project: slug, pageId: detail.page.id, slug: pageSlug });
    return detail;
  }

  list(slug: string, includeArchived = true): WikiPage[] {
    return this.context(slug).repo.listPages(includeArchived);
  }

  get(slug: string, pageId: string): WikiPageDetail {
    const { repo } = this.context(slug);
    const page = this.requirePage(repo, pageId);
    return this.detail(repo, page);
  }

  getBySlug(slug: string, pageSlug: string): WikiPageDetail {
    const { repo } = this.context(slug);
    const page = repo.findPageBySlug(pageSlug);
    if (!page) throw DomainError.notFound(`百科页面不存在: ${pageSlug}`, { slug: pageSlug });
    return this.detail(repo, page);
  }

  readRevision(slug: string, pageId: string, rev: number): WikiRevision {
    const { repo } = this.context(slug);
    this.requirePage(repo, pageId);
    const revision = repo.findRevision(pageId, rev);
    if (!revision) throw DomainError.notFound(`版本不存在: r${rev}`, { pageId, rev });
    return revision;
  }

  history(slug: string, pageId: string, limit = MAX_WIKI_HISTORY): WikiRevisionSummary[] {
    const { repo } = this.context(slug);
    this.requirePage(repo, pageId);
    return repo.listRevisions(pageId, Math.min(Math.max(1, limit), MAX_WIKI_HISTORY));
  }

  /** 保存：内容有变化就新增 revision；只改 slug/归档不产生新版本。 */
  update(slug: string, pageId: string, raw: unknown): WikiPageDetail {
    const { store, repo } = this.writableContext(slug);
    const input = parse(WikiPagePatchSchema, raw);
    const page = this.requirePage(repo, pageId);
    if (page.status === 'archived' && input.archived !== false) {
      throw DomainError.conflict('百科页面已归档，只读', { code: 'page_archived', pageId });
    }
    const current = this.currentRevision(repo, page);
    if (input.rev !== undefined && input.rev !== page.currentRev) {
      throw DomainError.conflict('页面已被更新（rev 冲突）', {
        code: 'page_conflict',
        expectedRev: page.currentRev,
        current: { page, revision: current },
      });
    }

    const next: StoredContent = {
      title: input.title ?? current.title,
      bodyMd: input.bodyMd ?? current.bodyMd,
      tags: input.tags === undefined ? current.tags : dedupeTags(input.tags),
    };
    const contentChanged =
      next.title !== current.title || next.bodyMd !== current.bodyMd || !sameStrings(next.tags, current.tags);
    const wantSlug = input.slug;
    if (wantSlug !== undefined && wantSlug !== page.slug) {
      if (repo.findPageBySlug(wantSlug)) {
        throw DomainError.conflict(`slug 已被占用: ${wantSlug}`, { slug: wantSlug });
      }
    }
    const archiveChange =
      input.archived === undefined || (input.archived ? page.status === 'archived' : page.status === 'active')
        ? undefined
        : input.archived;
    if (!contentChanged && wantSlug === undefined && archiveChange === undefined) {
      return this.detail(repo, page);
    }

    const author = input.author ?? 'user';
    const now = this.nowIso();
    const detail = withTransaction(store.db, () => {
      let revision = current;
      let updated = page;
      if (contentChanged) {
        const nextRev = page.currentRev + 1;
        revision = repo.insertRevision({
          id: randomUUID(),
          pageId: page.id,
          rev: nextRev,
          title: next.title,
          bodyMd: next.bodyMd,
          tags: next.tags,
          author,
          note: input.note ?? null,
          createdAt: now,
        });
        updated =
          repo.updatePage(page.id, {
            title: next.title,
            tags: next.tags,
            currentRev: nextRev,
            ...(wantSlug === undefined ? {} : { slug: wantSlug }),
            updatedAt: now,
          }) ?? page;
        repo.indexPage(page.id, revision.title, revision.bodyMd);
        store.appendEvent('wiki/page_updated', {
          pageId: page.id,
          rev: revision.rev,
          title: revision.title,
          author,
          note: revision.note,
        });
      } else if (wantSlug !== undefined) {
        updated = repo.updatePage(page.id, { slug: wantSlug, updatedAt: now }) ?? page;
        store.appendEvent('wiki/page_slug_changed', { pageId: page.id, slug: wantSlug, author });
      }
      if (archiveChange !== undefined) {
        updated =
          repo.updatePage(page.id, {
            status: archiveChange ? 'archived' : 'active',
            archivedAt: archiveChange ? (page.archivedAt ?? now) : null,
            updatedAt: now,
          }) ?? updated;
        store.appendEvent(archiveChange ? 'wiki/page_archived' : 'wiki/page_restored', {
          pageId: page.id,
          author,
        });
      }
      return this.detail(repo, updated);
    });
    this.deps.logger.info('wiki page updated', {
      project: slug,
      pageId,
      rev: detail.page.currentRev,
      contentChanged,
    });
    return detail;
  }

  /**
   * 回滚（T5.4）：把旧版本内容写成一个**新** rev，历史行一条不动。
   * 目标 rev 不存在 → 404；目标就是当前版本 → 幂等返回。
   */
  rollback(slug: string, pageId: string, raw: unknown): WikiPageDetail {
    const { store, repo } = this.writableContext(slug);
    const input = parse(WikiRollbackSchema, raw);
    const page = this.requirePage(repo, pageId);
    if (page.status === 'archived') {
      throw DomainError.conflict('百科页面已归档，只读', { code: 'page_archived', pageId });
    }
    const target = repo.findRevision(pageId, input.rev);
    if (!target) throw DomainError.notFound(`版本不存在: r${input.rev}`, { pageId, rev: input.rev });
    if (target.rev === page.currentRev) return this.detail(repo, page);

    const author = input.author ?? 'user';
    const now = this.nowIso();
    const detail = withTransaction(store.db, () => {
      const nextRev = page.currentRev + 1;
      const revision = repo.insertRevision({
        id: randomUUID(),
        pageId,
        rev: nextRev,
        title: target.title,
        bodyMd: target.bodyMd,
        tags: target.tags,
        author,
        note: input.note ?? `rollback to r${target.rev}`,
        createdAt: now,
      });
      const updated =
        repo.updatePage(pageId, {
          title: revision.title,
          tags: revision.tags,
          currentRev: nextRev,
          updatedAt: now,
        }) ?? page;
      repo.indexPage(pageId, revision.title, revision.bodyMd);
      store.appendEvent('wiki/page_rolled_back', {
        pageId,
        fromRev: page.currentRev,
        toRev: target.rev,
        newRev: revision.rev,
        author,
      });
      return this.detail(repo, updated);
    });
    this.deps.logger.info('wiki page rolled back', {
      project: slug,
      pageId,
      fromRev: page.currentRev,
      toRev: target.rev,
      newRev: detail.page.currentRev,
    });
    return detail;
  }

  archive(slug: string, pageId: string, raw: unknown): WikiPageDetail {
    const input = parse(WikiArchiveSchema, raw);
    return this.update(slug, pageId, { archived: true, ...(input.author === undefined ? {} : { author: input.author }) });
  }

  /** 检索：复用 shared/search 的策略选择；标题与正文都参与。 */
  search(slug: string, query: WikiSearchQuery): WikiSearchResponse {
    const { repo } = this.context(slug);
    const raw = (query.q ?? '').trim();
    if (raw.length > 200) throw DomainError.badRequest('检索词过长（≤200）');
    const limit = query.limit ?? 20;
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw DomainError.badRequest('limit 必须是 1–200 的整数', { limit });
    }
    const mode = messageSearchMode(raw);
    if (mode === 'none') return { items: [], nextCursor: null, mode };
    const options = { limit, includeArchived: query.includeArchived ?? false };
    const items =
      mode === 'trigram'
        ? repo.searchTrigram(toFtsMatchExpression(raw), options)
        : repo.searchLike(toLikePattern(raw), raw, options);
    return { items, nextCursor: null, mode };
  }

  /* ---------------- 内部 ---------------- */

  private detail(repo: WikiRepository, page: WikiPage): WikiPageDetail {
    return {
      page,
      revision: this.currentRevision(repo, page),
      history: repo.listRevisions(page.id, MAX_WIKI_HISTORY),
    };
  }

  private currentRevision(repo: WikiRepository, page: WikiPage): WikiRevision {
    const revision = repo.findRevision(page.id, page.currentRev);
    if (!revision) {
      throw DomainError.notFound(`页面版本缺失: ${page.id} r${page.currentRev}`, {
        pageId: page.id,
        rev: page.currentRev,
      });
    }
    return revision;
  }

  private uniqueSlug(repo: WikiRepository, base: string): string {
    const root = base.length > 0 ? base : 'page';
    let candidate = root;
    for (let suffix = 2; repo.findPageBySlug(candidate) !== undefined; suffix += 1) {
      candidate = `${root}-${suffix}`;
      if (suffix > 1_000) throw DomainError.conflict('slug 冲突过多', { slug: root });
    }
    return candidate;
  }

  private requirePage(repo: WikiRepository, pageId: string): WikiPage {
    const page = repo.findPage(pageId);
    if (!page) throw DomainError.notFound(`百科页面不存在: ${pageId}`, { pageId });
    return page;
  }

  private context(slug: string): WikiContext {
    const project = this.deps.projects.get(slug);
    const store = this.deps.projects.projectStore(project);
    return { project, store, repo: createWikiRepository(store.db, project.id) };
  }

  private writableContext(slug: string): WikiContext {
    const context = this.context(slug);
    if (context.project.archivedAt !== null) {
      throw DomainError.archived(`项目已归档，不能修改百科: ${slug}`, { slug });
    }
    return context;
  }

  private nowIso(): string {
    return new Date(this.now()).toISOString();
  }
}

function dedupeTags(tags: readonly string[] | undefined): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const tag of tags ?? []) {
    const value = tag.trim();
    if (value.length === 0 || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

function sameStrings(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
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
