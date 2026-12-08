import { randomUUID } from 'node:crypto';
import {
  BoardColumnCreateSchema,
  BoardColumnPatchSchema,
  BoardCreateSchema,
  BoardPatchSchema,
  CardArchiveSchema,
  CardCreateSchema,
  CardMoveSchema,
  CardReviewSchema,
  CardSubmitSchema,
  CardUpdateSchema,
  DEFAULT_BOARD_COLUMNS,
  DOING_COLUMN_NAME,
  DONE_COLUMN_NAME,
  MAX_BOARD_COLUMNS,
  MAX_CARD_DETAIL_CHARS,
  REVIEW_COLUMN_FALLBACK_NAME,
  REVIEW_COLUMN_NAMES,
  SUBMIT_EVIDENCE_HEADING,
  appendOrder,
  midpointOrder,
  renderCardEvidence,
  upsertCardSection,
  wouldCreateCycle,
  type Board,
  type BoardColumn,
  type BoardDetail,
  type Card,
  type CardAction,
  type CardStatus,
  type Project,
} from '@iflow/shared';
import type { Logger } from '../logger.js';
import type { ProjectService } from './projects.js';
import type { DispatchService } from './dispatch.js';
import type { CommandService } from './commands.js';
import type { ProjectStore } from '../store/project.js';
import { createBoardRepository, type BoardRepository } from '../store/board.js';
import { createWorkerRepository } from '../store/worker.js';
import { createHumanRepository } from '../store/human.js';
import { withTransaction } from '../store/transaction.js';
import { DomainError } from './errors.js';

export interface BoardServiceOptions {
  /** 测试注入时钟；默认 Date.now。 */
  now?: () => number;
}

export interface BoardCardQuery {
  columnId?: string;
  includeArchived?: boolean;
}

interface BoardContext {
  project: Project;
  store: ProjectStore;
  repo: BoardRepository;
}

type MutableCardPatch = {
  title?: string;
  detail?: string;
  assignee?: string | null;
  deps?: string[];
  status?: CardStatus;
  archived?: boolean;
};

/**
 * 影响验收状态的卡片动作：这些动作发生后，旧的提交/验收结论不再代表当前状态。
 * 改派（assigned）、改内容（updated）、改依赖（deps_changed）只是元数据，
 * 不使提交失效——交接协议要求在提交后把 assignee 改派给评审人。
 */
const REVIEW_GATE_ACTIONS: readonly CardAction[] = [
  'submitted',
  'reviewed',
  'moved',
  'status_changed',
  'archived',
];

/**
 * 看板域（P5 T5.1/T5.2）。
 *
 * - **CAS**：所有卡片写入必须带 `rev`；不匹配 → 409 + `details.current`（当前卡片），不静默覆盖。
 * - **稀疏 order**：追加 = last + 1024；插队 = 相邻取中点；只有间隙耗尽才重排整列一次。
 * - **依赖**：`deps` 必须同板存在；成环 409；被依赖卡未 done 时本卡不能置 done；
 *   done 卡被重新打开前要确认没有 done 的依赖方（保持「done ⇒ deps 全 done」不变式）。
 * - **归档只读**：板归档后所有列/卡写入 409 `board_archived`。
 */
export class BoardService {
  private readonly now: () => number;

  constructor(
    private readonly deps: {
      projects: ProjectService;
      dispatch: DispatchService;
      logger: Logger;
      /** 验收通过后给**最近一次提交人**入队 `session_end`；缺省时只记日志（单测/降级）。 */
      commands?: CommandService;
    },
    options: BoardServiceOptions = {},
  ) {
    this.now = options.now ?? (() => Date.now());
  }

  /* ---------------- 板 ---------------- */

  create(slug: string, raw: unknown): Board {
    const { store, repo } = this.writableContext(slug);
    const input = parse(BoardCreateSchema, raw);
    if (repo.findBoardByName(input.name)) {
      throw DomainError.conflict(`看板名已存在: ${input.name}`, { name: input.name });
    }
    const createdBy = input.createdBy ?? input.actor ?? 'user';
    if (createdBy !== 'user') this.requireWorker(slug, createdBy);
    const actor = input.actor ?? createdBy;
    const now = this.nowIso();
    const names = input.columns ?? [...DEFAULT_BOARD_COLUMNS];
    if (names.length > MAX_BOARD_COLUMNS) {
      throw DomainError.validation(`列数不能超过 ${MAX_BOARD_COLUMNS}`);
    }

    const board = withTransaction(store.db, () => {
      const inserted = repo.insertBoard({
        id: randomUUID(),
        name: input.name,
        description: input.description ?? null,
        createdBy,
        createdAt: now,
      });
      let last: number | null = null;
      for (const name of names) {
        const order = appendOrder(last);
        const column = repo.insertColumn({
          id: randomUUID(),
          boardId: inserted.id,
          name,
          order,
          createdAt: now,
        });
        store.appendEvent('board/column_added', {
          boardId: inserted.id,
          columnId: column.id,
          name: column.name,
          order: column.order,
          actor,
        });
        last = column.order;
      }
      store.appendEvent('board/created', {
        boardId: inserted.id,
        name: inserted.name,
        columns: names,
        createdBy,
        actor,
      });
      return inserted;
    });
    this.deps.logger.info('board created', { project: slug, boardId: board.id, columns: names.length });
    return board;
  }

  list(slug: string, includeArchived = true): Board[] {
    return this.context(slug).repo.listBoards(includeArchived);
  }

  get(slug: string, boardId: string): BoardDetail {
    const { repo } = this.context(slug);
    const board = this.requireBoard(repo, boardId);
    return {
      board,
      columns: repo.listColumns(boardId),
      cards: repo.listCards(boardId),
      activity: repo.listActivity(boardId, 50),
    };
  }

