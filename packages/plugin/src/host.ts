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
  /** 触发本次工具调用的 agent（worker_wait 用它反查 workerId）。 */
  agent?: { id?: string };
}

export interface ContentBlock {
  type: 'text';
  text: string;
}

/**
 * 投递给 agent 的用户消息（结构性最小面）。
 *
 * 真实消息由 `createUserMessage` 生成：必须带 `id`（inbox 用它去重），
 * `content` 是块数组，`source` 由插件自定（如 `{ kind: 'iflow' }`）。
 * 这里不 import `@deepseek-ai/*`，P2.2 用字面量构造（ADR-1 V3/§4.4）。
 */
export interface HostUserMessage {
  id: string;
  role?: 'user';
  content: ContentBlock[] | string;
  source?: { kind: string } & Record<string, unknown>;
  [key: string]: unknown;
}

/** interrupt 的 cause 闭集（ADR-1 §2 V3.4：`cancel({kind:'user'},{keepInbox:true})`）。 */
export interface HostCancelCause {
  kind: 'user' | 'parent' | 'disposed' | 'hook';
  [key: string]: unknown;
}

/** agent 作用域上下文：P2.2 主要用 `on('session/event')` 订阅 usage/状态。 */
export interface HostAgentContext {
  on(event: string, listener: (...args: unknown[]) => void): () => void;
  get?(name: string): unknown;
}

/** 会话事件信封（`{type, seq, time, data}`，ADR-1 V4）。 */
export interface HostSessionEvent {
  type: string;
  seq: number;
  time?: number;
  data?: Record<string, unknown>;
}

/** `agentCtx.get('agentPresets')` 的最小面；create 无 preset 参数，必须在 setup 里挂（ADR-1 §7.3）。 */
export interface HostAgentPresetsService {
  mount(agentCtx: HostAgentContext, presetId: string): Promise<{ id: string }> | { id: string };
  select?(agent: HostAgent, presetId: string): Promise<unknown> | unknown;
}

/** 宿主 agent 实例（`ctx.agents.create/resume` 返回的 `handle.agent`）。 */
export interface HostAgent {
  /** agent id 恒等于 session id（ADR-1 §2 V3.1）。 */
  readonly id: string;
  /** DSH 内部状态，已知值含 `idle` / `running`；P2.2 只用它判断是否在跑。 */
  readonly status: string;
  readonly ctx?: HostAgentContext;
  readonly session?: { readonly id?: string };
  followup(message: HostUserMessage): void;
  steer(message: HostUserMessage): void;
  inject(message: HostUserMessage): void;
  cancel(cause: HostCancelCause, options?: { keepInbox?: boolean }): void;
  whenIdle(): Promise<void>;
  dispose(): Promise<void>;
}

/** `create` / `resume` 返回的句柄：`dispose()` 停 loop、注销并结束 scope。 */
export interface HostAgentHandle {
  agent: HostAgent;
  dispose(): Promise<void>;
}

/** `ctx.agents.create` 的选项（只列 iflow 会用到的字段）。 */
export interface HostAgentCreateOptions {
  /** 同时是 agent id；省略时由宿主生成 `session-<n>`。 */
  sessionId?: string;
  /** 落 SessionHeader；`cwd` 必须是绝对路径。 */
  meta?: { cwd?: string; agentPreset?: string } & Record<string, unknown>;
  agentOptions?: { provider?: string; model?: string; reasoningEffort?: string; maxTokens?: number };
  setup?: (agentCtx: HostAgentContext, agent: HostAgent) => void | Promise<void>;
  signal?: AbortSignal;
}

/** `ctx.agents.resume` 的选项：冷恢复用 `resumeSessionId`，不接受 meta/seed。 */
export interface HostAgentResumeOptions {
  resumeSessionId: string;
  agentOptions?: { provider?: string; model?: string; reasoningEffort?: string; maxTokens?: number };
  setup?: (agentCtx: HostAgentContext, agent: HostAgent) => void | Promise<void>;
  signal?: AbortSignal;
}

/**
 * iflow 依赖的 `ctx.agents` 面（ADR-1 §5 只依赖稳定子集）。
 *
 * 注意：agent factory 由 agent-loop 在宿主启动较晚时才注册；
 * 在插件 `apply` 同步段直接 `create` 会报 `no agent factory registered`。
 * T2.11 的执行闭环必须由服务/tick/命令触发，或像真机 spike 那样 `inject: ['agents','webServer']`
 * 把执行推迟到端口绑定后（ADR-1 §8）。
 */
export interface HostAgentsService {
  create(options?: HostAgentCreateOptions): Promise<HostAgentHandle>;
  resume(options: HostAgentResumeOptions): Promise<HostAgentHandle>;
  get?(id: string): HostAgent | undefined;
}


/** `ctx.tools.register` 接受的结构（dsh-tools `register()` 的校验面）。 */
export interface HostToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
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

/** 宿主 HTTP 请求的最小面（`webServer.register` 的 handler 第一参）。 */
export interface HostHttpRequest {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
}

/** 宿主 HTTP 响应的最小面：T8.4 只用到 302/503 + 两个头。 */
export interface HostHttpResponse {
  writeHead(status: number, headers?: Record<string, string>): unknown;
  end(body?: string): unknown;
  setHeader?(name: string, value: string): unknown;
}

/** `ctx.webServer.register` 接受的结构（dsh-host-webserver 的 exact/prefix 路由）。 */
export interface HostWebServerRoute {
  kind: 'exact' | 'prefix';
  path: string;
  handler(req: HostHttpRequest, res: HostHttpResponse): void | Promise<void>;
}

export interface HostWebServerService {
  /** 返回 disposer；重复 path 会抛错（调用方包在 ctx.effect 里自动注销）。 */
  register(route: HostWebServerRoute): () => void;
}

/** iflow 依赖的 cordis 上下文面。 */
export interface HostContext {
  logger: HostLoggerService;
  commands: { register(definition: HostCommandDefinition): unknown };
  tools: { register(definition: HostToolDefinition): unknown };
  agents: HostAgentsService;
  effect(callback: () => void | (() => void), label?: string): unknown;
  /** 可选服务：缺失时由调用方降级（T8.4）。 */
  webServer?: HostWebServerService;
  /**
   * cordis 的动态注入：`ctx.inject(['webServer'], child => ...)`。
   * 依赖缺席时子 fiber 保持 pending，不会让本插件整只 pending。
   */
  inject?(deps: string[], callback: (ctx: HostContext) => void): unknown;
}
