import type { ServerResponse } from 'node:http';
import { apiError, IFLOW_VERSION, type ErrorCode } from '@iflow/shared';

const BASE_HEADERS = {
  'cache-control': 'no-store',
  'x-iflow-version': IFLOW_VERSION,
  'x-content-type-options': 'nosniff',
} as const;

export function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    ...BASE_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    ...headers,
  });
  res.end(text);
}

export function sendError(
  res: ServerResponse,
  status: number,
  code: ErrorCode,
  message: string,
  details?: unknown,
  headers: Record<string, string> = {},
): void {
  sendJson(res, status, apiError(code, message, details), headers);
}

/** 读取 JSON 请求体；超过上限或非法 JSON 抛 400。 */
export class BodyError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'BodyError';
  }
}

export async function readJsonBody(req: NodeJS.ReadableStream, limitBytes = 1_000_000): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer);
    total += buffer.length;
    if (total > limitBytes) throw new BodyError(413, `请求体超过上限 ${limitBytes} 字节`);
    chunks.push(buffer);
  }
  if (total === 0) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new BodyError(400, '请求体不是合法 JSON');
  }
}
