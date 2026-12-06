import type {
  Overview,
  OverviewActivity,
  OverviewAlert,
  OverviewAlertCode,
  OverviewLastMessage,
  OverviewProject,
  OverviewWorkerCounts,
  Project,
} from '@iflow/shared';
import type { ProjectService } from './projects.js';
import { startOfLocalDay } from './usage.js';
import type { EventRecord } from '@iflow/shared';
import type { ProjectStore } from '../store/project.js';

const ACTIVITY_TYPES = new Set([
  'message.created',
  'board/created',
  'board/card_created',
  'board/card_updated',
  'board/card_moved',
  'board/card_assigned',
  'board/card_status_changed',
  'board/card_deps_changed',
  'board/card_archived',
  'channel.created',
  'channel.archived',
  'worker/created',
  'worker/status',
  'worker/status_system',
  'wiki/page_created',
  'wiki/page_updated',
]);

const CARD_ACTION_TEXT: Record<string, string> = {
  created: '创建卡片',
  updated: '更新卡片',
  moved: '移动卡片',
  assigned: '指派卡片',
  status_changed: '卡片状态变更',
  deps_changed: '卡片依赖变更',
  archived: '归档卡片',
};

const WORKER_STATUS_TEXT: Record<string, string> = {
  idle: '空闲',
  running: '运行中',
  waiting: '等待',
  attention: '需关注',
  paused: '已暂停',
};

interface WorkerRow {
  id: string;
  name: string;
  status: string;
  attention_reason: string | null;
}

interface CardCountRow {
  status: string;
  n: number;
}

interface MessageCountRow {
  total: number;
  today: number;
}

interface LastMessageRow {
  seq: number;
  sender: string;
  kind: string;
  body: string;
  created_at: string;
  channel_id: string;
  channel_name: string;
  worker_name: string | null;
  human_name: string | null;
}

interface AlertEventRow {
  type: string;
  payload_json: string;
  at: string;
  channel_name: string | null;
}

interface ProjectData {
  project: Project;
  store: ProjectStore;
  workers: OverviewWorkerCounts;
  cards: { open: number; done: number };
  messages: { today: number; total: number };
  lastMessage: OverviewLastMessage | null;
  lastActivityAt: string;
  events: EventRecord[];
  alerts: OverviewAlert[];
  workerNames: Map<string, string>;
  workerStatus: Map<string, string>;
}

export interface OverviewQuery {
  includeArchived: boolean;
  activityLimit: number;
}

export interface OverviewServiceOptions {
  projects: ProjectService;
  /** 测试注入时钟；默认 Date.now。 */
  now?: () => number;
}

/**
 * 首页跨项目聚合（P16 B2a）。每个项目固定 6 条聚合 SQL，活动标题读时补查实体。
 * 归档项目默认不返回；即使 includeArchived=1 也不计入主 stats。
 */
export class OverviewService {
  constructor(private readonly options: OverviewServiceOptions) {}

  get(query: OverviewQuery): Overview {
    const nowMs = this.options.now?.() ?? Date.now();
    const all = this.options.projects.list(true);
    const active = all.filter((project) => project.archivedAt === null);
    const archived = all.filter((project) => project.archivedAt !== null);
    const selected = query.includeArchived ? all : active;
    const truncated = selected.length > 100;
    const cardProjects = selected.slice(0, 100);

    const data = new Map<string, ProjectData>();
    for (const project of [...active, ...cardProjects]) {
      if (!data.has(project.id)) data.set(project.id, this.collectProject(project, query.activityLimit, nowMs));
    }

    const stats = {
      projects: active.length,
      archivedProjects: archived.length,
      workers: 0,
      openCards: 0,
      messagesToday: 0,
    };
    for (const project of active) {
      const entry = data.get(project.id);
      if (!entry) continue;
      stats.workers += entry.workers.total;
      stats.openCards += entry.cards.open;
      stats.messagesToday += entry.messages.today;
    }

    const projectCards: OverviewProject[] = cardProjects.map((project) => {
      const entry = data.get(project.id);
      if (!entry) throw new Error(`overview 聚合缺失项目: ${project.slug}`);
      return {
        id: project.id,
        slug: project.slug,
        name: project.name,
        archivedAt: project.archivedAt,
        timezone: project.timezone,
        workers: entry.workers,
        cards: entry.cards,
        messages: entry.messages,
        lastActivityAt: entry.lastActivityAt,
        lastMessage: entry.lastMessage,
        alerts: [...new Set(entry.alerts.map((alert) => alert.code))],
      };
    });

    const alerts: OverviewAlert[] = [];
    const activity: Array<OverviewActivity & { seq: number }> = [];
    for (const project of cardProjects) {
      if (project.archivedAt !== null) continue; // 归档项目只保留项目卡，不把历史告警/活动带进首页
      const entry = data.get(project.id);
      if (!entry) continue;
      alerts.push(...entry.alerts);
      for (const event of entry.events) {
        if (!isActivityEvent(event)) continue;
        const item = this.enrichActivity(project, entry.store, event);
        if (item) activity.push({ ...item, seq: event.seq });
      }
    }
    activity.sort((a, b) => b.at.localeCompare(a.at) || b.seq - a.seq || a.projectSlug.localeCompare(b.projectSlug));

    return {
      generatedAt: new Date(nowMs).toISOString(),
      stats,
      projects: projectCards,
      activity: activity.slice(0, query.activityLimit).map(({ seq: _seq, ...item }) => item),
      alerts,
      truncated,
    };
  }

