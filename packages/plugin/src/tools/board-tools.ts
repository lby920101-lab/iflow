import type { Board, BoardColumn, BoardDetail, Card } from '@iflow/shared';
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

function boardPath(suffix: string): string {
  return `/boards${suffix}`;
}

function boardCardPath(caller: CallerContext, boardId: string, cardId: string, suffix = ''): string {
  return projectPath(
    caller,
    `/boards/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(cardId)}${suffix}`,
  );
}

function stringListArg(args: Record<string, unknown>, key: string): string[] | undefined {
  const value = args[key];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : undefined;
}

function cardSummary(card: Card): Record<string, unknown> {
  return {
    id: card.id,
    boardId: card.boardId,
    columnId: card.columnId,
    title: card.title,
    status: card.status,
    rev: card.rev,
    order: card.order,
    assignee: card.assignee,
    deps: card.deps,
    archivedAt: card.archivedAt,
    updatedAt: card.updatedAt,
  };
}

function columnSummary(column: BoardColumn): Record<string, unknown> {
  return { id: column.id, name: column.name, order: column.order };
}

function boardSummary(board: Board): Record<string, unknown> {
  return {
    id: board.id,
    name: board.name,
    description: board.description,
    status: board.status,
    archivedAt: board.archivedAt,
  };
}

/** 409 时把「当前 rev」带进错误文案，模型才知道下一步该读最新值而不是盲重试。 */
function conflictHint(error: unknown): string {
  if (!(error instanceof ServiceClientError) || error.status !== 409) return '';
  const details = error.details as
    | { code?: string; expectedRev?: number; current?: { rev?: number; page?: { currentRev?: number } } }
    | undefined;
  if (details?.expectedRev === undefined) return '';
  return `（冲突 ${details.code ?? 'conflict'}：当前 rev=${details.expectedRev}，请先用 board_list 读取最新卡片再重试）`;
}

/**
 * 看板工具（P5 T5.6 / C1）：`board_create / board_list / board_add_card / board_update_card /
 * board_move_card / board_submit_card / board_review_card`。
 *
 * 与 SPA 共用同一套 REST/领域层（验收 4）；写操作都带 actor=调用工人，
 * 卡片修改必须带 `rev`（CAS），冲突会把当前 rev 返回给模型。
 */
