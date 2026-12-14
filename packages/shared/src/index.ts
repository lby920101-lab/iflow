/**
 * @iflow/shared —— 插件与服务共用的协议层。
 *
 * 约束：不做 IO、不依赖 Node API，浏览器与 Node 两侧复用。
 * 契约变更必须同步 doc/plan/overall.md（唯一契约源）。
 */

/** 插件与服务的主版本；两边不一致时插件拒绝启动服务（overall.md §3.5）。 */
export const IFLOW_VERSION = '0.1.0';

/** 协议版本（HTTP/NDJSON 载荷形状）；不兼容变更 +1。 */
export const PROTOCOL_VERSION = 1;

/** 数据面 schema 版本；迁移按此顺序执行（overall.md §3.6）。 */
export const SCHEMA_VERSION = 1;

/** 服务就绪握手行前缀；服务在监听成功后向 stdout 打印一行（overall.md §3.4）。 */
export const READY_PREFIX = 'IFLOW_READY';

/** 工作台页面路径（与 /v1/* 同一监听端口，overall.md §3.5）。 */
export const UI_PATH = '/ui';

/** 健康检查端点。 */
export const HEALTH_PATH = '/v1/health';

/** 优雅退出端点。 */
export const SHUTDOWN_PATH = '/v1/shutdown';

/** 服务自重启动端点（P8 T8.5）：先回 202，再优雅关闭并退出，由 supervisor 拉起。 */
export const SERVICE_RESTART_PATH = '/v1/service/restart';

/** 认证头前缀；本地 token 由服务生成并写入 runtime 文件。 */
export const AUTH_HEADER = 'authorization';
export const AUTH_SCHEME = 'Bearer';

/** runtime.json 的文件名（位于 IFLOW_HOME 下）。 */
export const RUNTIME_FILE_NAME = 'runtime.json';

/** 服务退出码：已有实例在跑（overall.md §3.4 单实例）。 */
export const EXIT_ALREADY_RUNNING = 75;

/** 事件流序号起点。 */
export const EVENT_SEQ_START = 1;

/** 服务写出的 runtime 文件内容（overall.md §3.4）。 */
export interface RuntimeFile {
  /** 控制面 schema 版本（随迁移递增）。P1 曾写死为 1，P2 前已修正为真实值。 */
  schemaVersion: number;
  protocolVersion: number;
  /** 实际监听端口（服务用 127.0.0.1:0 让 OS 分配）。 */
  port: number;
  /** 本次进程的一次性 token，仅回环地址可用。 */
  token: string;
  pid: number;
  /** 服务版本，与插件版本比对。 */
  version: string;
  /** ISO-8601 启动时刻。 */
  startedAt: string;
  /** IFLOW_HOME 绝对路径，便于诊断与多实例排查。 */
  home: string;
}

/** `IFLOW_READY {json}` 行里的 JSON（端口与 token 与 runtime 文件一致）。 */
export interface ReadyLine {
  port: number;
  token: string;
  pid: number;
  version: string;
  protocolVersion: number;
  /** 控制面 schema 版本；旧服务可能不带，宿主按 1 兼容。 */
  schemaVersion?: number;
}

/** GET /v1/health 的响应。 */
export interface HealthResponse {
  ok: true;
  version: string;
  protocolVersion: number;
  schemaVersion: number;
  pid: number;
  uptimeMs: number;
  /** 控制面与数据面是否可写（P0 只查控制面）。 */
  db: 'ok' | 'unavailable';
}

/** 统一错误响应体（对外 API 的稳定形状）。 */
export interface ApiErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    /** 可选的机器可读细节（校验问题、冲突对象等）；不含敏感信息。 */
    details?: unknown;
  };
}

