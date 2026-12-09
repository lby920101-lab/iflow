import { ERROR_CODES, type ErrorCode } from '@iflow/shared';

/** 领域错误：HTTP 层据此映射状态码与统一错误体（overall.md §5）。 */
export class DomainError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly status: number,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'DomainError';
  }

  static notFound(message: string, details?: unknown): DomainError {
    return new DomainError(ERROR_CODES.NOT_FOUND, message, 404, details);
  }

  static conflict(message: string, details?: unknown): DomainError {
    return new DomainError(ERROR_CODES.CONFLICT, message, 409, details);
  }

  static validation(message: string, details?: unknown): DomainError {
    return new DomainError(ERROR_CODES.VALIDATION_FAILED, message, 400, details);
  }

  static badRequest(message: string, details?: unknown): DomainError {
    return new DomainError(ERROR_CODES.BAD_REQUEST, message, 400, details);
  }

  static archived(message: string, details?: unknown): DomainError {
    return new DomainError(ERROR_CODES.PROJECT_ARCHIVED, message, 409, details);
  }

  static channelArchived(message: string, details?: unknown): DomainError {
    return new DomainError(ERROR_CODES.CHANNEL_ARCHIVED, message, 409, details);
  }

  static forbidden(message: string, details?: unknown): DomainError {
    return new DomainError(ERROR_CODES.FORBIDDEN, message, 403, details);
  }

  /** 工人发送 `@all` / `@所有人`：防误触，不是鉴权（P1）。 */
  static mentionAllForbidden(message: string, details?: unknown): DomainError {
    return new DomainError(ERROR_CODES.MENTION_ALL_FORBIDDEN, message, 403, details);
  }
}
