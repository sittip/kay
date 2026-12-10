// File: backend/src/common/errors/all-exceptions.filter.ts
// Renders every error as ApiErrorDto { statusCode, code, message, details?, requestId }.
// Never leaks stack traces or SQL; 5xx are logged with the request id for correlation.
import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { AuditService } from '../audit/audit.service';
import { RequestContext } from '../context/request-context';
import type { ApiErrorDto } from '../dto/api-error.dto';
import { DEFAULT_LOCALE, resolveLocale } from '../i18n/locale';
import { AppException } from './app-exception';
import { ERROR_DEFINITIONS, ErrorCode, errorMessage } from './error-codes';
import { mapPgError } from './pg-error.mapper';

const STATUS_CODES: Partial<Record<number, ErrorCode>> = {
  400: 'MALFORMED_REQUEST',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  412: 'PRECONDITION_FAILED',
  413: 'PAYLOAD_TOO_LARGE',
  429: 'TOO_MANY_REQUESTS',
  503: 'SERVICE_BUSY',
};

const AUDITED_DENIALS: ErrorCode[] = ['FORBIDDEN', 'WAREHOUSE_ACCESS_DENIED'];

interface ResolvedError {
  status: number;
  code: ErrorCode;
  details?: unknown;
  params?: Record<string, string | number>;
}

export function resolveError(exception: unknown): ResolvedError {
  if (exception instanceof AppException) {
    return { status: exception.getStatus(), code: exception.code, details: exception.details, params: exception.params };
  }
  if (exception instanceof ThrottlerException) {
    return { status: 429, code: 'TOO_MANY_REQUESTS' };
  }
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const code = STATUS_CODES[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : 'MALFORMED_REQUEST');
    // Nest throws NotFoundException("Cannot GET /x") for unknown routes.
    const response = exception.getResponse();
    const message = typeof response === 'object' && response !== null ? (response as { message?: unknown }).message : response;
    if (status === 404 && typeof message === 'string' && message.startsWith('Cannot ')) {
      return { status, code: 'ROUTE_NOT_FOUND' };
    }
    return { status, code };
  }
  // body-parser errors (invalid JSON, too large) carry a numeric `status`.
  const bodyParserStatus = (exception as { status?: unknown; type?: unknown } | null)?.status;
  if (typeof bodyParserStatus === 'number' && typeof (exception as { type?: unknown }).type === 'string') {
    return { status: bodyParserStatus, code: STATUS_CODES[bodyParserStatus] ?? 'MALFORMED_REQUEST' };
  }
  const mapped = mapPgError(exception);
  if (mapped) {
    return { status: ERROR_DEFINITIONS[mapped.code].status, code: mapped.code, details: mapped.details };
  }
  return { status: HttpStatus.INTERNAL_SERVER_ERROR, code: 'INTERNAL_ERROR' };
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('ExceptionFilter');

  constructor(private readonly audit?: AuditService) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const ctx = RequestContext.get();
    const requestId = ctx?.requestId ?? req.requestId ?? 'unknown';
    const locale = ctx?.locale ?? resolveLocale(req.headers?.['accept-language'], DEFAULT_LOCALE);

    const { status, code, details, params } = resolveError(exception);

    if (status >= 500) {
      const err = exception as Error;
      this.logger.error(`[${requestId}] ${req.method} ${req.originalUrl} -> ${status} ${code}: ${err?.message}`, err?.stack);
    } else {
      this.logger.debug(`[${requestId}] ${req.method} ${req.originalUrl} -> ${status} ${code}`);
    }

    const user = req.user ?? ctx?.user;
    if (this.audit && user && AUDITED_DENIALS.includes(code)) {
      this.audit.recordSafely({
        action: 'AUTH.ACCESS_DENIED',
        entityType: 'http_request',
        actorId: user.id,
        actorEmail: user.email,
        newValues: { method: req.method, path: req.originalUrl, code, details: details ?? null },
      });
    }

    const body: ApiErrorDto = {
      statusCode: status,
      code,
      message: errorMessage(code, locale, params),
      ...(details !== undefined ? { details } : {}),
      requestId,
    };
    if (!res.headersSent) {
      res.status(status).json(body);
    }
  }
}
