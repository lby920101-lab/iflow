/**
 * `/iflow init [slug] [rootPath]`（T8.3）：一条命令把「能开工」的最小集建出来。
 *
 * 幂等约束（验收 2）：重复执行不重复建——项目按 slug 复用（409 容忍，必要时走
 * `/v1/projects/import` 认领已有 `.iflow/` 数据），工人按名字 `dev` 复用，
 * 频道按名字 `general` 复用，成员存在就不再加。
 *
 * 这里只做编排：建项目/工人/频道的校验、落库与事件都由服务负责（不改领域语义）。
 */
import type { Channel, ChannelMember, Project, Worker } from '@iflow/shared';
import { ServiceClientError, type ServiceClient } from './service/client.js';

/** 默认工人名（聊天里说「让 dev 做」就能命中）。 */
export const DEFAULT_WORKER_NAME = 'dev';
/** 默认频道名。 */
export const DEFAULT_CHANNEL_NAME = 'general';

export interface InitOptions {
  slug: string;
  name: string;
  /** 仓库路径；缺省由服务落在 IFLOW_HOME/projects/<slug>。 */
  rootPath?: string;
}

export interface InitResult {
  project: Project;
  /** 项目是复用（已登记/已导入）还是本次新建。 */
  projectReused: boolean;
  /** 复用走的是 import（目录里已有 .iflow 数据）。 */
  projectImported: boolean;
  worker: Worker;
  workerReused: boolean;
  channel: Channel;
  channelReused: boolean;
  /** 本次是否把 dev 加入了频道。 */
  memberAdded: boolean;
  text: string;
}

function projectPath(slug: string, suffix = ''): string {
  return `/v1/projects/${encodeURIComponent(slug)}${suffix}`;
}

function isConflict(error: unknown): boolean {
  return error instanceof ServiceClientError && error.status === 409;
}

function isNotFound(error: unknown): boolean {
  return error instanceof ServiceClientError && error.status === 404;
}

async function findProject(client: ServiceClient, slug: string): Promise<Project | undefined> {
  try {
    return await client.request<Project>(projectPath(slug));
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

async function ensureProject(
  client: ServiceClient,
  options: InitOptions,
): Promise<{ project: Project; reused: boolean; imported: boolean }> {
  const body = {
    slug: options.slug,
    name: options.name,
    ...(options.rootPath === undefined ? {} : { rootPath: options.rootPath }),
  };
  try {
    return { project: await client.request<Project>('/v1/projects', { method: 'POST', body }), reused: false, imported: false };
  } catch (error) {
    if (!isConflict(error)) throw error;
    // 409 有两种：slug 已登记（复用）；目录里已有 iflow 数据（走 import 认领）。
    const existing = await findProject(client, options.slug);
    if (existing) return { project: existing, reused: true, imported: false };
    if (options.rootPath === undefined) throw error;
    try {
      const imported = await client.request<Project>('/v1/projects/import', {
        method: 'POST',
        body: { rootPath: options.rootPath },
      });
      return { project: imported, reused: true, imported: true };
    } catch (importError) {
      // 并发 init 可能刚被别人登记：再查一次，能查到就复用。
      const raced = await findProject(client, options.slug);
      if (raced) return { project: raced, reused: true, imported: false };
      throw importError;
    }
  }
}

async function ensureWorker(
  client: ServiceClient,
  project: Project,
): Promise<{ worker: Worker; reused: boolean }> {
  const list = await client.request<{ items: Worker[] }>(projectPath(project.slug, '/workers'));
  const existing = list.items.find((worker) => worker.name === DEFAULT_WORKER_NAME);
  if (existing) return { worker: existing, reused: true };
  const worker = await client.request<Worker>(projectPath(project.slug, '/workers'), {
    method: 'POST',
    // 工人直接在仓库里干活：workspacePath 指向项目根目录（默认是 .iflow/workspaces/<id>）。
    body: { name: DEFAULT_WORKER_NAME, workspacePath: project.rootPath },
  });
  return { worker, reused: false };
}

async function ensureChannel(
  client: ServiceClient,
  project: Project,
  worker: Worker,
): Promise<{ channel: Channel; reused: boolean; memberAdded: boolean }> {
  const list = await client.request<{ items: Channel[] }>(
    projectPath(project.slug, '/channels?includeArchived=1'),
  );
  let channel = list.items.find((item) => item.name === DEFAULT_CHANNEL_NAME);
  const reused = channel !== undefined;
  channel ??= await client.request<Channel>(projectPath(project.slug, '/channels'), {
    method: 'POST',
    body: { name: DEFAULT_CHANNEL_NAME, topic: '项目默认协作频道' },
  });
  if (channel.status !== 'active') return { channel, reused, memberAdded: false };
  const members = await client.request<{ items: ChannelMember[] }>(
    projectPath(project.slug, `/channels/${encodeURIComponent(channel.id)}/members`),
  );
  if (members.items.some((member) => member.workerId === worker.id)) {
    return { channel, reused, memberAdded: false };
  }
  await client.request(projectPath(project.slug, `/channels/${encodeURIComponent(channel.id)}/members`), {
    method: 'POST',
    body: { workerId: worker.id, listenLevel: 'full' },
  });
  return { channel, reused, memberAdded: true };
}

function summary(options: InitOptions, result: Omit<InitResult, 'text'>): string {
  const lines = ['iflow init 完成'];
  if (result.project.slug !== options.slug) {
    lines.push(`注意：目录里已有项目，按清单登记为 ${result.project.slug}（请求的是 ${options.slug}）。`);
  }
  lines.push(
    `项目：${result.project.slug}（${result.projectReused ? (result.projectImported ? '复用：导入已有数据' : '复用：已登记') : '新建'}）· ${result.project.rootPath}`,
  );
  lines.push(
    `工人：${result.worker.name}（${result.workerReused ? '已存在' : '新建'}）· ${result.worker.id}`,
  );
  lines.push(
    `频道：${result.channel.name}（${result.channelReused ? '已存在' : '新建'}）· ${
      result.channel.status === 'archived'
        ? '频道已归档，未加入成员'
        : result.memberAdded
          ? `${result.worker.name} 已加入`
          : `${result.worker.name} 已是成员`
    }`,
  );
  return lines.join('\n');
}

/** 执行初始化；失败不吞错误（调用方把错误转成可操作提示）。 */
export async function initializeProject(client: ServiceClient, options: InitOptions): Promise<InitResult> {
  const { project, reused: projectReused, imported: projectImported } = await ensureProject(client, options);
  const { worker, reused: workerReused } = await ensureWorker(client, project);
  const { channel, reused: channelReused, memberAdded } = await ensureChannel(client, project, worker);
  const partial: Omit<InitResult, 'text'> = {
    project,
    projectReused,
    projectImported,
    worker,
    workerReused,
    channel,
    channelReused,
    memberAdded,
  };
  return { ...partial, text: summary(options, partial) };
}
