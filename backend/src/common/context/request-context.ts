// File: backend/src/common/context/request-context.ts
// Per-request context (request id, client info, locale, user) available anywhere via AsyncLocalStorage,
// e.g. in AuditService without passing the request through every call.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { AuthUser } from '../auth/auth-user';
import { Locale, resolveLocale } from '../i18n/locale';

export interface RequestContextData {
  requestId: string;
  ip: string | null;
  userAgent: string | null;
  locale: Locale;
  user?: AuthUser;
}

const storage = new AsyncLocalStorage<RequestContextData>();
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;
export const REQUEST_ID_HEADER = 'x-request-id';

export const RequestContext = {
  run<T>(data: RequestContextData, fn: () => T): T {
    return storage.run(data, fn);
  },
  get(): RequestContextData | undefined {
    return storage.getStore();
  },
  setUser(user: AuthUser): void {
    const store = storage.getStore();
    if (store) store.user = user;
  },
};

/** Accepts a well-formed incoming X-Request-Id (e.g. from a load balancer), otherwise generates one. */
export function resolveRequestId(incoming: string | string[] | undefined): string {
  const value = Array.isArray(incoming) ? incoming[0] : incoming;
  return value && REQUEST_ID_PATTERN.test(value) ? value : randomUUID();
}

export function requestContextMiddleware(req: Request, res: Response, next: NextFunction): void {
  const requestId = resolveRequestId(req.headers[REQUEST_ID_HEADER]);
  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  const userAgent = req.headers['user-agent'];
  RequestContext.run(
    {
      requestId,
      ip: req.ip ?? null,
      userAgent: typeof userAgent === 'string' ? userAgent.slice(0, 500) : null,
      locale: resolveLocale(req.headers['accept-language']),
    },
    () => next(),
  );
}
