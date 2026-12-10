// File: backend/src/common/http/etag.ts
// Optimistic concurrency: GET returns ETag "<version>", writes may send If-Match with it.
import { AppException } from '../errors/app-exception';

/** SQL expression turning updated_at into an opaque version (microseconds since epoch). */
export const versionSql = (column: string) => `(extract(epoch FROM ${column}) * 1000000)::bigint::text`;

export function formatEtag(version: string): string {
  return `"${version}"`;
}

/** Parses If-Match. Returns undefined when absent or "*" (no precondition). */
export function parseIfMatch(header: string | undefined): string[] | undefined {
  if (!header || header.trim() === '*') return undefined;
  return header
    .split(',')
    .map((v) => v.trim().replace(/^W\//, '').replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);
}

/** Throws 412 PRECONDITION_FAILED when the client's version is stale. */
export function assertVersion(ifMatch: string | undefined, currentVersion: string): void {
  const expected = parseIfMatch(ifMatch);
  if (expected && !expected.includes(currentVersion)) {
    throw new AppException('PRECONDITION_FAILED', { details: { currentVersion } });
  }
}

/** Sets the ETag response header from body.version and returns the body (controller helper). */
export function withEtag<T extends { version: string }>(res: { setHeader(name: string, value: string): unknown }, body: T): T {
  res.setHeader('ETag', formatEtag(body.version));
  return body;
}
