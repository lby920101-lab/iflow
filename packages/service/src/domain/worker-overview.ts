import fs from 'node:fs';
import path from 'node:path';
import {
  workerPermissions,
  workerToolPolicy,
  type Project,
  type WorkerOverview,
  type WorkerOverviewBudget,
  type WorkerOverviewCard,
  type WorkerOverviewChannel,
  type WorkerOverviewSession,
  type WorkerOverviewUsage,
  type WorkerSkillDerivation,
  type WorkerToolSource,
} from '@iflow/shared';
import type { Logger } from '../logger.js';
import type { BudgetService } from './budget.js';
import type { ProjectService } from './projects.js';
import { startOfBudgetPeriod, startOfLocalDay, type UsageService } from './usage.js';
import type { WorkerService } from './workers.js';
import { createBoardRepository } from '../store/board.js';
import { createBudgetRepository } from '../store/budget.js';
import { createChannelRepository } from '../store/channels.js';
import { createTemplateRepository } from '../store/collaboration.js';

export interface WorkerOverviewServiceOptions {
  projects: ProjectService;
  workers: WorkerService;
  usage: UsageService;
  budget: BudgetService;
  logger: Logger;
  /** 测试注入时钟；默认 Date.now。 */
  now?: () => number;
}

const MAX_SESSIONS = 10;

/**
 * 工人详情聚合（P16 A2a）：只读、单次返回详情页需要的全部数据。
 *
 * 不写库；权限位与工具 allow/deny 直接复用 `@iflow/shared` 的
 * `workerPermissions` / `workerToolPolicy`，避免执行层与展示层两套口径。
 */
export class WorkerOverviewService {
  private readonly now: () => number;

  constructor(private readonly options: WorkerOverviewServiceOptions) {
    this.now = options.now ?? (() => Date.now());
  }

  overview(slug: string, workerId: string): WorkerOverview {
    const project = this.options.projects.get(slug);
    const worker = this.options.workers.get(slug, workerId);
    const store = this.options.projects.projectStore(project);

    const toolPolicy = workerToolPolicy(worker);
    const templates = createTemplateRepository(store.db, project.id).list();
    const hasToolConfig = Object.keys(worker.tools).length > 0;
    const fromTemplate =
      hasToolConfig && templates.some((template) => stableJson(template.tools) === stableJson(worker.tools));
    const source: WorkerToolSource = fromTemplate ? 'template' : hasToolConfig ? 'worker' : 'none';

    const declared = parseDeclaredSkills(worker.persona);
    const available = listAvailableSkills(project.rootPath);
    const derivation: WorkerSkillDerivation = declared.length
      ? available.length
        ? 'persona+skills-dir'
        : 'persona'
      : available.length
        ? 'skills-dir'
        : 'none';

    const budgetRow = createBudgetRepository(store.db, project.id).find(workerId);
    const budget: WorkerOverviewBudget | null = budgetRow
      ? (() => {
          const view = this.options.budget.view(slug, workerId);
          return {
            totalCents: view.totalCents,
            perTaskCents: view.perTaskCents,
            period: view.period,
            spentCents: view.spentCents,
            remainingCents: view.remainingCents,
          };
        })()
      : null;

    return {
      worker,
      permissions: workerPermissions(worker),
      tools: { allow: toolPolicy.allow, deny: toolPolicy.deny, source },
      skills: { selected: worker.skills, declared, available, derivation },
      budget,
      usage: this.usage(project, workerId),
      costTurns: this.costTurns(project, workerId),
      sessions: this.sessions(slug, workerId),
      cards: this.cards(project, workerId),
      channels: this.channels(project, workerId),
      roleplay: worker.roleplay,
    };
  }