export function createBoardTools(runtime: ToolRuntime): HostToolDefinition[] {
  return [
    textTool(
      'board_create',
      'Create a kanban board in the current project (default columns: 待办/进行中/已完成). Returns the board and its column ids.',
      {
        type: 'object',
        properties: {
          name: { type: 'string' },
          description: { type: 'string' },
          columns: { type: 'array', items: { type: 'string' } },
        },
        required: ['name'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'board_create');
        if (denied) return denied;
        const name = stringArg(args, 'name')?.trim();
        if (!name) return failure('name 必填');
        try {
          const board = await caller.client.request<Board>(projectPath(caller, boardPath('')), {
            method: 'POST',
            body: {
              name,
              ...(stringArg(args, 'description') ? { description: stringArg(args, 'description') } : {}),
              ...(stringListArg(args, 'columns') ? { columns: stringListArg(args, 'columns') } : {}),
              createdBy: caller.workerId,
              actor: caller.workerId,
            },
          });
          const detail = await caller.client.request<BoardDetail>(
            projectPath(caller, boardPath(`/${encodeURIComponent(board.id)}`)),
          );
          return result(true, `已创建看板 ${board.name}（${board.id}），共 ${detail.columns.length} 列。`, {
            board: boardSummary(board),
            columns: detail.columns.map(columnSummary),
          });
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'board_list',
      'List boards in the current project. Pass boardId to get one board snapshot (columns + cards + recent activity).',
      {
        type: 'object',
        properties: {
          boardId: { type: 'string' },
          includeArchived: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'board_list');
        if (denied) return denied;
        const boardId = idArg(args, 'boardId');
        try {
          if (boardId) {
            const detail = await caller.client.request<BoardDetail>(
              projectPath(caller, boardPath(`/${encodeURIComponent(boardId)}`)),
            );
            return result(
              true,
              `看板 ${detail.board.name}：${detail.columns.length} 列 / ${detail.cards.length} 张卡。`,
              {
                board: boardSummary(detail.board),
                columns: detail.columns.map(columnSummary),
                cards: detail.cards.map(cardSummary),
                activity: detail.activity.slice(0, 20),
              },
            );
          }
          const includeArchived = args.includeArchived === true;
          const response = await caller.client.request<{ items: Board[] }>(
            projectPath(caller, boardPath(`?includeArchived=${includeArchived ? '1' : '0'}`)),
          );
          return result(true, `共 ${response.items.length} 个看板。`, response.items.map(boardSummary));
        } catch (error) {
          return failure(toMessage(error));
        }
      },
    ),

    textTool(
      'board_add_card',
      'Add a card to a board column (default: first column). Optionally assign a workerId — assignment enqueues an interactive work_request so they get woken. Dependencies must reference existing cards in the same board.',
      {
        type: 'object',
        properties: {
          boardId: { type: 'string' },
          title: { type: 'string' },
          detail: { type: 'string' },
          columnId: { type: 'string' },
          assignee: { type: 'string' },
          deps: { type: 'array', items: { type: 'string' } },
          status: { type: 'string', enum: ['open', 'done'] },
          beforeCardId: { type: 'string' },
          afterCardId: { type: 'string' },
        },
        required: ['boardId', 'title'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'board_add_card');
        if (denied) return denied;
        const boardId = idArg(args, 'boardId');
        const title = stringArg(args, 'title')?.trim();
        if (!boardId) return failure('boardId 必填');
        if (!title) return failure('title 必填');
        const status = stringArg(args, 'status');
        try {
          const card = await caller.client.request<Card>(
            projectPath(caller, `/boards/${encodeURIComponent(boardId)}/cards`),
            {
              method: 'POST',
              body: {
                title,
                ...(stringArg(args, 'detail') === undefined ? {} : { detail: stringArg(args, 'detail') }),
                ...(idArg(args, 'columnId') === undefined ? {} : { columnId: idArg(args, 'columnId') }),
                ...(idArg(args, 'assignee') === undefined ? {} : { assignee: idArg(args, 'assignee') }),
                ...(stringListArg(args, 'deps') === undefined ? {} : { deps: stringListArg(args, 'deps') }),
                ...(status === 'open' || status === 'done' ? { status } : {}),
                ...(idArg(args, 'beforeCardId') === undefined ? {} : { beforeCardId: idArg(args, 'beforeCardId') }),
                ...(idArg(args, 'afterCardId') === undefined ? {} : { afterCardId: idArg(args, 'afterCardId') }),
                actor: caller.workerId,
              },
            },
          );
          return result(
            true,
            `已加卡「${card.title}」（${card.id}，rev=${card.rev}）${card.assignee ? `，指派给 ${card.assignee} 并已派工` : ''}。`,
            cardSummary(card),
          );
        } catch (error) {
          return failure(`${toMessage(error)}${conflictHint(error)}`);
        }
      },
    ),

    textTool(
      'board_update_card',
      'Update a card (title/detail/assignee/deps/status/archived) with CAS rev. A stale rev returns 409 with the latest rev; read the card again before retrying. Use clearAssignee=true to unassign, deps=[] to clear dependencies. Workers cannot set status=done directly — use board_submit_card and let a different reviewer accept it (humans may set done manually).',
      {
        type: 'object',
        properties: {
          boardId: { type: 'string' },
          cardId: { type: 'string' },
          rev: { type: 'number' },
          title: { type: 'string' },
          detail: { type: 'string' },
          assignee: { type: 'string' },
          clearAssignee: { type: 'boolean' },
          deps: { type: 'array', items: { type: 'string' } },
          status: { type: 'string', enum: ['open', 'done'] },
          archived: { type: 'boolean' },
        },
        required: ['boardId', 'cardId', 'rev'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'board_update_card');
        if (denied) return denied;
        const boardId = idArg(args, 'boardId');
        const cardId = idArg(args, 'cardId');
        const rev = typeof args.rev === 'number' ? args.rev : Number(args.rev);
        if (!boardId) return failure('boardId 必填');
        if (!cardId) return failure('cardId 必填');
        if (!Number.isInteger(rev) || rev < 1) return failure('rev 必须是正整数');
        const status = stringArg(args, 'status');
        const body: Record<string, unknown> = { rev, actor: caller.workerId };
        if (args.title !== undefined) body.title = stringArg(args, 'title');
        if (args.detail !== undefined) body.detail = stringArg(args, 'detail');
        if (args.assignee !== undefined) body.assignee = stringArg(args, 'assignee');
        if (args.clearAssignee === true) body.assignee = null;
        if (args.deps !== undefined) body.deps = stringListArg(args, 'deps') ?? [];
        if (status === 'open' || status === 'done') body.status = status;
        if (typeof args.archived === 'boolean') body.archived = args.archived;
        if (Object.keys(body).length <= 2) return failure('至少要给一个要更新的字段');
        try {
          const card = await caller.client.request<Card>(boardCardPath(caller, boardId, cardId), {
            method: 'PATCH',
            body,
          });
          // P1-2 输出卫生：长 detail 会长期留在所有人的上下文里，提示改用文件/wiki 链接。
          const detailArg = stringArg(args, 'detail');
          const hint =
            detailArg !== undefined && detailArg.length > 8_000
              ? `（提示：detail ${detailArg.length} 字符，建议 ≤2000；长文放文件/wiki，卡里给链接。）`
              : '';
          return result(true, `已更新「${card.title}」（rev=${card.rev}）。${hint}`, cardSummary(card));
        } catch (error) {
          return failure(`${toMessage(error)}${conflictHint(error)}`);
        }
      },
    ),

    textTool(
      'board_submit_card',
      'Submit a card for review (submitting is not completing). Evidence is required: commit (optional), files, verification, unverified (explicit, may be empty). Appends/replaces the "## 提交证据" section and moves the card to the review column, but keeps status=open. A different reviewer must accept it via board_review_card.',
      {
        type: 'object',
        properties: {
          boardId: { type: 'string' },
          cardId: { type: 'string' },
          rev: { type: 'number' },
          evidence: {
            type: 'object',
            properties: {
              commit: { type: 'string' },
              files: { type: 'array', items: { type: 'string' } },
              verification: { type: 'array', items: { type: 'string' } },
              unverified: { type: 'array', items: { type: 'string' } },
            },
            required: ['files', 'verification', 'unverified'],
            additionalProperties: false,
          },
        },
        required: ['boardId', 'cardId', 'rev', 'evidence'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'board_submit_card');
        if (denied) return denied;
        const boardId = idArg(args, 'boardId');
        const cardId = idArg(args, 'cardId');
        const rev = typeof args.rev === 'number' ? args.rev : Number(args.rev);
        if (!boardId) return failure('boardId 必填');
        if (!cardId) return failure('cardId 必填');
        if (!Number.isInteger(rev) || rev < 1) return failure('rev 必须是正整数');
        const rawEvidence = args.evidence;
        if (typeof rawEvidence !== 'object' || rawEvidence === null || Array.isArray(rawEvidence)) {
          return failure('evidence 必填：{ commit?, files[], verification[], unverified[] }');
        }
        const evidence = rawEvidence as Record<string, unknown>;
        const files = stringListArg(evidence, 'files') ?? [];
        const verification = stringListArg(evidence, 'verification') ?? [];
        const unverified = stringListArg(evidence, 'unverified');
        if (files.length === 0) return failure('evidence.files 至少给一条改动文件');
        if (verification.length === 0) return failure('evidence.verification 至少给一条验证命令与结果');
        if (unverified === undefined) {
          return failure('evidence.unverified 必须显式给出（没有未验证项就给空数组）');
        }
        const commit = stringArg(evidence, 'commit')?.trim();
        try {
          const card = await caller.client.request<Card>(boardCardPath(caller, boardId, cardId, '/submit'), {
            method: 'POST',
            body: {
              rev,
              evidence: {
                ...(commit ? { commit } : {}),
                files,
                verification,
                unverified,
              },
              actor: caller.workerId,
            },
          });
          return result(
            true,
            `已提交「${card.title}」等待验收（rev=${card.rev}，仍在「待评审」/status=open；提交 ≠ 完成）。`,
            cardSummary(card),
          );
        } catch (error) {
          return failure(`${toMessage(error)}${conflictHint(error)}`);
        }
      },
    ),

    textTool(
      'board_review_card',
      'Review a submitted card. You cannot review the submission you made (actor must differ from the submitter), and only a card whose latest state-affecting activity is a submission is reviewable (reassignment/edits do not invalidate it; moving, status change, archiving or a prior review does). verdict=accepted → status=done and the card moves to 已完成; verdict=rejected → status=open, card moves back to 进行中, and the note becomes the rework reason. A note is required.',
      {
        type: 'object',
        properties: {
          boardId: { type: 'string' },
          cardId: { type: 'string' },
          rev: { type: 'number' },
          verdict: { type: 'string', enum: ['accepted', 'rejected'] },
          note: { type: 'string' },
          evidenceRefs: { type: 'array', items: { type: 'string' } },
        },
        required: ['boardId', 'cardId', 'rev', 'verdict', 'note'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'board_review_card');
        if (denied) return denied;
        const boardId = idArg(args, 'boardId');
        const cardId = idArg(args, 'cardId');
        const rev = typeof args.rev === 'number' ? args.rev : Number(args.rev);
        const verdict = stringArg(args, 'verdict');
        const note = stringArg(args, 'note')?.trim();
        if (!boardId) return failure('boardId 必填');
        if (!cardId) return failure('cardId 必填');
        if (!Number.isInteger(rev) || rev < 1) return failure('rev 必须是正整数');
        if (verdict !== 'accepted' && verdict !== 'rejected') {
          return failure('verdict 必须是 accepted 或 rejected');
        }
        if (!note) return failure('note 必填：写清验收结论/打回原因');
        try {
          const card = await caller.client.request<Card>(boardCardPath(caller, boardId, cardId, '/review'), {
            method: 'POST',
            body: {
              rev,
              verdict,
              note,
              ...(stringListArg(args, 'evidenceRefs') === undefined
                ? {}
                : { evidenceRefs: stringListArg(args, 'evidenceRefs') }),
              actor: caller.workerId,
            },
          });
          const message =
            verdict === 'accepted'
              ? `已验收通过「${card.title}」，卡片已完成（status=done，rev=${card.rev}）。`
              : `已打回「${card.title}」（status=open，rev=${card.rev}），返工原因已写入活动流。`;
          return result(true, message, cardSummary(card));
        } catch (error) {
          return failure(`${toMessage(error)}${conflictHint(error)}`);
        }
      },
    ),

    textTool(
      'board_move_card',
      'Move a card to a column (optionally before/after another card). Requires the current card rev; a stale rev returns 409 with the latest rev instead of overwriting.',
      {
        type: 'object',
        properties: {
          boardId: { type: 'string' },
          cardId: { type: 'string' },
          rev: { type: 'number' },
          columnId: { type: 'string' },
          beforeCardId: { type: 'string' },
          afterCardId: { type: 'string' },
        },
        required: ['boardId', 'cardId', 'rev', 'columnId'],
        additionalProperties: false,
      },
      async (args, exec): Promise<ToolTextResult> => {
        const caller = await loadCaller(runtime, exec);
        if (!('client' in caller)) return caller;
        const denied = allowed(caller, 'board_move_card');
        if (denied) return denied;
        const boardId = idArg(args, 'boardId');
        const cardId = idArg(args, 'cardId');
        const columnId = idArg(args, 'columnId');
        const rev = typeof args.rev === 'number' ? args.rev : Number(args.rev);
        if (!boardId) return failure('boardId 必填');
        if (!cardId) return failure('cardId 必填');
        if (!columnId) return failure('columnId 必填');
        if (!Number.isInteger(rev) || rev < 1) return failure('rev 必须是正整数');
        try {
          const card = await caller.client.request<Card>(boardCardPath(caller, boardId, cardId, '/move'), {
            method: 'POST',
            body: {
              rev,
              columnId,
              ...(idArg(args, 'beforeCardId') === undefined ? {} : { beforeCardId: idArg(args, 'beforeCardId') }),
              ...(idArg(args, 'afterCardId') === undefined ? {} : { afterCardId: idArg(args, 'afterCardId') }),
              actor: caller.workerId,
            },
          });
          return result(true, `已移动「${card.title}」到列 ${card.columnId}（rev=${card.rev}）。`, cardSummary(card));
        } catch (error) {
          return failure(`${toMessage(error)}${conflictHint(error)}`);
        }
      },
    ),
  ];
}
