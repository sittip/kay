// File: backend/src/common/context/access-log.ts
// One structured line per request for operations (correlate with X-Request-Id and audit_logs.request_id).
// The query string is left out on purpose: search filters can hold personal data.
import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { RequestContext } from './request-context';

const logger = new Logger('HTTP');
const QUIET = /^\/api\/v1\/health(\/|$)/;

export function accessLogMiddleware(req: Request, res: Response, next: NextFunction): void {
  const started = process.hrtime.bigint();
  const context = RequestContext.get();
  res.on('finish', () => {
    const path = req.originalUrl.split('?')[0];
    if (QUIET.test(path) && res.statusCode < 400) return;
    const line = JSON.stringify({
      requestId: context?.requestId,
      method: req.method,
      path,
      status: res.statusCode,
      ms: Number((process.hrtime.bigint() - started) / 1_000_000n),
      user: context?.user?.id ?? null,
      ip: req.ip ?? null,
    });
    if (res.statusCode >= 500) logger.error(line);
    else if (res.statusCode >= 400) logger.warn(line);
    else logger.log(line);
  });
  next();
}