export const ERROR_CODES = {
  UNAUTHORIZED: 'unauthorized',
  NOT_FOUND: 'not_found',
  BAD_REQUEST: 'bad_request',
  VALIDATION_FAILED: 'validation_failed',
  CONFLICT: 'conflict',
  METHOD_NOT_ALLOWED: 'method_not_allowed',
  RATE_LIMITED: 'rate_limited',
  PROJECT_ARCHIVED: 'project_archived',
  CHANNEL_ARCHIVED: 'channel_archived',
  FORBIDDEN: 'forbidden',
  MENTION_ALL_FORBIDDEN: 'mention_all_forbidden',
  INTERNAL: 'internal',
  ALREADY_RUNNING: 'already_running',
  VERSION_MISMATCH: 'version_mismatch',
  SHUTTING_DOWN: 'shutting_down',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

/** 构造 `IFLOW_READY {...}` 行（不含换行）。 */
export function formatReadyLine(line: ReadyLine): string {
  return `${READY_PREFIX} ${JSON.stringify(line)}`;
}

/** 解析握手行；非该前缀返回 undefined。 */
export function parseReadyLine(raw: string): ReadyLine | undefined {
  const text = raw.trim();
  if (!text.startsWith(`${READY_PREFIX} `)) return undefined;
  try {
    const value = JSON.parse(text.slice(READY_PREFIX.length + 1)) as Partial<ReadyLine>;
    if (
      typeof value.port === 'number' &&
      typeof value.token === 'string' &&
      typeof value.pid === 'number' &&
      typeof value.version === 'string' &&
      typeof value.protocolVersion === 'number' &&
      (value.schemaVersion === undefined || typeof value.schemaVersion === 'number')
    ) {
      return value as ReadyLine;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/** 回环地址上的工作台 URL，token 通过查询参数首次注入（overall.md §3.5）。 */
export function uiUrl(port: number, token?: string): string {
  const base = `http://127.0.0.1:${port}${UI_PATH}`;
  return token ? `${base}?token=${encodeURIComponent(token)}` : base;
}

/** 主版本是否兼容（只比 major）。 */
export function isCompatibleVersion(a: string, b: string): boolean {
  const major = (v: string): string => v.split('.')[0] ?? '';
  return major(a) === major(b);
}

/** 错误体构造，服务端与测试共用。 */
export function apiError(code: ErrorCode, message: string, details?: unknown): ApiErrorBody {
  return details === undefined ? { error: { code, message } } : { error: { code, message, details } };
}

/** 项目/事件契约（zod schema 与推导类型）。 */
export * from './project.js';

/** DSH skill 目录 / 项目级技能库契约（P18）。 */
export * from './skills.js';

/** iflow 插件工具目录（模板 UI 勾选用）。 */
export * from './tool-catalog.js';

/** 工人状态模型（5 态 + 原因 + 迁移表 + status_version CAS）。 */
export * from './worker.js';

/** 调度契约（work_request / 租约 / claim / settle / 队列视图）。 */
export * from './dispatch.js';

/** 交接记录 + 工人模板（T2.7/T2.8）。 */
export * from './collaboration.js';

/** 消息检索策略（T3.0：trigram + <3 字 LIKE 兜底）。 */
export * from './search.js';

/** 频道/成员/消息契约（P3 T3.1）。 */
export * from './channel.js';

/** 时区 / 时间窗 / cron 纯函数（P4 T4.9/T4.10）。 */
export * from './time.js';

/** 金额折算与单价表（P4 T4.2）。 */
export * from './budget.js';

/** usage 账本 / 预算 / 汇总契约（P4 T4.1/T4.3）。 */
export * from './usage.js';

/** 账户契约（P4 T4.6：身份区分、可选密码文件）。 */
export * from './account.js';

/** 人工账号契约（P9：项目内参与者、频道成员、消息发件人）。 */
export * from './human.js';

/** 后台工人管理与调度可视化契约（P4 T4.5/T4.12）。 */
export * from './admin.js';

/** 定时 / 时间窗 / 谷时倍率契约（P4 T4.9–T4.11）。 */
export * from './schedule.js';

/** 看板契约（P5 T5.1/T5.2：稀疏 order、卡片 CAS、依赖环检测）。 */
export * from './board.js';

/** 百科契约（P5 T5.4：版本化 / 回滚 / 检索命中形状）。 */
export * from './wiki.js';

/** 对外 API token 契约（P6 T6.1：格式 / scope / 只回前缀）。 */
export * from './api-token.js';

/** 对外 API 响应投影（P6 T6.2：最小可用集）。 */
export * from './ext.js';

/** Markdown 白名单渲染（P5 T5.4：禁 raw HTML、链接协议白名单）。 */
export * from './markdown.js';
export * from './overview.js';
