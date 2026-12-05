/**
 * 对外 API 的响应投影（P6 T6.2）：**最小可用集**，不是内部对象的镜像。
 *
 * 刻意剔除的字段：`workspacePath`（本机路径）、`projectId`（项目由 token 绑定）、
 * `params/tools/listenPolicy`（内部策略）、预算 micros（对外只用分）。
 * 新增字段前先问：第三方脚本真的需要吗？
 */
import type { ApiScope } from './api-token.js';
import type { AttentionReason, WaitReason, WorkerKind, WorkerStatus } from './worker.js';

export interface ExtProjectRef {
  slug: string;
  name: string;
}

/** `GET /v1/ext/whoami`：MCP 与脚本据此判断 scope / 项目。 */
export interface ExtWhoAmI {
  tokenId: string;
  tokenPrefix: string;
  scopes: ApiScope[];
  project: ExtProjectRef;
}

/** 工人只读投影：状态 + 身份 + 模型；不含工作区路径与工具策略。 */
export interface ExtWorker {
  id: string;
  name: string;
  kind: WorkerKind;
  status: WorkerStatus;
  waitReason: WaitReason | null;
  waitUntil: string | null;
  attentionReason: AttentionReason | null;
  statusVersion: number;
  model: string | null;
  lastActivityAt: string | null;
  createdAt: string;
}

/** 预算只读投影（金额单位：分）。 */
export interface ExtBudget {
  workerId: string;
  currency: string;
  totalCents: number | null;
  perTaskCents: number | null;
  period: string;
  warnRatioBp: number;
  spentCents: number;
  periodSpentCents: number;
  remainingCents: number | null;
  periodStartedAt: string | null;
  updatedAt: string;
}

export interface ExtChannel {
  id: string;
  name: string;
  topic: string | null;
  msgLimit: number;
  msgCount: number;
  status: 'active' | 'archived';
  archivedAt: string | null;
  createdBy: string;
  createdAt: string;
}

export interface ExtMessage {
  id: string;
  channelId: string;
  seq: number;
  sender: string;
  kind: 'user' | 'worker' | 'human' | 'system';
  body: string;
  mentions: string[];
  refs: string[];
  createdAt: string;
}

export interface ExtThreadMessage {
  message: ExtMessage;
  snippet: string;
}

export interface ExtBoard {
  id: string;
  name: string;
  description: string | null;
  status: 'active' | 'archived';
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExtColumn {
  id: string;
  boardId: string;
  name: string;
  order: number;
}

export interface ExtCard {
  id: string;
  boardId: string;
  columnId: string;
  title: string;
  detail: string;
  assignee: string | null;
  deps: string[];
  status: 'open' | 'done';
  order: number;
  rev: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExtBoardDetail {
  board: ExtBoard;
  columns: ExtColumn[];
  cards: ExtCard[];
}

export interface ExtWikiPage {
  id: string;
  title: string;
  slug: string;
  currentRev: number;
  tags: string[];
  status: 'active' | 'archived';
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExtWikiRevision {
  rev: number;
  title: string;
  bodyMd: string;
  tags: string[];
  author: string;
  note: string | null;
  createdAt: string;
}

export interface ExtWikiRevisionSummary {
  rev: number;
  title: string;
  author: string;
  note: string | null;
  bodyChars: number;
  createdAt: string;
}

export interface ExtWikiPageDetail {
  page: ExtWikiPage;
  revision: ExtWikiRevision;
  history: ExtWikiRevisionSummary[];
}

export interface ExtWikiSearchHit {
  page: ExtWikiPage;
  rev: number;
  titleSnippet: string;
  snippet: string;
}

/** 统一列表信封（与内部 API 一致：`{items, nextCursor}`）。 */
export interface ExtList<T> {
  items: T[];
  nextCursor: string | null;
}
