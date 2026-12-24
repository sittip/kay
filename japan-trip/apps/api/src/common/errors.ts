import { FinancialError } from '@jtrip/financial-engine';
import type { ApiError } from '@jtrip/shared-types';
import { Catch, HttpException, Logger, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';

export class AppError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string, readonly details?: ApiError['details']) {
    super(message);
  }
}
export const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);
export const forbidden = (message = 'Your role does not allow this', code = 'FORBIDDEN') => new AppError(403, code, message);
export const conflict = (code: string, message: string) => new AppError(409, code, message);
export const invalid = (code: string, message: string) => new AppError(422, code, message);

const STATUS_CODES: Record<number, string> = { 400: 'BAD_REQUEST', 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 413: 'FILE_TOO_LARGE', 429: 'TOO_MANY_REQUESTS' };

function fromDatabase(e: { code?: string; constraint?: string }): AppError | null {
  switch (e.code) {
    case '23505':
      return conflict('ALREADY_EXISTS', 'This already exists');
    case '23503':
      return invalid('INVALID_REFERENCE', 'Something this refers to does not exist in this trip');
    case '23514':
    case '22003':
      return invalid('RULE_VIOLATION', 'The values break a rule of the database');
    case '42501':
      return forbidden();
    case '40001':
    case '40P01':
      return conflict('CONCURRENT_UPDATE', 'Someone changed this at the same time. Try again');
    default:
      return null;
  }
}

@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly log = new Logger('Error');

  catch(e: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const body = this.toBody(e);
    if (body.statusCode >= 500) this.log.error(e instanceof Error ? (e.stack ?? e.message) : String(e));
    if (res.headersSent) return void res.end();
    res.status(body.statusCode).json(body);
  }

  private toBody(e: unknown): ApiError {
    if (e instanceof AppError) return { statusCode: e.statusCode, code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) };
    if (e instanceof FinancialError) return { statusCode: 422, code: e.code, message: e.message };
    if (e instanceof HttpException) {
      const statusCode = e.getStatus();
      return { statusCode, code: STATUS_CODES[statusCode] ?? 'ERROR', message: statusCode === 429 ? 'Too many requests. Wait a minute and try again' : e.message };
    }
    const db = typeof e === 'object' && e ? fromDatabase(e) : null;
    if (db) return this.toBody(db);
    return { statusCode: 500, code: 'INTERNAL', message: 'Something went wrong on the server. Try again' };
  }
}
