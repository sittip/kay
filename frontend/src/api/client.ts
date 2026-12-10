// File: frontend/src/api/client.ts
// Typed REST client generated from backend/openapi.json (npm run api:types).
// Every request carries the Supabase access token and the UI language (Accept-Language),
// so error messages from the API come back in Thai or English.
import createClient, { type Middleware } from 'openapi-fetch';
import { env } from '@/lib/env';
import type { components, paths } from './schema';

export type Schemas = components['schemas'];

export interface ApiErrorBody {
  statusCode: number;
  code: string;
  message: string;
  details?: unknown;
  requestId?: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  readonly requestId?: string;

  constructor(body: ApiErrorBody) {
    super(body.message);
    this.name = 'ApiError';
    this.status = body.statusCode;
    this.code = body.code;
    this.details = body.details;
    this.requestId = body.requestId;
  }

  /** Field-level messages from VALIDATION_ERROR responses, keyed by field path. */
  fieldErrors(): Record<string, string> {
    if ((this.code !== 'VALIDATION_ERROR' && this.code !== 'INACTIVE_REFERENCE') || !Array.isArray(this.details)) return {};
    const out: Record<string, string> = {};
    for (const item of this.details as Array<{ field?: string; messages?: string[] }>) {
      if (item.field && item.messages?.length) out[item.field] = item.messages.join(', ');
    }
    return out;
  }
}

export function isApiError(err: unknown, code?: string): err is ApiError {
  return err instanceof ApiError && (code === undefined || err.code === code);
}

interface ApiContext {
  getToken: () => Promise<string | null>;
  getLocale: () => string;
}

const context: ApiContext = { getToken: async () => null, getLocale: () => 'th' };

export function configureApi(next: Partial<ApiContext>): void {
  Object.assign(context, next);
}

const authAndLanguage: Middleware = {
  async onRequest({ request }) {
    const token = await context.getToken();
    if (token) request.headers.set('Authorization', `Bearer ${token}`);
    request.headers.set('Accept-Language', context.getLocale());
    return request;
  },
};

export function createApiClient(baseUrl = env.apiUrl, fetchImpl?: typeof fetch) {
  const client = createClient<paths>({ baseUrl, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
  client.use(authAndLanguage);
  return client;
}

export const api = createApiClient();

type Result<T> = { data?: T; error?: unknown; response: Response };

/** Resolves to the response body or throws ApiError (also for network failures). */
export async function unwrap<T>(promise: Promise<Result<T>>): Promise<T> {
  let result: Result<T>;
  try {
    result = await promise;
  } catch (err) {
    throw new ApiError({ statusCode: 0, code: 'NETWORK_ERROR', message: (err as Error).message || 'Network error' });
  }
  if (result.error !== undefined || !result.response.ok) {
    const body = result.error as Partial<ApiErrorBody> | undefined;
    throw new ApiError({
      statusCode: result.response.status,
      code: typeof body?.code === 'string' ? body.code : `HTTP_${result.response.status}`,
      message: typeof body?.message === 'string' ? body.message : result.response.statusText || 'Request failed',
      details: body?.details,
      requestId: body?.requestId ?? result.response.headers.get('X-Request-Id') ?? undefined,
    });
  }
  return result.data as T;
}

/** If-Match header value for a resource version (optimistic concurrency). */
export const ifMatch = (version: string) => ({ 'If-Match': `"${version}"` });
