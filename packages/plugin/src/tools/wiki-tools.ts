import type { WikiPage, WikiPageDetail, WikiRevision, WikiSearchResponse } from '@iflow/shared';
import { ServiceClientError } from '../service/client.js';
import type { HostToolDefinition } from '../host.js';
import {
  allowed,
  failure,
  idArg,
  loadCaller,
  projectPath,
  result,
  stringArg,
  textTool,
  toMessage,
  type CallerContext,
  type ToolRuntime,
  type ToolTextResult,
} from './common.js';

function wikiPath(caller: CallerContext, suffix: string): string {
  return projectPath(caller, `/wiki${suffix}`);
}

function stringListArg(args: Record<string, unknown>, key: string): string[] | undefined {
  const value = args[key];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : undefined;
}

function numberArg(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function pageSummary(page: WikiPage): Record<string, unknown> {
  return {
    id: page.id,
    title: page.title,
    slug: page.slug,
    currentRev: page.currentRev,
    tags: page.tags,
    status: page.status,
    updatedAt: page.updatedAt,
  };
}

function historySummary(detail: WikiPageDetail): Array<Record<string, unknown>> {
  return detail.history.map((item) => ({
    rev: item.rev,
    title: item.title,
    author: item.author,
    note: item.note,
    bodyChars: item.bodyChars,
    createdAt: item.createdAt,
  }));
}

/** 读工具优先解析 pageId；只给 slug 时先换成 id（slug 在项目内唯一）。 */
async function resolvePageId(caller: CallerContext, args: Record<string, unknown>): Promise<string | undefined> {
  const pageId = idArg(args, 'pageId');
  if (pageId) return pageId;
  const slug = idArg(args, 'slug');
  if (!slug) return undefined;
  try {
    const detail = await caller.client.request<WikiPageDetail>(
      wikiPath(caller, `/pages/by-slug/${encodeURIComponent(slug)}`),
    );
    return detail.page.id;
  } catch (error) {
    if (error instanceof ServiceClientError && error.status === 404) return undefined;
    throw error;
  }
}

function conflictHint(error: unknown): string {
  if (!(error instanceof ServiceClientError) || error.status !== 409) return '';
  const details = error.details as { code?: string; expectedRev?: number } | undefined;
  if (details?.expectedRev === undefined) return '';
  return `（冲突 ${details.code ?? 'conflict'}：当前 currentRev=${details.expectedRev}，请先 wiki_read_page 读取最新内容再保存）`;
}

/**
 * 百科工具（P5 T5.6）：`wiki_create_page / wiki_update_page / wiki_read_page / wiki_search`。
 *
 * 读写分离：读工具只要工具策略允许；写工具由服务端强制「归档只读」。
 * 每次保存都生成新版本（不回写历史行），回滚用旧内容生成新 rev。
 */
export function createWikiTools(runtime: ToolRuntime): HostToolDefinition[] {
  return [
    textTool(
      'wiki_create_page',
      'Create a wiki page in the current project. Every save creates a new revision; slug is derived from the title when omitted.',
      {
        type: 'object',
        properties: {
          title: { type: 'string' },
          bodyMd: { type: 'string' },
          slug: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
          note: { type: 'string' },
        },
        required: ['title'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'wiki_create_page');
        if (denied) return denied;
        const title = stringArg(args, 'title')?.trim();
        if (!title) return failure('title 必填');
        try {
          const detail = await caller.client.request<WikiPageDetail>(wikiPath(caller, '/pages'), {
            method: 'POST',
            body: {
              title,
              ...(stringArg(args, 'bodyMd') === undefined ? {} : { bodyMd: stringArg(args, 'bodyMd') }),
              ...(idArg(args, 'slug') === undefined ? {} : { slug: idArg(args, 'slug') }),
              ...(stringListArg(args, 'tags') === undefined ? {} : { tags: stringListArg(args, 'tags') }),
              ...(stringArg(args, 'note') === undefined ? {} : { note: stringArg(args, 'note') }),
              author: caller.workerId,
            },
          });
          return result(true, `已创建页面「${detail.page.title}」（${detail.page.slug}），当前 r${detail.page.currentRev}。`, {
            page: pageSummary(detail.page),
            rev: detail.revision.rev,
            bodyChars: detail.revision.bodyMd.length,
          });
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'wiki_update_page',
      'Save a wiki page (pass pageId or slug). Always creates a new revision; pass rev to get 409 when someone else saved first instead of silently overwriting.',
      {
        type: 'object',
        properties: {
          pageId: { type: 'string' },
          slug: { type: 'string' },
          rev: { type: 'number' },
          title: { type: 'string' },
          bodyMd: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
          note: { type: 'string' },
        },
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'wiki_update_page');
        if (denied) return denied;
        try {
          const pageId = await resolvePageId(caller, args);
          if (!pageId) return failure('pageId 或 slug 必填（且 slug 必须存在）');
          const rev = numberArg(args, 'rev');
          const detail = await caller.client.request<WikiPageDetail>(
            wikiPath(caller, `/pages/${encodeURIComponent(pageId)}`),
            {
              method: 'PATCH',
              body: {
                ...(rev === undefined ? {} : { rev }),
                ...(stringArg(args, 'title') === undefined ? {} : { title: stringArg(args, 'title') }),
                ...(stringArg(args, 'bodyMd') === undefined ? {} : { bodyMd: stringArg(args, 'bodyMd') }),
                ...(stringListArg(args, 'tags') === undefined ? {} : { tags: stringListArg(args, 'tags') }),
                ...(stringArg(args, 'note') === undefined ? {} : { note: stringArg(args, 'note') }),
                author: caller.workerId,
              },
            },
          );
          return result(
            true,
            `已保存「${detail.page.title}」，当前 r${detail.page.currentRev}（历史 ${detail.history.length} 个版本）。`,
            { page: pageSummary(detail.page), rev: detail.revision.rev, note: detail.revision.note },
          );
        } catch (error) {
          return failure(`${toMessage(error)}${conflictHint(error)}`);
        }
      },
    ),

    textTool(
      'wiki_read_page',
      'Read a wiki page (pass pageId or slug; rev optional to read an old version). Archived pages stay readable.',
      {
        type: 'object',
        properties: {
          pageId: { type: 'string' },
          slug: { type: 'string' },
          rev: { type: 'number' },
        },
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'wiki_read_page');
        if (denied) return denied;
        try {
          const pageId = await resolvePageId(caller, args);
          if (!pageId) return failure('pageId 或 slug 必填（且 slug 必须存在）');
          const detail = await caller.client.request<WikiPageDetail>(
            wikiPath(caller, `/pages/${encodeURIComponent(pageId)}`),
          );
          const rev = numberArg(args, 'rev');
          const revision: WikiRevision =
            rev === undefined || rev === detail.revision.rev
              ? detail.revision
              : await caller.client.request<WikiRevision>(
                  wikiPath(caller, `/pages/${encodeURIComponent(pageId)}/revisions/${rev}`),
                );
          return result(
            true,
            `「${detail.page.title}」r${revision.rev}（当前 r${detail.page.currentRev}，${detail.history.length} 个版本）。`,
            {
              page: pageSummary(detail.page),
              revision: {
                rev: revision.rev,
                title: revision.title,
                bodyMd: revision.bodyMd,
                tags: revision.tags,
                author: revision.author,
                note: revision.note,
                createdAt: revision.createdAt,
              },
              history: historySummary(detail),
            },
          );
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'wiki_search',
      'Search wiki titles and bodies (trigram for 3+ chars, LIKE fallback for 1–2 chars). Returns highlighted snippets with [hit] markers.',
      {
        type: 'object',
        properties: {
          q: { type: 'string' },
          limit: { type: 'number' },
          includeArchived: { type: 'boolean' },
        },
        required: ['q'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'wiki_search');
        if (denied) return denied;
        const q = stringArg(args, 'q')?.trim();
        if (!q) return failure('q 必填');
        const limit = numberArg(args, 'limit');
        try {
          const response = await caller.client.request<WikiSearchResponse>(
            wikiPath(
              caller,
              `/search?q=${encodeURIComponent(q)}${limit === undefined ? '' : `&limit=${limit}`}${
                args.includeArchived === true ? '&includeArchived=1' : ''
              }`,
            ),
          );
          return result(true, `命中 ${response.items.length} 页（${response.mode}）。`, {
            mode: response.mode,
            items: response.items.map((hit) => ({
              pageId: hit.page.id,
              title: hit.page.title,
              slug: hit.page.slug,
              rev: hit.rev,
              titleSnippet: hit.titleSnippet,
              snippet: hit.snippet,
            })),
          });
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),
  ];
}