  /** 只读列（列表页/工具不需要顺带加载卡片）。 */
  columns(slug: string, boardId: string): BoardColumn[] {
    const { repo } = this.context(slug);
    this.requireBoard(repo, boardId);
    return repo.listColumns(boardId);
  }

  patch(slug: string, boardId: string, raw: unknown): Board {
    const { store, repo } = this.writableContext(slug);
    const board = this.requireBoard(repo, boardId);
    const input = parse(BoardPatchSchema, raw);
    const actor = input.actor ?? 'user';
    const update: {
      name?: string;
      description?: string | null;
      status?: 'active' | 'archived';
      archivedAt?: string | null;
    } = {};
    if (input.name !== undefined) {
      if (input.name !== board.name && repo.findBoardByName(input.name)) {
        throw DomainError.conflict(`看板名已存在: ${input.name}`, { name: input.name });
      }
      update.name = input.name;
    }
    if (input.description !== undefined) update.description = input.description;
    if (input.archived !== undefined && input.archived !== (board.status === 'archived')) {
      update.status = input.archived ? 'archived' : 'active';
      update.archivedAt = input.archived ? (board.archivedAt ?? this.nowIso()) : null;
    }
    if (Object.keys(update).length === 0) return board;

    const updated = withTransaction(store.db, () => {
      const next = repo.updateBoard(boardId, { ...update, updatedAt: this.nowIso() });
      if (!next) throw DomainError.notFound(`看板不存在: ${boardId}`, { boardId });
      store.appendEvent(
        update.status === 'archived' ? 'board/archived' : update.status === 'active' ? 'board/restored' : 'board/updated',
        { boardId, fields: Object.keys(update), actor },
      );
      return next;
    });
    return updated;
  }

  archive(slug: string, boardId: string, actor = 'user'): Board {
    return this.patch(slug, boardId, { archived: true, actor });
  }

  /* ---------------- 列 ---------------- */

  addColumn(slug: string, boardId: string, raw: unknown): BoardColumn {
    const { store, repo } = this.writableContext(slug);
    const board = this.requireActiveBoard(repo, boardId);
    const input = parse(BoardColumnCreateSchema, raw);
    const actor = input.actor ?? 'user';
    const columns = repo.listColumns(boardId);
    if (columns.length >= MAX_BOARD_COLUMNS) {
      throw DomainError.conflict(`列数已达上限 ${MAX_BOARD_COLUMNS}`, { boardId });
    }
    const plan = this.planColumnOrder(repo, board.id, columns, input, null);

    const column = withTransaction(store.db, () => {
      if (plan.reordered > 0) {
        store.appendEvent('board/reordered', { boardId, scope: 'column', count: plan.reordered });
      }
      const inserted = repo.insertColumn({
        id: randomUUID(),
        boardId,
        name: input.name,
        order: plan.order,
        createdAt: this.nowIso(),
      });
      store.appendEvent('board/column_added', {
        boardId,
        columnId: inserted.id,
        name: inserted.name,
        order: inserted.order,
        actor,
      });
      return inserted;
    });
    return column;
  }

  patchColumn(slug: string, boardId: string, columnId: string, raw: unknown): BoardColumn {
    const { store, repo } = this.writableContext(slug);
    const board = this.requireActiveBoard(repo, boardId);
    const column = this.requireColumn(repo, boardId, columnId);
    const input = parse(BoardColumnPatchSchema, raw);
    const actor = input.actor ?? 'user';
    const columns = repo.listColumns(boardId);
    const wantsMove = input.beforeColumnId !== undefined || input.afterColumnId !== undefined;
    const nameChanged = input.name !== undefined && input.name !== column.name;
    if (!wantsMove && !nameChanged) return column;
    const plan = wantsMove ? this.planColumnOrder(repo, board.id, columns, input, columnId) : undefined;

    const updated = withTransaction(store.db, () => {
      if (plan !== undefined && plan.reordered > 0) {
        store.appendEvent('board/reordered', { boardId, scope: 'column', count: plan.reordered });
      }
      const patch: { name?: string; order?: number; updatedAt: string } = { updatedAt: this.nowIso() };
      if (nameChanged) patch.name = input.name;
      if (plan !== undefined) patch.order = plan.order;
      const next = repo.updateColumn(columnId, patch);
      if (!next) throw DomainError.notFound(`列不存在: ${columnId}`, { columnId });
      store.appendEvent('board/column_updated', {
        boardId,
        columnId,
        fields: Object.keys(patch).filter((key) => key !== 'updatedAt'),
        actor,
      });
      return next;
    });
    return updated;
  }

  deleteColumn(slug: string, boardId: string, columnId: string, actor = 'user'): void {
    const { store, repo } = this.writableContext(slug);
    this.requireActiveBoard(repo, boardId);
    this.requireColumn(repo, boardId, columnId);
    const cards = repo.countCardsInColumn(columnId);
    if (cards > 0) {
      throw DomainError.conflict(`列内还有 ${cards} 张卡片，不能删除`, {
        code: 'column_not_empty',
        columnId,
        cardCount: cards,
      });
    }
    if (repo.countColumns(boardId) <= 1) {
      throw DomainError.conflict('看板至少要保留一列', { code: 'last_column', boardId });
    }
    withTransaction(store.db, () => {
      repo.deleteColumn(columnId);
      store.appendEvent('board/column_deleted', { boardId, columnId, actor });
    });
  }

  /* ---------------- 卡 ---------------- */

  listCards(slug: string, boardId: string, query: BoardCardQuery = {}): Card[] {
    const { repo } = this.context(slug);
    this.requireBoard(repo, boardId);
    const cards = repo.listCards(boardId, query.includeArchived ?? false);
    return query.columnId === undefined ? cards : cards.filter((card) => card.columnId === query.columnId);
  }

