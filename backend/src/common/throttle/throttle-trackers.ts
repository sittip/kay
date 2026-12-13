// File: backend/src/common/throttle/throttle-trackers.ts
// Rate-limit keys (ASSET HUB Phase 7). Two limits apply to every route:
//   default (per user) — THROTTLE_LIMIT per route per signed-in user (the token's `sub`), or per IP without a token.
//          Colleagues behind one office NAT no longer share a single budget (load test: 50 users from one IP
//          were throttled 17 % of the time when the key was the IP alone).
//   ip   — THROTTLE_IP_LIMIT per route per client IP, whatever the token says, so tokens with made-up
//          `sub` values cannot multiply the budget (the throttler runs before the token is verified).
import type { Request } from 'express';

const SUB = /^[A-Za-z0-9_-]{1,64}$/;

/** `sub` of a bearer JWT, read without verifying the signature: only used to pick a rate-limit bucket. */
export function unverifiedSubject(authorization: string | undefined): string | null {
  const match = /^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]*)$/.exec(authorization ?? '');
  if (!match || match[2].length > 4096) return null;
  try {
    const payload = JSON.parse(Buffer.from(match[2], 'base64url').toString('utf8')) as { sub?: unknown };
    return typeof payload.sub === 'string' && SUB.test(payload.sub) ? payload.sub : null;
  } catch {
    return null;
  }
}

/** What the throttler hands over (an Express request; typed loosely by @nestjs/throttler). */
type TrackedRequest = Record<string, any> & Partial<Pick<Request, 'ip' | 'headers'>>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function ipTracker(req: TrackedRequest): string {
  return `ip:${req.ip ?? 'unknown'}`;
}

export function userTracker(req: TrackedRequest): string {
  const sub = unverifiedSubject(req.headers?.authorization);
  return sub ? `user:${sub}` : ipTracker(req);
}