  private collectProject(project: Project, activityLimit: number, nowMs: number): ProjectData {
    const store = this.options.projects.projectStore(project);
    const workerRows = store.db
      .prepare(`SELECT id, name, status, attention_reason FROM worker WHERE project_id = ?`)
      .all(project.id) as unknown as WorkerRow[];
    const workers: OverviewWorkerCounts = {
      total: workerRows.length,
      idle: 0,
      running: 0,
      waiting: 0,
      attention: 0,
      paused: 0,
    };
    const workerNames = new Map<string, string>();
    const workerStatus = new Map<string, string>();
    const attentionWorkers: WorkerRow[] = [];
    for (const worker of workerRows) {
      workerNames.set(worker.id, worker.name);
      workerStatus.set(worker.id, worker.status);
      if (worker.status === 'idle' || worker.status === 'running' || worker.status === 'waiting' || worker.status === 'attention' || worker.status === 'paused') {
        workers[worker.status] += 1;
      }
      if (worker.status === 'attention') attentionWorkers.push(worker);
    }

    const cardRows = store.db
      .prepare(
        `SELECT status, COUNT(*) AS n FROM card
         WHERE project_id = ? AND archived_at IS NULL
         GROUP BY status`,
      )
      .all(project.id) as unknown as CardCountRow[];
    const cards = { open: 0, done: 0 };
    for (const row of cardRows) {
      if (row.status === 'open') cards.open = Number(row.n);
      if (row.status === 'done') cards.done = Number(row.n);
    }

    const today = new Date(startOfLocalDay(nowMs, project.timezone)).toISOString();
    const messageCount = store.db
      .prepare(
        `SELECT COALESCE(SUM(c.msg_count), 0) AS total,
           (SELECT COUNT(*) FROM message m JOIN channel c2 ON c2.id = m.channel_id
            WHERE c2.project_id = ? AND m.created_at >= ?) AS today
         FROM channel c WHERE c.project_id = ?`,
      )
      .get(project.id, today, project.id) as unknown as MessageCountRow;
    const messages = { today: Number(messageCount.today), total: Number(messageCount.total) };

    const lastRow = store.db
      .prepare(
        `SELECT m.seq, m.sender, m.kind, m.body, m.created_at,
           c.id AS channel_id, c.name AS channel_name,
           w.name AS worker_name, h.name AS human_name
         FROM message m
         JOIN channel c ON c.id = m.channel_id
         LEFT JOIN worker w ON w.id = m.sender
         LEFT JOIN human h ON h.id = m.sender
         WHERE c.project_id = ?
         ORDER BY m.created_at DESC, m.seq DESC
         LIMIT 1`,
      )
      .get(project.id) as unknown as LastMessageRow | undefined;
    const lastMessage = lastRow
      ? {
          seq: Number(lastRow.seq),
          senderName: senderName(lastRow),
          at: lastRow.created_at,
          preview: previewOf(lastRow.body),
        }
      : null;

    const events = store.recentEvents(Math.min(activityLimit * 10, 1_000));
    const lastActivityAt = events[0]?.at ?? project.createdAt;

    const since = new Date(nowMs - 24 * 60 * 60_000).toISOString();
    const alertRows = store.db
      .prepare(
        `SELECT e.type, e.payload_json, e.at, c.name AS channel_name
         FROM event_log e
         LEFT JOIN channel c ON c.id = json_extract(e.payload_json, '$.channelId')
         WHERE e.project_id = ? AND e.at >= ?
           AND e.type IN ('budget/hard_limit', 'channel.archived')
         ORDER BY e.seq DESC`,
      )
      .all(project.id, since) as unknown as AlertEventRow[];

    const alerts: OverviewAlert[] = [];
    const seen = new Set<string>();
    const addAlert = (code: OverviewAlertCode, key: string, text: string, ref: Record<string, unknown>): void => {
      const id = `${project.slug}/${code}/${key}`;
      if (seen.has(id)) return;
      seen.add(id);
      alerts.push({ id, projectSlug: project.slug, level: 'warning', code, text, ref });
    };

    for (const worker of attentionWorkers) {
      addAlert(
        'worker_attention',
        worker.id,
        `${worker.name} 待人工${worker.attention_reason ? `：${worker.attention_reason}` : ''}`,
        { kind: 'worker', workerId: worker.id },
      );
      if (worker.attention_reason === 'budget_exhausted') {
        addAlert('budget_exhausted', worker.id, `${worker.name} 预算耗尽`, {
          kind: 'worker',
          workerId: worker.id,
        });
      }
    }

    for (const row of alertRows) {
      if (row.type === 'budget/hard_limit') {
        const payload = asRecord(JSON.parse(row.payload_json));
        const workerId = str(payload.workerId);
        if (!workerId) continue;
        if (workerStatus.get(workerId) === 'paused') continue;
        const name = workerNames.get(workerId) ?? workerId;
        addAlert('budget_exhausted', workerId, `${name} 预算耗尽`, { kind: 'worker', workerId });
      } else if (row.type === 'channel.archived') {
        const payload = asRecord(JSON.parse(row.payload_json));
        if (str(payload.reason) !== 'overflow') continue;
        const channelId = str(payload.channelId);
        if (!channelId) continue;
        const name = row.channel_name ?? channelId;
        addAlert('channel_overflow', channelId, `频道 #${name} 超限归档`, {
          kind: 'channel',
          channelId,
        });
      }
    }

    return {
      project,
      store,
      workers,
      cards,
      messages,
      lastMessage,
      lastActivityAt,
      events,
      alerts,
      workerNames,
      workerStatus,
    };
  }

