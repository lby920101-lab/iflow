import type {
  WorkerSession,
  WorkerSessionCreateInput,
  WorkerSessionEndInput,
  WorkerStatusReport,
  WorkerStatusResponse,
} from '@iflow/shared';
import type { ServiceClient } from '../service/client.js';
import type { WorkerSessionSync, WorkerStatusSync, WorkerStatusSyncResult } from './manager.js';

function workerPath(project: string, workerId: string): string {
  return `/v1/projects/${encodeURIComponent(project)}/workers/${encodeURIComponent(workerId)}`;
}

/** 工人状态端口 → 服务 `POST .../workers/{id}/status`（项目由调用方按会话带入）。 */
export function createWorkerStatusSync(client: ServiceClient): WorkerStatusSync {
  return {
    async update(project: string, workerId: string, report: WorkerStatusReport): Promise<WorkerStatusSyncResult> {
      const response = await client.request<WorkerStatusResponse>(`${workerPath(project, workerId)}/status`, {
        method: 'POST',
        body: report,
      });
      return { status: response.worker.status, statusVersion: response.worker.statusVersion };
    },
  };
}

/** 会话索引端口 → 服务 `worker_session` 表。 */
export function createWorkerSessionSync(client: ServiceClient): WorkerSessionSync {
  return {
    start: (project: string, workerId: string, input: WorkerSessionCreateInput): Promise<unknown> =>
      client.request<WorkerSession>(`${workerPath(project, workerId)}/sessions`, { method: 'POST', body: input }),
    end: (
      project: string,
      workerId: string,
      sessionId: string,
      input: WorkerSessionEndInput,
    ): Promise<WorkerSession> =>
      client.request<WorkerSession>(
        `${workerPath(project, workerId)}/sessions/${encodeURIComponent(sessionId)}/end`,
        { method: 'POST', body: input },
      ),
  };
}
