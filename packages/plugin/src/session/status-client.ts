import type {
  WorkerSession,
  WorkerSessionCreateInput,
  WorkerSessionEndInput,
  WorkerStatusReport,
  WorkerStatusResponse,
} from '@iflow/shared';
import type { ServiceClient } from '../service/client.js';
import type { WorkerSessionSync, WorkerStatusSync, WorkerStatusSyncResult } from './manager.js';

function workerPath(slug: string, workerId: string): string {
  return `/v1/projects/${encodeURIComponent(slug)}/workers/${encodeURIComponent(workerId)}`;
}

/** 工人状态端口 → 服务 `POST .../workers/{id}/status`。 */
export function createWorkerStatusSync(client: ServiceClient, slug: string): WorkerStatusSync {
  return {
    async update(workerId: string, report: WorkerStatusReport): Promise<WorkerStatusSyncResult> {
      const response = await client.request<WorkerStatusResponse>(`${workerPath(slug, workerId)}/status`, {
        method: 'POST',
        body: report,
      });
      return { status: response.worker.status, statusVersion: response.worker.statusVersion };
    },
  };
}

/** 会话索引端口 → 服务 `worker_session` 表。 */
export function createWorkerSessionSync(client: ServiceClient, slug: string): WorkerSessionSync {
  return {
    start: (workerId: string, input: WorkerSessionCreateInput): Promise<unknown> =>
      client.request<WorkerSession>(`${workerPath(slug, workerId)}/sessions`, { method: 'POST', body: input }),
    end: (workerId: string, sessionId: string, input: WorkerSessionEndInput): Promise<WorkerSession> =>
      client.request<WorkerSession>(
        `${workerPath(slug, workerId)}/sessions/${encodeURIComponent(sessionId)}/end`,
        { method: 'POST', body: input },
      ),
  };
}
