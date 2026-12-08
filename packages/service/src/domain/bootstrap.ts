import { readdirSync, readFileSync, statSync } from 'node:fs';
import type { Dirent } from 'node:fs';
import path from 'node:path';
import type { Card, Project, Worker } from '@iflow/shared';
import { createBoardRepository } from '../store/board.js';
import { createChannelRepository } from '../store/channels.js';
import { createWikiRepository } from '../store/wiki.js';
import type { ProjectStore } from '../store/project.js';

/**
 * 新会话引导包（P0-2）：把「接手一个任务需要知道的最小状态」拼成 ≤6k 字符的文本。
 *
 * 为什么存在：工人会话是长驻的，历史会一路涨到几十万上下文（story-lab 实测 p50 40.8 万）。
 * 任务边界换会话能把每步上下文打回 3–6 万，但换会话必须先有一个可读的状态包，
 * 否则新会话只能重新翻文件、重新探索——那比重读历史更贵。
 *
 * 约束：
 * - 只读已结构化的数据（卡 / 上次打回 / wiki 索引 / 频道最近 5 条 / 文件清单），不调用模型；
 * - 总预算 6,000 字符（中文约 1–1.5 字符/token，≈4k tokens），分段裁剪顺序
 *   文件→频道→wiki→rework（卡段不裁，卡段本身超限直接 `skipped`）；
 * - 只剩卡段仍超限 → 返回 `skipped`，调用方**不要**切会话。
 */
export type BootstrapSectionKey = 'card' | 'rework' | 'wiki' | 'channel' | 'files';

export interface BootstrapSectionSizes {
  card: number;
  rework: number;
  wiki: number;
  channel: number;
  files: number;
}

export interface BootstrapResult {
  text: string;
  chars: number;
  estTokens: number;
  sections: BootstrapSectionSizes;
  truncated: string[];
}

export interface BootstrapSkipped {
  skipped: 'card_too_long';
}

export interface BootstrapLimits {
  total: number;
  card: number;
  /** 「上次打回」段上限（契约 §3.3）。 */
  rework: number;
  wiki: number;
  channel: number;
  files: number;
  header: number;
}

export const DEFAULT_BOOTSTRAP_LIMITS: BootstrapLimits = {
  total: 6_000,
  card: 1_500,
  rework: 600,
  wiki: 1_200,
  channel: 600,
  files: 700,
  header: 400,
};

const FILE_IGNORES = new Set([
  '.git',
  '.cache',
  '.iflow',
  'node_modules',
  'dist',
  'coverage',
  '.dsh-extract',
  'dist-portable',
]);
const MAX_FILES = 20;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_WIKI_PAGES = 30;
const MAX_CHANNEL_MESSAGES = 5;
const FILE_SCAN_DEPTH = 3;

interface TaskRefs {
  cardId?: string;
  channelId?: string;
}

/** `card:<id>` / `chat:<id>` → 段数据源；其它形式视为没有任务。 */
export function parseTaskKey(taskKey: string | undefined): TaskRefs {
  if (!taskKey) return {};
  const separator = taskKey.indexOf(':');
  if (separator <= 0) return {};
  const kind = taskKey.slice(0, separator);
  const id = taskKey.slice(separator + 1);
  if (id.length === 0) return {};
  if (kind === 'card') return { cardId: id };
  if (kind === 'chat') return { channelId: id };
  return {};
}

function truncate(value: string, limit: number): string {
  const text = value.trim();
  if (text.length <= limit) return text;
  return `${text.slice(0, Math.max(0, limit - 1))}…`;
}