  getCard(slug: string, boardId: string, cardId: string): Card {
    const { repo } = this.context(slug);
    this.requireBoard(repo, boardId);
    return this.requireCard(repo, boardId, cardId);
  }

  createCard(slug: string, boardId: string, raw: unknown): Card {
    const { project, store, repo } = this.writableContext(slug);
    const board = this.requireActiveBoard(repo, boardId);
    const input = parse(CardCreateSchema, raw);
    assertDetailEncoding(input.detail);
    const actor = input.actor ?? 'user';
    const columns = repo.listColumns(boardId);
    if (columns.length === 0) {
      throw DomainError.conflict('看板没有列，先建列再加卡', { code: 'no_columns', boardId });
    }
    const columnId = input.columnId ?? columns[0]?.id;
    if (columnId === undefined) throw DomainError.conflict('看板没有列', { code: 'no_columns', boardId });
    this.requireColumn(repo, boardId, columnId);

    const allCards = repo.listCards(boardId, true);
    const cardsById = new Map(allCards.map((card) => [card.id, card]));
    const deps = this.normalizeDeps(input.deps);
    this.requireDepsExist(cardsById, deps);
    const status: CardStatus = input.status ?? 'open';
    // D3：新卡没有提交/验收历史，工人不能直接建 done 卡（人工验收放行）。
    if (status === 'done' && !this.isHumanActor(project, store, actor)) {
      throw DomainError.conflict('工人不能直接建 done 卡：需先提交、由他人验收通过', {
        code: 'review_required',
        boardId,
      });
    }
    if (input.status === 'done') {
      const blockers = this.incompleteDeps(cardsById, deps);
      if (blockers.length > 0) {
        throw DomainError.conflict('依赖未完成，不能置为 done', {
          code: 'dependency_incomplete',
          blockers: blockers.map((card) => ({ id: card.id, title: card.title, status: card.status })),
        });
      }
    }
    const assignee = input.assignee ?? null;
    if (assignee !== null) this.requireWorker(project, assignee);

    const siblings = repo.listCardsInColumn(columnId);
    const index = this.resolveCardIndex(siblings, input, undefined);
    const orderPlan = this.planCardOrder(repo, columnId, siblings, index, undefined);
    const now = this.nowIso();

    const card = withTransaction(store.db, () => {
      if (orderPlan.reordered > 0) {
        store.appendEvent('board/reordered', { boardId, columnId, scope: 'card', count: orderPlan.reordered });
      }
      const inserted = repo.insertCard({
        id: randomUUID(),
        boardId,
        columnId,
        title: input.title,
        detail: input.detail ?? '',
        assignee,
        deps,
        status,
        order: orderPlan.order,
        createdAt: now,
      });
      this.recordActivity(store, repo, inserted, 'created', actor, {
        columnId: inserted.columnId,
        status: inserted.status,
        assignee: inserted.assignee,
        deps: inserted.deps,
      }, now);
      return inserted;
    });
    this.deps.logger.info('card created', { project: slug, boardId, cardId: card.id, columnId });
    if (card.assignee !== null) this.dispatchCard(slug, board, card, 'assigned');
    return card;
  }

  updateCard(slug: string, boardId: string, cardId: string, raw: unknown): Card {
    const { project, store, repo } = this.writableContext(slug);
    const board = this.requireActiveBoard(repo, boardId);
    const input = parse(CardUpdateSchema, raw);
    assertDetailEncoding(input.detail);
    const actor = input.actor ?? 'user';
    const current = this.requireCard(repo, boardId, cardId);
    this.requireRev(current, input.rev);
    if (current.archivedAt !== null && input.archived !== false) {
      throw DomainError.conflict('卡片已归档，不能修改', { code: 'card_archived', current });
    }
    if (input.assignee !== undefined && input.assignee !== null) this.requireWorker(project, input.assignee);

    const allCards = repo.listCards(boardId, true);
    const cardsById = new Map(allCards.map((card) => [card.id, card]));
    const deps = input.deps === undefined ? current.deps : this.normalizeDeps(input.deps);
    if (input.deps !== undefined) {
      this.requireDepsExist(cardsById, deps);
      const cycle = wouldCreateCycle(cardId, deps, (id) => cardsById.get(id)?.deps);
      if (cycle) {
        throw DomainError.conflict('依赖成环', { code: 'dependency_cycle', cycle });
      }
    }

    const nextStatus = input.status ?? current.status;
    // D3：工人不能直接把卡置 done；必须已有 accepted review。人工（user/human）视为人工验收放行。
    if (nextStatus === 'done' && current.status !== 'done' && !this.isHumanActor(project, store, actor)) {
      this.requireAcceptedReview(repo, boardId, cardId);
    }
    if (nextStatus === 'done') {
      const blockers = this.incompleteDeps(cardsById, deps);
      if (blockers.length > 0) {
        throw DomainError.conflict('依赖未完成，不能置为 done', {
          code: 'dependency_incomplete',
          blockers: blockers.map((card) => ({ id: card.id, title: card.title, status: card.status })),
        });
      }
    }
    if (current.status === 'done' && nextStatus === 'open') {
      const dependents = allCards.filter(
        (card) =>
          card.id !== cardId && card.status === 'done' && card.archivedAt === null && card.deps.includes(cardId),
      );
      if (dependents.length > 0) {
        throw DomainError.conflict('已有 done 卡片依赖本卡，不能重新打开', {
          code: 'dependent_done',
          dependents: dependents.map((card) => ({ id: card.id, title: card.title })),
        });
      }
    }

    const patch: MutableCardPatch = {};
    if (input.title !== undefined && input.title !== current.title) patch.title = input.title;
    if (input.detail !== undefined && input.detail !== current.detail) patch.detail = input.detail;
    if (input.assignee !== undefined && input.assignee !== current.assignee) patch.assignee = input.assignee;
    if (input.deps !== undefined && !sameIds(deps, current.deps)) patch.deps = deps;
    if (input.status !== undefined && input.status !== current.status) patch.status = input.status;
    if (input.archived !== undefined) {
      if (input.archived && current.archivedAt === null) patch.archived = true;
      if (!input.archived && current.archivedAt !== null) patch.archived = false;
    }
    if (Object.keys(patch).length === 0) return current;

    const action: CardAction = decideAction(patch);
    const now = this.nowIso();
    const updated = withTransaction(store.db, () => {
      const next = repo.updateCard(
        cardId,
        {
          ...(patch.title === undefined ? {} : { title: patch.title }),
          ...(patch.detail === undefined ? {} : { detail: patch.detail }),
          ...(patch.assignee === undefined ? {} : { assignee: patch.assignee }),
          ...(patch.deps === undefined ? {} : { deps: patch.deps }),
          ...(patch.status === undefined ? {} : { status: patch.status }),
          ...(patch.archived === undefined ? {} : { archivedAt: patch.archived ? now : null }),
        },
        now,
      );
      if (!next) throw DomainError.notFound(`卡片不存在: ${cardId}`, { cardId });
      this.recordActivity(
        store,
        repo,
        next,
        action,
        actor,
        {
          fields: Object.keys(patch).filter((key) => key !== 'archived'),
          ...(patch.assignee === undefined ? {} : { assignee: patch.assignee, previousAssignee: current.assignee }),
          ...(patch.status === undefined ? {} : { status: patch.status, previousStatus: current.status }),
          ...(patch.deps === undefined ? {} : { deps: patch.deps }),
          ...(patch.archived === undefined ? {} : { archived: patch.archived }),
        },
        now,
      );
      return next;
    });
    this.deps.logger.info('card updated', { project: slug, boardId, cardId, rev: updated.rev, action });
    // T5.3：指派 → interactive；状态变更 → batch。两者都走 `POST /work` 同一条入队路径，
    // dedupeKey 带写入后的 rev，所以「同一 rev 重复指派」不会重复派工。
    if (patch.assignee !== undefined && updated.assignee !== null) {
      this.dispatchCard(slug, board, updated, 'assigned');
    } else if (patch.status !== undefined) {
      this.dispatchCard(slug, board, updated, 'status_changed');
    }
    return updated;
  }

