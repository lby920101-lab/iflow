#!/usr/bin/env node
import { McpConfigError, runMcpStdio } from './server.js';

/**
 * MCP stdio 独立入口（P6 T6.4）。
 *
 * 用法：
 *   IFLOW_API_URL=http://127.0.0.1:<port> IFLOW_TOKEN=iflow_... node dist/mcp/main.js
 *
 * 约束：不 import host/plugin（无 DSH 宿主也能跑）；stdout 只写 JSON-RPC 帧。
 */
void runMcpStdio({
  input: process.stdin,
  output: process.stdout,
  error: process.stderr,
  env: process.env,
}).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  const payload = {
    ts: new Date().toISOString(),
    level: 'error',
    msg: 'iflow mcp stdio exited',
    error: message,
    ...(error instanceof McpConfigError ? { kind: 'config' } : {}),
  };
  process.stderr.write(`${JSON.stringify(payload)}\n`);
  process.exitCode = 1;
});