  private usage(project: Project, workerId: string): WorkerOverviewUsage {
    const nowMs = this.now();
    const todayStart = new Date(startOfLocalDay(nowMs, project.timezone)).toISOString();
    const weekStartMs = startOfBudgetPeriod('week', nowMs, project.timezone);
    const weekStart = new Date(weekStartMs ?? startOfLocalDay(nowMs, project.timezone)).toISOString();
    return {
      totalCents: this.options.usage.totalForWorker(project.slug, workerId).costCents,
      todayCents: this.options.usage.costSince(project.slug, workerId, todayStart).costCents,
      weekCents: this.options.usage.costSince(project.slug, workerId, weekStart).costCents,
    };
  }

  private costTurns(project: Project, workerId: string): WorkerOverview['costTurns'] {
    const since = new Date(this.now() - 24 * 60 * 60_000).toISOString();
    return this.options.usage.turns(project.slug, { workerId, since, limit: 10 });
  }

  private sessions(slug: string, workerId: string): WorkerOverviewSession[] {
    return this.options.workers
      .listSessions(slug, workerId)
      .slice(0, MAX_SESSIONS)
      .map((session) => ({
        sessionId: session.sessionId,
        startedAt: session.startedAt,
        endedAt: session.endedAt,
        exitReason: session.exitReason,
      }));
  }

  private cards(project: Project, workerId: string): WorkerOverviewCard[] {
    const store = this.options.projects.projectStore(project);
    const repo = createBoardRepository(store.db, project.id);
    const cards: WorkerOverviewCard[] = [];
    for (const board of repo.listBoards(true)) {
      const columns = new Map(repo.listColumns(board.id).map((column) => [column.id, column.name]));
      for (const card of repo.listCards(board.id, false)) {
        if (card.assignee !== workerId) continue;
        cards.push({
          boardId: board.id,
          boardName: board.name,
          columnId: card.columnId,
          columnName: columns.get(card.columnId) ?? card.columnId,
          cardId: card.id,
          title: card.title,
          status: card.status,
        });
      }
    }
    return cards;
  }

  private channels(project: Project, workerId: string): WorkerOverviewChannel[] {
    const store = this.options.projects.projectStore(project);
    const repo = createChannelRepository(store.db, project.id);
    const channels: WorkerOverviewChannel[] = [];
    for (const channel of repo.listChannels(true)) {
      const member = repo.listMembers(channel.id).find((item) => item.workerId === workerId);
      if (!member) continue;
      channels.push({
        channelId: channel.id,
        name: channel.name,
        listenLevel: member.listenLevel,
        archivedAt: channel.archivedAt,
      });
    }
    return channels;
  }
}

/**
 * 从 persona 中解析 `skill` 后的 kebab-case 技能名（如 iflow-collab、iflow-board）。
 * 只取同一分句（换行 / 中文句号 / 分号截止）；去重保序。
 */
export function parseDeclaredSkills(persona: string | null): string[] {
  if (!persona) return [];
  const found: string[] = [];
  const seen = new Set<string>();
  const keyword = /\bskills?\b/gi;
  for (const match of persona.matchAll(keyword)) {
    const after = (match.index ?? 0) + match[0].length;
    const rest = persona.slice(after);
    const stop = rest.search(/[\n。；;]/);
    const segment = stop === -1 ? rest.slice(0, 200) : rest.slice(0, stop);
    for (const name of segment.match(/[a-z0-9]+(?:-[a-z0-9]+)+/gi) ?? []) {
      const normalized = name.toLowerCase();
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      found.push(normalized);
    }
  }
  return found;
}

/** 扫描 `<project.rootPath>/skills/<name>/SKILL.md` 的目录名；目录不存在返回 []。 */
export function listAvailableSkills(projectRootPath: string): string[] {
  const skillsDir = path.join(projectRootPath, 'skills');
  try {
    return fs
      .readdirSync(skillsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(skillsDir, entry.name, 'SKILL.md')))
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    throw error;
  }
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map((item) => stableJson(item)).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return (
      '{' +
      Object.keys(record)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + stableJson(record[key]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value) ?? 'null';
}
