// File: frontend/src/api/client.test.ts
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, configureApi, createApiClient, ifMatch, unwrap } from './client';

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

describe('API client', () => {
  afterEach(() => configureApi({ getToken: async () => null, getLocale: () => 'th' }));

  it('sends the bearer token and the UI language on every request', async () => {
    const fetchMock = vi.fn(async (_req: Request) => jsonResponse(200, { status: 'ok' }));
    configureApi({ getToken: async () => 'token-123', getLocale: () => 'en' });
    const client = createApiClient('http://api.test', fetchMock as unknown as typeof fetch);
    await unwrap(client.GET('/api/v1/health'));
    const request = fetchMock.mock.calls[0][0];
    expect(request.url).toBe('http://api.test/api/v1/health');
    expect(request.headers.get('Authorization')).toBe('Bearer token-123');
    expect(request.headers.get('Accept-Language')).toBe('en');
  });

  it('sends no Authorization header when signed out', async () => {
    const fetchMock = vi.fn(async (_req: Request) => jsonResponse(200, {}));
    const client = createApiClient('http://api.test', fetchMock as unknown as typeof fetch);
    await unwrap(client.GET('/api/v1/health'));
    expect(fetchMock.mock.calls[0][0].headers.has('Authorization')).toBe(false);
  });

  it('turns API error bodies into ApiError with field errors', async () => {
    const body = {
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'ข้อมูลไม่ถูกต้อง',
      details: [{ field: 'email', messages: ['email must be a valid e-mail address'] }],
      requestId: 'req-1',
    };
    const client = createApiClient('http://api.test', (async () => jsonResponse(400, body)) as unknown as typeof fetch);
    const err = await unwrap(client.GET('/api/v1/users')).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 400, code: 'VALIDATION_ERROR', message: 'ข้อมูลไม่ถูกต้อง', requestId: 'req-1' });
    expect((err as ApiError).fieldErrors()).toEqual({ email: 'email must be a valid e-mail address' });
  });

  it('reports network failures as NETWORK_ERROR', async () => {
    const client = createApiClient('http://api.test', (async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch);
    await expect(unwrap(client.GET('/api/v1/health'))).rejects.toMatchObject({ code: 'NETWORK_ERROR', status: 0 });
  });

  it('formats If-Match from a resource version', () => {
    expect(ifMatch('1765335600123456')).toEqual({ 'If-Match': '"1765335600123456"' });
  });
});

describe('applyFieldErrors', () => {
  it('puts duplicate-value conflicts on their form field', async () => {
    const { applyFieldErrors } = await import('@/lib/errors');
    const setError = vi.fn();
    const err = new ApiError({ statusCode: 409, code: 'DUPLICATE_EMAIL', message: 'อีเมลนี้ถูกใช้แล้ว' });
    expect(applyFieldErrors(err, setError, ['email'])).toBe(true);
    expect(setError).toHaveBeenCalledWith('email', { type: 'server', message: 'อีเมลนี้ถูกใช้แล้ว' });
    expect(applyFieldErrors(new ApiError({ statusCode: 409, code: 'LAST_SUPER_ADMIN', message: 'x' }), setError, ['email'])).toBe(false);
  });
});
