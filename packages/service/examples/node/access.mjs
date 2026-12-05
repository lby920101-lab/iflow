#!/usr/bin/env node
/**
 * P6 验收示例（Node，零依赖）：「仅凭 token 建频道 → 发消息 → 查预算」。
 *
 * 用法：
 *   IFLOW_API_URL=http://127.0.0.1:41234 IFLOW_TOKEN=iflow_xxx_yyy \
 *     node packages/service/examples/node/access.mjs
 *
 * token 需要 read + write scope（没有 write 会在建频道时得到 403）。
 * 脚本不打印 token；失败时只输出状态码与服务端错误体。
 */

const baseUrl = (process.env.IFLOW_API_URL ?? (process.env.IFLOW_PORT ? `http://127.0.0.1:${process.env.IFLOW_PORT}` : '')).replace(/\/+$/u, '');
const token = process.env.IFLOW_TOKEN ?? process.env.IFLOW_API_TOKEN ?? '';

if (!baseUrl || !token) {
  console.error('用法: IFLOW_API_URL=http://127.0.0.1:<port> IFLOW_TOKEN=iflow_<prefix>_<secret> node access.mjs');
  process.exit(2);
}

async function call(method, pathname, body) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/json',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  const parsed = text.length > 0 ? JSON.parse(text) : undefined;
  if (!response.ok) {
    const error = new Error(`${method} ${pathname} -> HTTP ${response.status}: ${JSON.stringify(parsed)}`);
    error.status = response.status;
    throw error;
  }
  return parsed;
}

const whoami = await call('GET', '/v1/ext/whoami');
const channel = await call('POST', '/v1/ext/channels', {
  name: `third-party-${Date.now()}`,
  topic: 'P6 验收：第三方脚本创建',
});
const sent = await call('POST', `/v1/ext/channels/${channel.id}/messages`, {
  body: '来自第三方脚本的问候；构建完成，请验收。',
});
const budgets = await call('GET', '/v1/ext/budgets');

console.log(
  JSON.stringify(
    {
      project: whoami.project,
      scopes: whoami.scopes,
      channel: { id: channel.id, name: channel.name },
      message: { id: sent.message.id, seq: sent.message.seq },
      budgets: budgets.items,
    },
    null,
    2,
  ),
);
