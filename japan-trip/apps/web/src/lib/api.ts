import type { ApiError, Session } from '@jtrip/shared-types';
import { isOnline, reportUnreachable } from './connection';

export class ApiFailure extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details: { path: string; message: string }[] = []) {
    super(message);
  }
}
export const OFFLINE = 'You are offline. Nothing was saved. Connect to the internet and try again';

// The access token lives in memory only. The refresh token is an HttpOnly cookie this code cannot read.
let session: Session | null = null;
let refreshing: Promise<Session | null> | null = null;
let onSession: (s: Session | null) => void = () => undefined;
export const onSessionChange = (fn: typeof onSession) => void (onSession = fn);
export function setSession(s: Session | null) {
  session = s;
  onSession(s);
}

type Query = Record<string, string | number | undefined | null>;
interface Options { method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'; body?: unknown; query?: Query; anonymous?: boolean }

async function send(path: string, { method = 'GET', body, query }: Options): Promise<Response> {
  if (method !== 'GET' && !isOnline()) throw new ApiFailure(0, 'OFFLINE', OFFLINE);
  const q = new URLSearchParams(Object.entries(query ?? {}).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])).toString();
  const form = body instanceof FormData;
  try {
    return await fetch(`/api${path}${q ? `?${q}` : ''}`, {
      method,
      headers: { ...(session ? { Authorization: `Bearer ${session.accessToken}` } : {}), ...(body !== undefined && !form ? { 'Content-Type': 'application/json' } : {}) },
      ...(body === undefined ? {} : { body: form ? body : JSON.stringify(body) }),
      cache: 'no-store',
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    reportUnreachable();
    throw new ApiFailure(0, 'OFFLINE', method === 'GET' ? 'The server cannot be reached. Check your connection' : 'The connection was lost. Check whether the change was saved before you try again');
  }
}

async function fail(res: Response): Promise<never> {
  const b = (await res.json().catch(() => null)) as ApiError | null;
  if (!b?.code) throw new ApiFailure(res.status, 'SERVER', 'The server did not answer as expected. Try again');
  throw new ApiFailure(res.status, b.code, b.message, b.details);
}

/** null = signed out. Throws when the server cannot be reached, so being offline never signs anybody out. */
export function refresh(): Promise<Session | null> {
  refreshing ??= (async () => {
    try {
      const res = await send('/auth/refresh', { method: 'POST' });
      if (res.status === 401) {
        setSession(null);
        return null;
      }
      if (!res.ok) await fail(res);
      const s = (await res.json()) as Session;
      setSession(s);
      return s;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

export async function request(path: string, o: Options = {}): Promise<Response> {
  if (!o.anonymous && session && session.expiresAt * 1000 - Date.now() < 30_000) await refresh();
  let res = await send(path, o);
  if (res.status === 401 && !o.anonymous && session && (await refresh())) res = await send(path, o);
  return res.ok ? res : fail(res);
}
export async function api<T = void>(path: string, o: Options = {}): Promise<T> {
  const res = await request(path, o);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export async function download(path: string, query: Query = {}): Promise<void> {
  const res = await request(path, { query });
  const name = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get('Content-Disposition') ?? '')?.[1];
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement('a'), { href: url, download: name ? decodeURIComponent(name) : 'download' });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