  private enrichActivity(project: Project, store: ProjectStore, event: EventRecord): OverviewActivity | null {
    const payload = asRecord(event.payload);
    if (event.type === 'message.created') {
      const messageId = str(payload.messageId);
      const row = messageId
        ? (store.db
            .prepare(
              `SELECT m.seq, m.sender, m.kind, m.body, m.created_at,
                 c.id AS channel_id, c.name AS channel_name,
                 w.name AS worker_name, h.name AS human_name
               FROM message m
               JOIN channel c ON c.id = m.channel_id
               LEFT JOIN worker w ON w.id = m.sender
               LEFT JOIN human h ON h.id = m.sender
               WHERE m.id = ?`,
            )
            .get(messageId) as unknown as LastMessageRow | undefined)
        : undefined;
      const channelId = row?.channel_id ?? str(payload.channelId) ?? '';
      const channelName = row?.channel_name ?? str(payload.channelName) ?? channelId;
      const seq = row?.seq ?? numberOr(payload.seq, 0);
      return {
        at: event.at,
        projectSlug: project.slug,
        projectName: project.name,
        type: event.type,
        kind: 'message',
        title: `#${channelName} · ${row ? senderName(row) : str(payload.sender) ?? '消息'}`,
        ref: { channelId, channelName, messageSeq: seq },
      };
    }

    if (event.type === 'board/card_created' || event.type.startsWith('board/card_')) {
      const action = event.type.slice('board/card_'.length);
      const cardId = str(payload.cardId);
      const row = cardId
        ? (store.db
            .prepare(
              `SELECT c.title, c.board_id AS boardId, b.name AS boardName
               FROM card c LEFT JOIN board b ON b.id = c.board_id WHERE c.id = ?`,
            )
            .get(cardId) as unknown as { title: string; boardId: string; boardName: string | null } | undefined)
        : undefined;
      const label = CARD_ACTION_TEXT[action] ?? '看板活动';
      return {
        at: event.at,
        projectSlug: project.slug,
        projectName: project.name,
        type: event.type,
        kind: 'card',
        title: row?.title ? `${label}：${row.title}` : `${project.name} · ${label}`,
        ref: { boardId: row?.boardId ?? str(payload.boardId) ?? '', cardId: cardId ?? '' },
      };
    }

    if (event.type === 'board/created') {
      const boardId = str(payload.boardId) ?? '';
      const row = boardId
        ? (store.db.prepare(`SELECT name FROM board WHERE id = ?`).get(boardId) as unknown as { name: string } | undefined)
        : undefined;
      return {
        at: event.at,
        projectSlug: project.slug,
        projectName: project.name,
        type: event.type,
        kind: 'board',
        title: `新建看板${row?.name ? `：${row.name}` : ''}`,
        ref: { boardId },
      };
    }

    if (event.type === 'channel.created' || event.type === 'channel.archived') {
      const channelId = str(payload.channelId) ?? '';
      const row = channelId
        ? (store.db.prepare(`SELECT name FROM channel WHERE id = ?`).get(channelId) as unknown as { name: string } | undefined)
        : undefined;
      const label = event.type === 'channel.created' ? '新建频道' : '归档频道';
      return {
        at: event.at,
        projectSlug: project.slug,
        projectName: project.name,
        type: event.type,
        kind: 'channel',
        title: `${label}${row?.name ? ` #${row.name}` : ''}`,
        ref: { channelId },
      };
    }

    if (event.type === 'worker/created' || event.type === 'worker/status' || event.type === 'worker/status_system') {
      const workerId = str(payload.workerId) ?? '';
      const row = workerId
        ? (store.db.prepare(`SELECT name FROM worker WHERE id = ?`).get(workerId) as unknown as { name: string } | undefined)
        : undefined;
      const name = row?.name ?? str(payload.name) ?? workerId;
      const title = event.type === 'worker/created'
        ? `新建工人${name ? `：${name}` : ''}`
        : `${name}：${statusText(str(payload.from))} → ${statusText(str(payload.to))}`;
      return {
        at: event.at,
        projectSlug: project.slug,
        projectName: project.name,
        type: event.type,
        kind: 'worker',
        title,
        ref: { workerId },
      };
    }

    if (event.type === 'wiki/page_created' || event.type === 'wiki/page_updated') {
      const pageId = str(payload.pageId) ?? '';
      const row = pageId
        ? (store.db.prepare(`SELECT title, slug FROM wiki_page WHERE id = ?`).get(pageId) as unknown as { title: string; slug: string } | undefined)
        : undefined;
      const label = event.type === 'wiki/page_created' ? '新建页面' : '更新页面';
      return {
        at: event.at,
        projectSlug: project.slug,
        projectName: project.name,
        type: event.type,
        kind: 'wiki',
        title: `${label}${row?.title ? `：${row.title}` : ''}`,
        ref: { pageId, slug: row?.slug ?? str(payload.slug) ?? '' },
      };
    }

    return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** 活动白名单 + worker/status 只保留 attention，避免 idle↔running 刷屏。 */
function isActivityEvent(event: EventRecord): boolean {
  if (!ACTIVITY_TYPES.has(event.type)) return false;
  if (event.type === 'worker/status' || event.type === 'worker/status_system') {
    const payload = asRecord(event.payload);
    return str(payload.to) === 'attention' || str(payload.attentionReason) !== undefined;
  }
  return true;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function senderName(row: LastMessageRow): string {
  if (row.kind === 'human') return row.human_name ?? row.sender ?? '人工';
  if (row.kind === 'worker') return row.worker_name ?? row.sender ?? '工人';
  if (row.kind === 'system') return '系统';
  return row.human_name ?? row.worker_name ?? row.sender ?? '用户';
}

function statusText(status: string | undefined): string {
  if (!status) return '状态变更';
  return WORKER_STATUS_TEXT[status] ?? status;
}

/** 纯文本预览：去 Markdown/换行/HTML，最多 80 个字符。 */
export function previewOf(body: string): string {
  const text = String(body ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]*>/g, ' ')
    .replace(/^[\s>*+-]+/gm, ' ')
    .replace(/[#*_~]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(text).slice(0, 80).join('');
}
