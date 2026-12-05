import {
  assertLogRefAllowed,
  readSessionLogFile,
  resolveDshHome,
  summarizeSessionLog,
  type SessionLogEvent,
  type SessionLogSummary,
} from '../logs/session-log.js';
import type { Logger } from '../logger.js';
import type { ProjectService } from './projects.js';
import { DomainError } from './errors.js';
import { createWorkerRepository } from '../store/worker.js';

export interface SessionLogServiceOptions {
  projects: ProjectService;
  logger: Logger;
  /** 测试/integration 覆盖 DSH_HOME。 */
  dshHome?: string;
}

export interface SessionLogPage {
  sessionId: string;
  logRef: string;
  total: number;
  offset: number;
  limit: number;
  events: SessionLogEvent[];
}

export class SessionLogService {
  constructor(private readonly options: SessionLogServiceOptions) {}

  summary(slug: string, workerId: string, sessionId: string): SessionLogSummary {
    const session = this.session(slug, workerId, sessionId);
    const logRef = session.lastLogRef;
    if (!logRef) throw DomainError.conflict('会话没有日志引用', { sessionId });
    const resolved = this.allowed(logRef);
    try {
      const { file, events } = readSessionLogFile(resolved);
      return summarizeSessionLog(sessionId, logRef, file, events);
    } catch (error) {
      throw DomainError.notFound(`读取会话日志失败: ${messageOf(error)}`, { sessionId, logRef });
    }
  }

  raw(
    slug: string,
    workerId: string,
    sessionId: string,
    options: { offset?: number; limit?: number } = {},
  ): SessionLogPage {
    const session = this.session(slug, workerId, sessionId);
    const logRef = session.lastLogRef;
    if (!logRef) throw DomainError.conflict('会话没有日志引用', { sessionId });
    const resolved = this.allowed(logRef);
    const offset = Math.max(0, options.offset ?? 0);
    const limit = Math.min(Math.max(1, options.limit ?? 200), 1_000);
    try {
      const { events } = readSessionLogFile(resolved);
      return {
        sessionId,
        logRef,
        total: events.length,
        offset,
        limit,
        events: events.slice(offset, offset + limit),
      };
    } catch (error) {
      throw DomainError.notFound(`读取会话日志失败: ${messageOf(error)}`, { sessionId, logRef });
    }
  }

  exportNdjson(slug: string, workerId: string, sessionId: string): { filename: string; content: string } {
    const session = this.session(slug, workerId, sessionId);
    const logRef = session.lastLogRef;
    if (!logRef) throw DomainError.conflict('会话没有日志引用', { sessionId });
    const resolved = this.allowed(logRef);
    try {
      const { events } = readSessionLogFile(resolved);
      return {
        filename: `iflow-session-${sessionId}.ndjson`,
        content: events.map((event) => JSON.stringify(event)).join('\n') + (events.length > 0 ? '\n' : ''),
      };
    } catch (error) {
      throw DomainError.notFound(`读取会话日志失败: ${messageOf(error)}`, { sessionId, logRef });
    }
  }

  private session(slug: string, workerId: string, sessionId: string) {
    const project = this.options.projects.get(slug);
    const store = this.options.projects.projectStore(project);
    const repo = createWorkerRepository(store.db, project.id);
    if (!repo.find(workerId)) throw DomainError.notFound(`工人不存在: ${workerId}`, { workerId });
    const session = repo.findSession(sessionId);
    if (!session || session.workerId !== workerId) {
      throw DomainError.notFound(`工人会话不存在: ${sessionId}`, { workerId, sessionId });
    }
    return session;
  }

  private allowed(logRef: string): string {
    const dshHome = resolveDshHome(this.options.dshHome);
    try {
      return assertLogRefAllowed(logRef, dshHome);
    } catch (error) {
      throw DomainError.badRequest(messageOf(error), { logRef });
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