  moveCard(slug: string, boardId: string, cardId: string, raw: unknown): Card {
    const { store, repo } = this.writableContext(slug);
    this.requireActiveBoard(repo, boardId);
    const input = parse(CardMoveSchema, raw);
    const actor = input.actor ?? 'user';
    const current = this.requireCard(repo, boardId, cardId);
    this.requireRev(current, input.rev);
    if (current.archivedAt !== null) {
      throw DomainError.conflict('卡片已归档，不能移动', { code: 'card_archived', current });
    }
    this.requireColumn(repo, boardId, input.columnId);

    const targetCards = repo.listCardsInColumn(input.columnId);
    const movingIndex = targetCards.findIndex((card) => card.id === cardId);
    const others = targetCards.filter((card) => card.id !== cardId);
    const index = this.resolveCardIndex(others, input, cardId);
    // 同列且位置没变 → 幂等返回（不 +rev，避免无意义 CAS 冲突）。
    if (input.columnId === current.columnId && index === movingIndex) return current;

    const orderPlan = this.planCardOrder(repo, input.columnId, others, index, cardId);
    const now = this.nowIso();
    const moved = withTransaction(store.db, () => {
      if (orderPlan.reordered > 0) {
        store.appendEvent('board/reordered', {
          boardId,
          columnId: input.columnId,
          scope: 'card',
          count: orderPlan.reordered,
        });
      }
      const next = repo.updateCard(
        cardId,
        { columnId: input.columnId, order: orderPlan.order },
        now,
      );
      if (!next) throw DomainError.notFound(`卡片不存在: ${cardId}`, { cardId });
      this.recordActivity(
        store,
        repo,
        next,
        'moved',
        actor,
        {
          fromColumnId: current.columnId,
          toColumnId: input.columnId,
          fromOrder: current.order,
          toOrder: next.order,
        },
        now,
      );
      return next;
    });
    this.deps.logger.info('card moved', {
      project: slug,
      boardId,
      cardId,
      from: current.columnId,
      to: input.columnId,
    });
    return moved;
  }

  /* ---------------- 提交 / 验收（C1，契约见 doc/plan/acceptance-handoff.md §3） ---------------- */

  /**
   * 工人提交验收证据（提交 ≠ 完成）。
   *
   * - 证据必填（files / verification 至少一条，unverified 必须显式、可为空）；
   * - detail 追加/替换「## 提交证据」段；
   * - 移入「待评审」（缺失时创建「待验收」并放在「已完成」之前）；
   * - 写 `submitted` 活动，`status` 仍为 `open`。
   */
  submitCard(slug: string, boardId: string, cardId: string, raw: unknown): Card {
    const { store, repo } = this.writableContext(slug);
    this.requireActiveBoard(repo, boardId);
    const input = parse(CardSubmitSchema, raw);
    const actor = input.actor ?? 'user';
    const current = this.requireCard(repo, boardId, cardId);
    this.requireRev(current, input.rev);
    if (current.archivedAt !== null) {
      throw DomainError.conflict('卡片已归档，不能提交', { code: 'card_archived', current });
    }
    if (current.status === 'done') {
      throw DomainError.conflict('卡片已完成，不能再次提交', { code: 'card_done', current });
    }
    const detail = upsertCardSection(current.detail, SUBMIT_EVIDENCE_HEADING, renderCardEvidence(input.evidence));
    assertDetailEncoding(detail);
    if (detail.length > MAX_CARD_DETAIL_CHARS) {
      throw DomainError.validation(`卡片 detail 超过 ${MAX_CARD_DETAIL_CHARS} 字符`, {
        code: 'detail_too_long',
        length: detail.length,
      });
    }
    const now = this.nowIso();
    const submitted = withTransaction(store.db, () => {
      const column = this.reviewColumn(repo, store, boardId, actor);
      const order = this.appendOrderInColumn(repo, store, boardId, column.id, cardId, current.columnId);
      const next = repo.updateCard(
        cardId,
        { detail, columnId: column.id, status: 'open', ...(order === undefined ? {} : { order }) },
        now,
      );
      if (!next) throw DomainError.notFound(`卡片不存在: ${cardId}`, { cardId });
      this.recordActivity(store, repo, next, 'submitted', actor, { evidence: input.evidence }, now);
      return next;
    });
    this.deps.logger.info('card submitted', {
      project: slug,
      boardId,
      cardId,
      actor,
      rev: submitted.rev,
      columnId: submitted.columnId,
    });
    return submitted;
  }

