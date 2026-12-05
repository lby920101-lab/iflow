import { hostname } from 'node:os';
import { redactValue } from './http/redact.js';

/** 结构化日志（JSON Lines 写 stderr；stdout 只留给 IFLOW_READY 握手行）。 */
export interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

export interface LoggerOptions {
  /** 默认 process.stderr；测试可换成内存流。 */
  write?: (line: string) => void;
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const write = options.write ?? ((line: string) => process.stderr.write(line));
  const emit = (level: 'debug' | 'info' | 'warn' | 'error', message: string, fields?: Record<string, unknown>): void => {
    // 统一出口脱敏（T4.7）：日志全链路不出现明文凭据/密码。
    const record = redactValue({
      ts: new Date().toISOString(),
      level,
      msg: message,
      ...fields,
    });
    write(`${JSON.stringify(record)}\n`);
  };
  return {
    debug: (message, fields) => emit('debug', message, fields),
    info: (message, fields) => emit('info', message, fields),
    warn: (message, fields) => emit('warn', message, fields),
    error: (message, fields) => emit('error', message, fields),
  };
}

export const host = hostname();
