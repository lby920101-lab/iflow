/**
 * 宿主侧最小接口（结构性类型）。
 *
 * 只描述 iflow 真正用到的 cordis 契约，不 import `@deepseek-ai/cordis`：
 * 1) 插件包不把 rc 期依赖带进运行时；2) 内核 API 变化时只需改这一个文件（风险 R1）。
 * 依据：cordis 4.0.5 `src/context.ts`、`src/events.ts`、`src/logger.ts` 与
 * `dsh-tools`/`dsh-commands` 的 `register()` 实现（见 doc/p0/dsh-plugin-api.md）。
 */

/** cordis 日志器：`ctx.logger(name)`，方法为 printf 风格。 */
export interface HostLogger {
  debug(format: unknown, ...params: unknown[]): void;
  info(format: unknown, ...params: unknown[]): void;
  warn(format: unknown, ...params: unknown[]): void;
  error(format: unknown, ...params: unknown[]): void;
}

export interface HostLoggerService extends HostLogger {
  (name?: string): HostLogger;
}

/** 工具调用的执行上下文（P0 未使用，保留形状以便 ABI 对齐）。 */
export interface ToolExecution {
  signal?: AbortSignal;
}

export interface ContentBlock {
  type: 'text';
  text: string;
}

/** `ctx.tools.register` 接受的结构（dsh-tools `register()` 的校验面）。 */
export interface HostToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
  output: {
    schema: Record<string, unknown>;
    render(args: Record<string, unknown>, value: unknown): ContentBlock[];
  };
  execute(args: Record<string, unknown>, exec: ToolExecution): Promise<unknown>;
}

/** `ctx.commands.register` 接受的结构（dsh-commands `register()` 的最小面）。 */
export interface HostCommandDefinition {
  name: string;
  description: string;
  input?: { hint?: string };
  handler(invocation: { agent?: unknown; rawInput: string }): HostCommandResult | Promise<HostCommandResult>;
}

export interface HostCommandResult {
  kind: 'success' | 'error';
  text?: string;
}

/** iflow 依赖的 cordis 上下文面。 */
export interface HostContext {
  logger: HostLoggerService;
  commands: { register(definition: HostCommandDefinition): unknown };
  tools: { register(definition: HostToolDefinition): unknown };
  effect(callback: () => void | (() => void), label?: string): unknown;
}