  /**
   * 验收人给出结论（D3/D6）。
   *
   * - `actor` 等于最近一次提交人时拒绝（作者不能自验；提交后改派 assignee 不影响判定）；
   * - 只接受「最近一次影响验收状态的活动为 `submitted`」的卡：改派/编辑不使提交失效，
   *   但移动、状态变更、归档或已验收之后必须重新提交；
   * - accepted → `status=done` + 移「已完成」+ `reviewed(attempt)` + 入队 `session_end`（C3 实现）；
   * - rejected → `status=open` + 移「进行中」+ `reviewed(attempt+1)`。
   *
   * `attempt` = 该卡累计提交次数：第 1 次提交后的审核记 1；打回记下一轮（2），
   * 返工后第 2 次提交被接受时记 2，与「第 N 次尝试」语义一致。
   */
  reviewCard(slug: string, boardId: string, cardId: string, raw: unknown): Card {
    const { project, store, repo } = this.writableContext(slug);
    this.requireActiveBoard(repo, boardId);
    const input = parse(CardReviewSchema, raw);
    const actor = input.actor ?? 'user';
    const current = this.requireCard(repo, boardId, cardId);
    this.requireRev(current, input.rev);
    if (current.archivedAt !== null) {
      throw DomainError.conflict('卡片已归档，不能验收', { code: 'card_archived', current });
    }
    if (current.status === 'done') {
      throw DomainError.conflict('卡片已完成，不能再次验收', { code: 'card_done', current });
    }
    const latest = repo.latestActivityAmong(boardId, cardId, REVIEW_GATE_ACTIONS);
    if (!latest || latest.action !== 'submitted') {
      throw DomainError.conflict('卡片最近一次影响验收状态的活动不是提交，不能验收', {
        code: 'submit_required',
        cardId,
        latestAction: latest?.action ?? null,
      });
    }
    // 作者 = 最近一次提交人。提交后常把 assignee 改派给评审人，因此不能用当前 assignee 判定作者。
    if (actor === latest.actor) {
      throw DomainError.forbidden('作者不能验收自己的卡片（actor 不能等于提交人）', {
        code: 'self_review_forbidden',
        cardId,
        author: latest.actor,
      });
    }
    const attempt = Math.max(1, repo.countActivity(boardId, cardId, 'submitted'));
    const evidenceRefs = input.evidenceRefs ?? [];
    const now = this.nowIso();
    const reviewed = withTransaction(store.db, () => {
      if (input.verdict === 'accepted') {
        const cardsById = new Map(repo.listCards(boardId, true).map((card) => [card.id, card]));
        const blockers = this.incompleteDeps(cardsById, current.deps);
        if (blockers.length > 0) {
          throw DomainError.conflict('依赖未完成，不能验收通过', {
            code: 'dependency_incomplete',
            blockers: blockers.map((card) => ({ id: card.id, title: card.title, status: card.status })),
          });
        }
        const column = this.namedColumn(repo, store, boardId, DONE_COLUMN_NAME, {}, actor);
        const order = this.appendOrderInColumn(repo, store, boardId, column.id, cardId, current.columnId);
        const next = repo.updateCard(
          cardId,
          { status: 'done', columnId: column.id, ...(order === undefined ? {} : { order }) },
          now,
        );
        if (!next) throw DomainError.notFound(`卡片不存在: ${cardId}`, { cardId });
        this.recordActivity(
          store,
          repo,
          next,
          'reviewed',
          actor,
          { verdict: 'accepted', note: input.note, evidenceRefs, attempt },
          now,
        );
        return next;
      }

      const reviewColumn = this.reviewColumn(repo, store, boardId, actor);
      const column = this.namedColumn(
        repo,
        store,
        boardId,
        DOING_COLUMN_NAME,
        { beforeColumnId: reviewColumn.id },
        actor,
      );
      const order = this.appendOrderInColumn(repo, store, boardId, column.id, cardId, current.columnId);
      const next = repo.updateCard(
        cardId,
        { status: 'open', columnId: column.id, ...(order === undefined ? {} : { order }) },
        now,
      );
      if (!next) throw DomainError.notFound(`卡片不存在: ${cardId}`, { cardId });
      this.recordActivity(
        store,
        repo,
        next,
        'reviewed',
        actor,
        { verdict: 'rejected', note: input.note, evidenceRefs, attempt: attempt + 1 },
        now,
      );
      return next;
    });
    if (input.verdict === 'accepted') this.enqueueSessionEnd(project, reviewed, latest.actor);
    this.deps.logger.info('card reviewed', {
      project: slug,
      boardId,
      cardId,
      actor,
      verdict: input.verdict,
      attempt,
      rev: reviewed.rev,
    });
    return reviewed;
  }

