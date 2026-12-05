import type {
  Board,
  BoardColumn,
  Card,
  Channel,
  ExtBoard,
  ExtBoardDetail,
  ExtBudget,
  ExtCard,
  ExtChannel,
  ExtColumn,
  ExtMessage,
  ExtWikiPage,
  ExtWikiPageDetail,
  ExtWikiRevision,
  ExtWikiRevisionSummary,
  ExtWorker,
  Message,
  MessageSearchHit,
  WikiPage,
  WikiPageDetail,
  WikiRevision,
  WikiRevisionSummary,
  Worker,
  WorkerBudget,
} from '@iflow/shared';

/**
 * 领域对象 → 对外投影（T6.2）。
 *
 * 规则：只挑字段（不 spread），确保以后给内部对象加字段不会意外泄漏。
 */

export function toExtWorker(worker: Worker): ExtWorker {
  return {
    id: worker.id,
    name: worker.name,
    kind: worker.kind,
    status: worker.status,
    waitReason: worker.waitReason,
    waitUntil: worker.waitUntil,
    attentionReason: worker.attentionReason,
    statusVersion: worker.statusVersion,
    model: worker.model,
    lastActivityAt: worker.lastActivityAt,
    createdAt: worker.createdAt,
  };
}

export function toExtBudget(budget: WorkerBudget): ExtBudget {
  return {
    workerId: budget.workerId,
    currency: budget.currency,
    totalCents: budget.totalCents,
    perTaskCents: budget.perTaskCents,
    period: budget.period,
    warnRatioBp: budget.warnRatioBp,
    spentCents: budget.spentCents,
    periodSpentCents: budget.periodSpentCents,
    remainingCents: budget.remainingCents,
    periodStartedAt: budget.periodStartedAt,
    updatedAt: budget.updatedAt,
  };
}

export function toExtChannel(channel: Channel): ExtChannel {
  return {
    id: channel.id,
    name: channel.name,
    topic: channel.topic,
    msgLimit: channel.msgLimit,
    msgCount: channel.msgCount,
    status: channel.status,
    archivedAt: channel.archivedAt,
    createdBy: channel.createdBy,
    createdAt: channel.createdAt,
  };
}

export function toExtMessage(message: Message): ExtMessage {
  return {
    id: message.id,
    channelId: message.channelId,
    seq: message.seq,
    sender: message.sender,
    kind: message.kind,
    body: message.body,
    mentions: message.mentions,
    refs: message.refs,
    createdAt: message.createdAt,
  };
}

export function toExtSearchHit(hit: MessageSearchHit): { message: ExtMessage; snippet: string } {
  return { message: toExtMessage(hit.message), snippet: hit.snippet };
}

export function toExtBoard(board: Board): ExtBoard {
  return {
    id: board.id,
    name: board.name,
    description: board.description,
    status: board.status,
    archivedAt: board.archivedAt,
    createdAt: board.createdAt,
    updatedAt: board.updatedAt,
  };
}

export function toExtColumn(column: BoardColumn): ExtColumn {
  return { id: column.id, boardId: column.boardId, name: column.name, order: column.order };
}

export function toExtCard(card: Card): ExtCard {
  return {
    id: card.id,
    boardId: card.boardId,
    columnId: card.columnId,
    title: card.title,
    detail: card.detail,
    assignee: card.assignee,
    deps: card.deps,
    status: card.status,
    order: card.order,
    rev: card.rev,
    archivedAt: card.archivedAt,
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
  };
}

export function toExtBoardDetail(detail: {
  board: Board;
  columns: BoardColumn[];
  cards: Card[];
}): ExtBoardDetail {
  return {
    board: toExtBoard(detail.board),
    columns: detail.columns.map(toExtColumn),
    cards: detail.cards.map(toExtCard),
  };
}

export function toExtWikiPage(page: WikiPage): ExtWikiPage {
  return {
    id: page.id,
    title: page.title,
    slug: page.slug,
    currentRev: page.currentRev,
    tags: page.tags,
    status: page.status,
    archivedAt: page.archivedAt,
    createdAt: page.createdAt,
    updatedAt: page.updatedAt,
  };
}

export function toExtWikiRevision(revision: WikiRevision): ExtWikiRevision {
  return {
    rev: revision.rev,
    title: revision.title,
    bodyMd: revision.bodyMd,
    tags: revision.tags,
    author: revision.author,
    note: revision.note,
    createdAt: revision.createdAt,
  };
}

export function toExtWikiRevisionSummary(revision: WikiRevisionSummary): ExtWikiRevisionSummary {
  return {
    rev: revision.rev,
    title: revision.title,
    author: revision.author,
    note: revision.note,
    bodyChars: revision.bodyChars,
    createdAt: revision.createdAt,
  };
}

export function toExtWikiDetail(detail: WikiPageDetail): ExtWikiPageDetail {
  return {
    page: toExtWikiPage(detail.page),
    revision: toExtWikiRevision(detail.revision),
    history: detail.history.map(toExtWikiRevisionSummary),
  };
}