function firstLine(body: string): string {
  for (const line of body.split('\n')) {
    const text = line.replace(/^#+\s*/, '').trim();
    if (text.length > 0) return text;
  }
  return '';
}

export function buildBootstrap(args: {
  store: ProjectStore;
  project: Project;
  worker: Worker;
  taskKey?: string;
  limits?: BootstrapLimits;
}): BootstrapResult | BootstrapSkipped {
  const limits = args.limits ?? DEFAULT_BOOTSTRAP_LIMITS;
  const refs = parseTaskKey(args.taskKey);

  const card = renderCard(args.store, args.project.id, refs, limits);
  if (card.rawLength > limits.total) return { skipped: 'card_too_long' };

  const header = truncate(
    '# 开工引导（自动生成，≤6000 字符）\n' +
      '本项目是 iflow 协作项目：频道=对话、看板=状态、wiki=长期结论。先读下面各段再动手；' +
      '已经完成的部分不要重做。缺的信息用 message_search / wiki_read_page / read 现查，不要猜。\n' +
      '输出卫生：进度一句话；正文/长结论写文件或 wiki，别贴进频道或卡片；消息 ≤800 字符、卡 detail ≤2000 字符。',
    limits.header,
  );

  const assembled = assembleBootstrap(
    header,
    {
      card: card.text,
      rework: card.card ? renderRework(args.store, args.project.id, card.card, limits) : '',
      wiki: renderWikiIndex(args.store, args.project.id, limits),
      channel: renderChannel(args.store, args.project.id, refs, limits),
      files: renderFileList(args.worker.workspacePath, limits),
    },
    limits.total,
  );

  return {
    text: assembled.body,
    chars: assembled.body.length,
    estTokens: Math.ceil(assembled.body.length / 1.5),
    sections: assembled.sections,
    truncated: assembled.truncated,
  };
}

/**
 * 按「文件 → 频道 → wiki → rework」顺序丢段，卡段永不丢。
 *
 * 抽成纯函数是为了让裁剪顺序可单测（真实数据下默认预算通常不会触发裁剪）。
 * 段顺序固定为 卡 → rework → wiki → 频道 → 文件；rework 比 wiki 后删。
 */
export function assembleBootstrap(
  header: string,
  input: Record<BootstrapSectionKey, string>,
  totalLimit: number,
): { body: string; sections: BootstrapSectionSizes; truncated: BootstrapSectionKey[] } {
  const parts = { ...input };
  const truncated: BootstrapSectionKey[] = [];
  const total = (): number =>
    header.length + Object.values(parts).reduce((sum, part) => sum + part.length, 0) + 16;
  for (const key of ['files', 'channel', 'wiki', 'rework'] as const) {
    if (total() <= totalLimit) break;
    if (parts[key].length === 0) continue;
    parts[key] = '';
    truncated.push(key);
  }
  const body = [header, parts.card, parts.rework, parts.wiki, parts.channel, parts.files]
    .filter((part) => part.trim().length > 0)
    .join('\n\n');
  return {
    body,
    sections: {
      card: parts.card.length,
      rework: parts.rework.length,
      wiki: parts.wiki.length,
      channel: parts.channel.length,
      files: parts.files.length,
    },
    truncated,
  };
}

function renderCard(
  store: ProjectStore,
  projectId: string,
  refs: TaskRefs,
  limits: BootstrapLimits,
): { text: string; rawLength: number; card?: Card } {
  if (!refs.cardId) return { text: '', rawLength: 0 };
  const card = createBoardRepository(store.db, projectId).findCard(refs.cardId);
  if (!card) return { text: '', rawLength: 0 };
  const detail = truncate(card.detail, limits.card);
  return {
    text: `## 当前任务卡（${card.id}）\n状态：${card.status}；标题：${card.title}\n${detail}`,
    rawLength: card.title.length + card.detail.length,
    card,
  };
}

/**
 * 「上次打回」段（acceptance-handoff §3.3）：仅当卡仍 open 且最近一次 `reviewed` 为
 * rejected 时渲染 attempt / 原因 / 证据指针；不贴旧对话。段上限 600 字符，
 * 超限时优先保留原因（先截断证据指针，再截断原因）。
 */
function renderRework(store: ProjectStore, projectId: string, card: Card, limits: BootstrapLimits): string {
  const limit = limits.rework;
  if (limit <= 0) return '';
  if (card.status !== 'open') return '';
  const review = createBoardRepository(store.db, projectId).latestActivity(card.boardId, card.id, 'reviewed');
  if (!review || review.detail.verdict !== 'rejected') return '';

  const rawAttempt = review.detail.attempt;
  const attempt =
    typeof rawAttempt === 'number' && Number.isFinite(rawAttempt) && rawAttempt > 0 ? Math.trunc(rawAttempt) : 1;
  const rawNote = typeof review.detail.note === 'string' ? review.detail.note : '';
  const note = rawNote.replace(/\s+/g, ' ').trim() || '（验收人未填写原因）';
  const refs = Array.isArray(review.detail.evidenceRefs)
    ? review.detail.evidenceRefs
        .filter((ref): ref is string => typeof ref === 'string')
        .map((ref) => ref.replace(/\s+/g, ' ').trim())
        .filter((ref) => ref.length > 0)
    : [];
  const evidence = refs.length > 0 ? refs.join('、') : '无';

  const header = `## 上次打回（第 ${attempt} 次尝试）`;
  const reasonPrefix = '- 原因：';
  const evidencePrefix = '- 证据：';
  const join = (noteText: string, evidenceText: string | null): string =>
    [header, `${reasonPrefix}${noteText}`, ...(evidenceText === null ? [] : [`${evidencePrefix}${evidenceText}`])].join(
      '\n',
    );

  const full = join(note, evidence);
  if (full.length <= limit) return full;

  // 原因必须保留：先给原因腾空间，剩余预算再放证据指针。
  const reasonBase = header.length + 1 + reasonPrefix.length;
  const noteBudget = limit - reasonBase;
  if (noteBudget <= 0) return truncate(header, limit);
  const noteText = truncate(note, noteBudget);
  const reasonOnly = join(noteText, null);
  const evidenceBudget = limit - reasonOnly.length - 1 - evidencePrefix.length;
  if (evidenceBudget <= 0) return reasonOnly;
  return join(noteText, truncate(evidence, evidenceBudget));
}

function renderWikiIndex(store: ProjectStore, projectId: string, limits: BootstrapLimits): string {
  const repo = createWikiRepository(store.db, projectId);
  const pages = repo.listPages(false).slice(0, MAX_WIKI_PAGES);
  if (pages.length === 0) return '';
  const lines = ['## 项目 wiki 索引（先读相关页，再动手）'];
  let used = lines[0]?.length ?? 0;
  for (const page of pages) {
    const revision = repo.findRevision(page.id, page.currentRev);
    const summary = truncate(firstLine(revision?.bodyMd ?? ''), 60);
    const line = `- \`${page.slug}\`：${page.title}${summary ? ` — ${summary}` : ''}`;
    if (used + line.length + 1 > limits.wiki) break;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.length > 1 ? lines.join('\n') : '';
}

function renderChannel(
  store: ProjectStore,
  projectId: string,
  refs: TaskRefs,
  limits: BootstrapLimits,
): string {
  if (!refs.channelId) return '';
  const repo = createChannelRepository(store.db, projectId);
  const channel = repo.findChannel(refs.channelId);
  if (!channel) return '';
  const messages = repo.listMessages(channel.id, { limit: MAX_CHANNEL_MESSAGES });
  if (messages.length === 0) return '';
  const lines = [`## 最近频道消息（#${channel.name}）`];
  let used = lines[0]?.length ?? 0;
  for (const message of [...messages].sort((a, b) => a.seq - b.seq)) {
    const line = `- #${message.seq} ${shortSender(message.sender)}：${truncate(message.body.replace(/\s+/g, ' '), 120)}`;
    if (used + line.length + 1 > limits.channel) break;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.length > 1 ? lines.join('\n') : '';
}

function shortSender(sender: string): string {
  if (sender === 'user' || sender === 'system') return sender;
  return sender.slice(0, 8);
}

interface FileEntry {
  rel: string;
  mtimeMs: number;
}

function walk(root: string, dir: string, depth: number, out: FileEntry[]): void {
  let entries: Dirent<string>[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') && entry.name !== '.gitignore') continue;
    if (FILE_IGNORES.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (depth > 0) walk(root, full, depth - 1, out);
      continue;
    }
    if (!entry.isFile()) continue;
    try {
      const stat = statSync(full);
      if (stat.size > MAX_FILE_BYTES) continue;
      out.push({ rel: path.relative(root, full).replace(/\\/g, '/'), mtimeMs: stat.mtimeMs });
    } catch {
      // 忽略无法读取的文件
    }
  }
}

function renderFileList(workspacePath: string, limits: BootstrapLimits): string {
  const entries: FileEntry[] = [];
  walk(workspacePath, workspacePath, FILE_SCAN_DEPTH, entries);
  if (entries.length === 0) return '';
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const lines = ['## 工作区最近修改的文件'];
  let used = lines[0]?.length ?? 0;
  for (const entry of entries.slice(0, MAX_FILES)) {
    const count = countLines(path.join(workspacePath, entry.rel));
    const line = `- \`${entry.rel}\`（${count} 行）`;
    if (used + line.length + 1 > limits.files) break;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.length > 1 ? lines.join('\n') : '';
}

function countLines(file: string): number {
  try {
    const content = readFileSync(file, 'utf8');
    if (content.length === 0) return 0;
    return content.split('\n').length;
  } catch {
    return 0;
  }
}