  archiveCard(slug: string, boardId: string, cardId: string, raw: unknown): Card {
    const input = parse(CardArchiveSchema, raw);
    return this.updateCard(slug, boardId, cardId, { ...input, archived: true });
  }

  activity(slug: string, boardId: string, limit = 50, cardId?: string): ReturnType<BoardRepository['listActivity']> {
    const { repo } = this.context(slug);
    this.requireBoard(repo, boardId);
    const bounded = Math.min(Math.max(1, limit), 200);
    return repo.listActivity(boardId, bounded, cardId);
  }

  /* ---------------- 内部 ---------------- */

  /**
   * 卡片指派/状态变更 → `POST /work`（source=board，T5.3）。
   *
   * 不直接触碰工人会话：与频道消息一样经调度器入队，由插件 claim 后唤醒。
   * 入队失败不回滚卡片写入（指派已经落库，下一轮可再触发），只记日志。
   */
  private dispatchCard(
    slug: string,
    board: Board,
    card: Card,
    kind: 'assigned' | 'status_changed',
  ): void {
    const assignee = card.assignee;
    if (assignee === null) return;
    const label = kind === 'assigned' ? '卡片指派' : '卡片状态变更';
    const text = [
      `【看板 · ${label}】${board.name} / ${card.title}（cardId=${card.id}，rev=${card.rev}，状态=${card.status}）`,
      ...(card.detail.length > 0 ? [`详情：${truncate(card.detail, 800)}`] : []),
      `后续用 board_move_card 移动卡片、board_add_card 拆任务；改内容前先 board_get_card 拿最新 rev。`,
    ].join('\n');
    try {
      const response = this.deps.dispatch.enqueue(slug, {
        workerId: assignee,
        source: 'board',
        sourceRef: card.id,
        priority: kind === 'assigned' ? 'interactive' : 'batch',
        dedupeKey: `card:${card.id}:${card.rev}`,
        payload: {
          text,
          kind,
          boardId: board.id,
          boardName: board.name,
          cardId: card.id,
          columnId: card.columnId,
          title: card.title,
          status: card.status,
          rev: card.rev,
          assignee,
        },
      });
      this.deps.logger.info('board dispatch enqueued', {
        project: slug,
        boardId: board.id,
        cardId: card.id,
        workerId: assignee,
        rev: card.rev,
        kind,
        requestId: response.request.id,
        deduped: response.deduped,
      });
    } catch (error) {
      this.deps.logger.warn('board dispatch failed', {
        project: slug,
        boardId: board.id,
        cardId: card.id,
        workerId: assignee,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private recordActivity(
    store: ProjectStore,
    repo: BoardRepository,
    card: Card,
    action: CardAction,
    actor: string,
    detail: Record<string, unknown>,
    at: string,
  ): void {
    repo.insertActivity({
      id: randomUUID(),
      boardId: card.boardId,
      cardId: card.id,
      rev: card.rev,
      action,
      actor,
      detail,
      at,
    });
    store.appendEvent(`board/card_${action}`, {
      boardId: card.boardId,
      cardId: card.id,
      rev: card.rev,
      action,
      actor,
      ...detail,
    });
  }

  /**
   * 目标列里追加卡片的 order：同列保持原序（返回 undefined）；
   * 跨列取列尾，间隙耗尽会重排一次并写 `board/reordered`。
   */
  private appendOrderInColumn(
    repo: BoardRepository,
    store: ProjectStore,
    boardId: string,
    columnId: string,
    cardId: string,
    currentColumnId: string,
  ): number | undefined {
    if (columnId === currentColumnId) return undefined;
    const siblings = repo.listCardsInColumn(columnId).filter((card) => card.id !== cardId);
    const plan = this.planCardOrder(repo, columnId, siblings, siblings.length, cardId);
    if (plan.reordered > 0) {
      store.appendEvent('board/reordered', { boardId, columnId, scope: 'card', count: plan.reordered });
    }
    return plan.order;
  }

  /** 评审列：优先「待评审」，其次「待验收」，都没有则在「已完成」之前建「待验收」。 */
  private reviewColumn(repo: BoardRepository, store: ProjectStore, boardId: string, actor: string): BoardColumn {
    const columns = repo.listColumns(boardId);
    for (const name of REVIEW_COLUMN_NAMES) {
      const found = columns.find((column) => column.name === name);
      if (found) return found;
    }
    const done = columns.find((column) => column.name === DONE_COLUMN_NAME);
    return this.insertColumnAt(
      repo,
      store,
      boardId,
      REVIEW_COLUMN_FALLBACK_NAME,
      done === undefined ? {} : { beforeColumnId: done.id },
      actor,
    );
  }

  /** 按名字取列，缺失时在指定位置创建（验收目标列兜底）。 */
  private namedColumn(
    repo: BoardRepository,
    store: ProjectStore,
    boardId: string,
    name: string,
    position: { beforeColumnId?: string; afterColumnId?: string },
    actor: string,
  ): BoardColumn {
    const found = repo.listColumns(boardId).find((column) => column.name === name);
    if (found) return found;
    return this.insertColumnAt(repo, store, boardId, name, position, actor);
  }

  private insertColumnAt(
    repo: BoardRepository,
    store: ProjectStore,
    boardId: string,
    name: string,
    position: { beforeColumnId?: string; afterColumnId?: string },
    actor: string,
  ): BoardColumn {
    const columns = repo.listColumns(boardId);
    const plan = this.planColumnOrder(repo, boardId, columns, position, null);
    if (plan.reordered > 0) {
      store.appendEvent('board/reordered', { boardId, scope: 'column', count: plan.reordered });
    }
    const created = repo.insertColumn({
      id: randomUUID(),
      boardId,
      name,
      order: plan.order,
      createdAt: this.nowIso(),
    });
    store.appendEvent('board/column_added', {
      boardId,
      columnId: created.id,
      name: created.name,
      order: created.order,
      actor,
    });
    this.deps.logger.info('board column created', { boardId, columnId: created.id, name, actor });
    return created;
  }

  /** 人工操作者：`user` / `human` 或项目里登记的人工账号；其余按工人处理。 */
  private isHumanActor(project: Project, store: ProjectStore, actor: string): boolean {
    if (actor === 'user' || actor === 'human') return true;
    return createHumanRepository(store.db, project.id).find(actor) !== undefined;
  }

  /** D3 门禁：工人置 done 之前，最近一次实质状态变更必须是 accepted review。 */
  private requireAcceptedReview(repo: BoardRepository, boardId: string, cardId: string): void {
    const latestReview = repo.latestActivityAmong(boardId, cardId, REVIEW_GATE_ACTIONS);
    if (latestReview?.action === 'reviewed' && latestReview.detail.verdict === 'accepted') return;
    throw DomainError.conflict(
      '工人不能直接把卡片置为 done：需先 board_submit_card 提交、由他人 board_review_card 验收通过',
      {
        code: 'review_required',
        cardId,
        latestAction: latestReview?.action ?? null,
        latestVerdict: typeof latestReview?.detail.verdict === 'string' ? latestReview.detail.verdict : null,
      },
    );
  }

  /**
   * 验收通过后的收尾（D6/D8）：给**最近一次提交人**入队 `session_end` 指令。
   *
   * 不能用当前 assignee：提交后会把卡改派给 reviewer 去验收，按 assignee 会关掉
   * 评审会话。作者的唯一来源是最近一次 `submitted` 活动的 actor（与 D3 同源）。
   * 复用现有 `dispatch_command` 列/表，不加字段；`reason='card:<id>'` 供插件
   * 判断会话 taskRef 是否匹配。入队失败不回滚验收（卡已 done），只记错误日志。
   */
  private enqueueSessionEnd(project: Project, card: Card, workerId: string): void {
    const reason = `card:${card.id}`;
    const commands = this.deps.commands;
    if (!commands) {
      this.deps.logger.warn('card accepted but command service unavailable; session_end not enqueued', {
        project: project.slug,
        boardId: card.boardId,
        cardId: card.id,
        workerId,
        reason,
      });
      return;
    }
    try {
      const command = commands.enqueue(project.slug, {
        workerId,
        kind: 'session_end',
        reason,
      });
      commands.wake();
      this.deps.logger.info('card accepted; session_end enqueued', {
        project: project.slug,
        boardId: card.boardId,
        cardId: card.id,
        workerId,
        commandId: command.id,
        reason,
      });
    } catch (error) {
      this.deps.logger.error('card accepted but session_end enqueue failed', {
        project: project.slug,
        boardId: card.boardId,
        cardId: card.id,
        workerId,
        reason,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** 位置参数 → 在（已排除移动卡片的）兄弟列表里的插入下标。 */
  private resolveCardIndex(
    siblings: readonly Card[],
    position: { beforeCardId?: string; afterCardId?: string },
    movingCardId: string | undefined,
  ): number {
    if (position.beforeCardId !== undefined && position.afterCardId !== undefined) {
      throw DomainError.validation('beforeCardId 与 afterCardId 不能同时使用');
    }
    if (position.beforeCardId !== undefined) {
      if (position.beforeCardId === movingCardId) throw DomainError.validation('不能相对自己定位');
      const index = siblings.findIndex((card) => card.id === position.beforeCardId);
      if (index < 0) {
        throw DomainError.notFound(`目标卡片不在该列: ${position.beforeCardId}`, {
          cardId: position.beforeCardId,
        });
      }
      return index;
    }
    if (position.afterCardId !== undefined) {
      if (position.afterCardId === movingCardId) throw DomainError.validation('不能相对自己定位');
      const index = siblings.findIndex((card) => card.id === position.afterCardId);
      if (index < 0) {
        throw DomainError.notFound(`目标卡片不在该列: ${position.afterCardId}`, {
          cardId: position.afterCardId,
        });
      }
      return index + 1;
    }
    return siblings.length;
  }

  /**
   * 计算目标 order；间隙耗尽时重排整列一次并重新取中点（验收 6）。
   * 返回实际重排的卡片数，由调用方写 `board/reordered` 事件。
   */
  private planCardOrder(
    repo: BoardRepository,
    columnId: string,
    siblings: readonly Card[],
    index: number,
    movingCardId: string | undefined,
  ): { order: number; reordered: number } {
    const left = index > 0 ? (siblings[index - 1]?.order ?? null) : null;
    const right = index < siblings.length ? (siblings[index]?.order ?? null) : null;
    const order = midpointOrder(left, right);
    if (order !== null) return { order, reordered: 0 };
    const count = repo.reorderCards(columnId);
    const refreshed = repo.listCardsInColumn(columnId).filter((card) => card.id !== movingCardId);
    const nextLeft = index > 0 ? (refreshed[index - 1]?.order ?? null) : null;
    const nextRight = index < refreshed.length ? (refreshed[index]?.order ?? null) : null;
    return { order: midpointOrder(nextLeft, nextRight) ?? appendOrder(nextLeft), reordered: count };
  }

  /**
   * 列的位置参数 → 目标 order（排除被移动列自身）。
   * 间隙耗尽时先重排整板列一次，再取中点。
   */
  private planColumnOrder(
    repo: BoardRepository,
    boardId: string,
    columns: readonly BoardColumn[],
    position: { beforeColumnId?: string; afterColumnId?: string },
    movingColumnId: string | null,
  ): { order: number; reordered: number; index: number } {
    if (position.beforeColumnId !== undefined && position.afterColumnId !== undefined) {
      throw DomainError.validation('beforeColumnId 与 afterColumnId 不能同时使用');
    }
    if (movingColumnId !== null) {
      if (position.beforeColumnId === movingColumnId || position.afterColumnId === movingColumnId) {
        throw DomainError.validation('不能相对自己定位');
      }
    }
    const others = columns.filter((column) => column.id !== movingColumnId);
    let index = others.length;
    if (position.beforeColumnId !== undefined) {
      index = others.findIndex((column) => column.id === position.beforeColumnId);
      if (index < 0) {
        throw DomainError.notFound(`目标列不存在: ${position.beforeColumnId}`, {
          columnId: position.beforeColumnId,
        });
      }
    } else if (position.afterColumnId !== undefined) {
      const found = others.findIndex((column) => column.id === position.afterColumnId);
      if (found < 0) {
        throw DomainError.notFound(`目标列不存在: ${position.afterColumnId}`, {
          columnId: position.afterColumnId,
        });
      }
      index = found + 1;
    }
    const left = index > 0 ? (others[index - 1]?.order ?? null) : null;
    const right = index < others.length ? (others[index]?.order ?? null) : null;
    const order = midpointOrder(left, right);
    if (order !== null) return { order, reordered: 0, index };
    const count = repo.reorderColumns(boardId);
    const refreshed = repo.listColumns(boardId).filter((column) => column.id !== movingColumnId);
    const nextLeft = index > 0 ? (refreshed[index - 1]?.order ?? null) : null;
    const nextRight = index < refreshed.length ? (refreshed[index]?.order ?? null) : null;
    return {
      order: midpointOrder(nextLeft, nextRight) ?? appendOrder(nextLeft),
      reordered: count,
      index,
    };
  }

  private normalizeDeps(deps: readonly string[] | undefined): string[] {
    // 保留调用方顺序，去重。
    const seen = new Set<string>();
    const result: string[] = [];
    for (const id of deps ?? []) {
      if (seen.has(id)) continue;
      seen.add(id);
      result.push(id);
    }
    return result;
  }

  private requireDepsExist(cardsById: ReadonlyMap<string, Card>, deps: readonly string[]): void {
    for (const id of deps) {
      const card = cardsById.get(id);
      if (!card || card.archivedAt !== null) {
        throw DomainError.notFound(`依赖卡片不存在或已归档: ${id}`, { cardId: id });
      }
    }
  }

  private incompleteDeps(cardsById: ReadonlyMap<string, Card>, deps: readonly string[]): Card[] {
    const blockers: Card[] = [];
    for (const id of deps) {
      const card = cardsById.get(id);
      if (!card || card.status !== 'done') {
        if (card) blockers.push(card);
        else throw DomainError.conflict(`依赖卡片不存在: ${id}`, { code: 'dependency_missing', cardId: id });
      }
    }
    return blockers;
  }

  private requireRev(card: Card, rev: number): void {
    if (card.rev === rev) return;
    throw DomainError.conflict('卡片已被更新（rev 冲突）', {
      code: 'card_conflict',
      expectedRev: card.rev,
      current: card,
    });
  }

  private requireBoard(repo: BoardRepository, boardId: string): Board {
    const board = repo.findBoard(boardId);
    if (!board) throw DomainError.notFound(`看板不存在: ${boardId}`, { boardId });
    return board;
  }

  private requireActiveBoard(repo: BoardRepository, boardId: string): Board {
    const board = this.requireBoard(repo, boardId);
    if (board.status === 'archived') {
      throw DomainError.conflict('看板已归档，只读', { code: 'board_archived', boardId });
    }
    return board;
  }

  private requireColumn(repo: BoardRepository, boardId: string, columnId: string): BoardColumn {
    const column = repo.findColumn(columnId);
    if (!column || column.boardId !== boardId) {
      throw DomainError.notFound(`列不存在: ${columnId}`, { columnId, boardId });
    }
    return column;
  }

  private requireCard(repo: BoardRepository, boardId: string, cardId: string): Card {
    const card = repo.findCard(cardId);
    if (!card || card.boardId !== boardId) {
      throw DomainError.notFound(`卡片不存在: ${cardId}`, { cardId, boardId });
    }
    return card;
  }

  private requireWorker(projectOrSlug: Project | string, workerId: string): void {
    const project = typeof projectOrSlug === 'string' ? this.deps.projects.get(projectOrSlug) : projectOrSlug;
    const store = this.deps.projects.projectStore(project);
    const worker = createWorkerRepository(store.db, project.id).find(workerId);
    if (!worker) throw DomainError.notFound(`工人不存在: ${workerId}`, { workerId });
  }

  private context(slug: string): BoardContext {
    const project = this.deps.projects.get(slug);
    const store = this.deps.projects.projectStore(project);
    return { project, store, repo: createBoardRepository(store.db, project.id) };
  }

  private writableContext(slug: string): BoardContext {
    const context = this.context(slug);
    if (context.project.archivedAt !== null) {
      throw DomainError.archived(`项目已归档，不能修改看板: ${slug}`, { slug });
    }
    return context;
  }

  private nowIso(): string {
    return new Date(this.now()).toISOString();
  }
}

function assertDetailEncoding(detail: string | undefined): void {
  if (detail === undefined) return;
  if (detail.includes('\uFFFD')) {
    throw DomainError.validation('卡片 detail 含替换字符 U+FFFD（疑似非 UTF-8 编码损坏），已拒绝写入', {
      code: 'detail_encoding_invalid',
    });
  }
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((id, index) => id === b[index]);
}

function truncate(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}

function decideAction(patch: MutableCardPatch): CardAction {
  if (patch.archived === true) return 'archived';
  if (patch.status !== undefined) return 'status_changed';
  if (patch.assignee !== undefined) return 'assigned';
  if (patch.deps !== undefined) return 'deps_changed';
  return 'updated';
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
