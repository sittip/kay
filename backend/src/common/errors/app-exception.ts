// File: backend/src/common/errors/app-exception.ts
import { HttpException } from '@nestjs/common';
import { ERROR_DEFINITIONS, ErrorCode } from './error-codes';

export interface AppExceptionOptions {
  /** Extra structured information for the client (field errors, ids, available qty, ...). */
  details?: unknown;
  /** Values for {placeholders} in the localized message. */
  params?: Record<string, string | number>;
  /** Overrides the status from ERROR_DEFINITIONS (rarely needed). */
  status?: number;
}

export interface AppExceptionBody {
  code: ErrorCode;
  details?: unknown;
  params?: Record<string, string | number>;
}

/** Business / API error with a stable machine-readable code. Rendered by AllExceptionsFilter. */
export class AppException extends HttpException {
  readonly code: ErrorCode;
  readonly details?: unknown;
  readonly params?: Record<string, string | number>;

  constructor(code: ErrorCode, options: AppExceptionOptions = {}) {
    const body: AppExceptionBody = { code, details: options.details, params: options.params };
    super(body, options.status ?? ERROR_DEFINITIONS[code].status);
    this.code = code;
    this.details = options.details;
    this.params = options.params;
  }
}
