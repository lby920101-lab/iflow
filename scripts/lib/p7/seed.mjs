/**
 * 通过公开 REST 造数据（备份演练 / 压测 / 长稳共用）。
 * 不用内部存储层写入：这样造出的数据与真实用户操作同路径。
 */
import { apiOk } from './service.mjs';

export async function createProject(handle, { slug = 'demo', name = 'Demo', maxConcurrentWorkers = 4 } = {}) {
  const result = await apiOk(handle, 'POST', '/v1/projects', { slug, name, maxConcurrentWorkers });
  return result.json;
}

export async function createWorker(handle, { slug = 'demo', name, presetId = 'standard', model = 'deepseek-flash' } = {}) {
  const result = await apiOk(handle, 'POST', `/v1/projects/${slug}/workers`, { name, presetId, model });
  return result.json;
}

export async function createChannel(handle, { slug = 'demo', name = 'general', createdBy, msgLimit = 100_000, memberIds } = {}) {
  const body = { name, msgLimit };
  if (createdBy !== undefined) body.createdBy = createdBy;
  if (memberIds !== undefined) body.memberIds = memberIds;
  const result = await apiOk(handle, 'POST', `/v1/projects/${slug}/channels`, body);
  return result.json;
}

export async function sendMessage(handle, { slug = 'demo', channelId, body, sender } = {}) {
  const payload = { body };
  if (sender !== undefined) payload.sender = sender;
  return apiOk(handle, 'POST', `/v1/projects/${slug}/channels/${channelId}/messages`, payload);
}

/** 顺序发 n 条消息（可并发）；返回耗时与条数。 */
export async function sendMessages(handle, { slug = 'demo', channelId, count, batch = 20, sender, prefix = '压测消息' } = {}) {
  const startedAt = Date.now();
  for (let index = 0; index < count; index += batch) {
    const size = Math.min(batch, count - index);
    await Promise.all(
      Array.from({ length: size }, (_value, offset) =>
        sendMessage(handle, { slug, channelId, body: `${prefix} ${index + offset}`, sender }),
      ),
    );
  }
  return { count, ms: Date.now() - startedAt };
}

/** 翻页拉全量消息（`beforeSeq` 游标）。 */
export async function listAllMessages(handle, { slug = 'demo', channelId, pageSize = 200 } = {}) {
  const items = [];
  let beforeSeq;
  for (let page = 0; page < 10_000; page += 1) {
    const query = `?limit=${pageSize}${beforeSeq === undefined ? '' : `&beforeSeq=${beforeSeq}`}`;
    const result = await apiOk(handle, 'GET', `/v1/projects/${slug}/channels/${channelId}/messages${query}`);
    items.push(...result.json.items);
    if (result.json.nextCursor === null || result.json.nextCursor === undefined) break;
    beforeSeq = result.json.nextCursor;
  }
  return items;
}

export async function searchMessages(handle, { slug = 'demo', channelId, q, limit = 20 } = {}) {
  const result = await apiOk(
    handle,
    'GET',
    `/v1/projects/${slug}/channels/${channelId}/messages?q=${encodeURIComponent(q)}&limit=${limit}`,
  );
  return result.json;
}

export async function createWikiPage(handle, { slug = 'demo', title, bodyMd, author, tags } = {}) {
  const body = { title };
  if (bodyMd !== undefined) body.bodyMd = bodyMd;
  if (author !== undefined) body.author = author;
  if (tags !== undefined) body.tags = tags;
  return (await apiOk(handle, 'POST', `/v1/projects/${slug}/wiki/pages`, body)).json;
}

export async function createAccount(handle, { slug = 'demo', name, password, note } = {}) {
  const body = { name };
  if (password !== undefined) body.password = password;
  if (note !== undefined) body.note = note;
  return (await apiOk(handle, 'POST', `/v1/projects/${slug}/accounts`, body)).json;
}

export async function listAccounts(handle, { slug = 'demo' } = {}) {
  return (await apiOk(handle, 'GET', `/v1/projects/${slug}/accounts`)).json;
}

export async function setBudget(handle, { slug = 'demo', workerId, totalCents, perTaskCents } = {}) {
  const body = {};
  if (totalCents !== undefined) body.totalCents = totalCents;
  if (perTaskCents !== undefined) body.perTaskCents = perTaskCents;
  return (await apiOk(handle, 'PATCH', `/v1/projects/${slug}/workers/${workerId}/budget`, body)).json;
}

export async function readBudget(handle, { slug = 'demo', workerId } = {}) {
  return (await apiOk(handle, 'GET', `/v1/projects/${slug}/workers/${workerId}/budget`)).json;
}

/** 上报一批 usage（模拟工人 turn 的账本写入）。 */
export async function ingestUsage(handle, { slug = 'demo', workerId, sessionId = 'session-drill', samples } = {}) {
  const records = samples.map((sample, index) => ({
    sessionId,
    seq: sample.seq ?? index + 1,
    model: sample.model ?? 'deepseek-flash',
    at: sample.at ?? Date.now(),
    usage: {
      inputTokens: sample.inputTokens ?? 1000,
      outputTokens: sample.outputTokens ?? 200,
      cacheReadTokens: sample.cacheReadTokens ?? 0,
      cacheWriteTokens: sample.cacheWriteTokens ?? 0,
    },
  }));
  return (await apiOk(handle, 'POST', `/v1/projects/${slug}/workers/${workerId}/usage`, { records })).json;
}

/** 建对外 API token（返回明文，只此一次；用于“恢复后 token 仍可用”的验证）。 */
export async function createApiToken(handle, { slug = 'demo', name = 'drill', scopes = ['read'] } = {}) {
  return (await apiOk(handle, 'POST', `/v1/projects/${slug}/admin/tokens`, { name, scopes })).json;
}

/** 用对外 token 调 ext API（不走本地 token）。 */
export async function extRequest(handle, token, pathname, init = {}) {
  const response = await fetch(`http://127.0.0.1:${handle.port}${pathname}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: response.status, text, json };
}

/** 等待条件成立（轮询）。 */
export async function waitFor(check, { timeoutMs = 15_000, intervalMs = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`等待超时: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

/** 统计一组结果（用于压测报告）。 */
export function countStatuses(results) {
  const counts = {};
  for (const result of results) counts[result.status] = (counts[result.status] ?? 0) + 1;
  return counts;
}
