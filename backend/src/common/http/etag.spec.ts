// File: backend/src/common/http/etag.spec.ts
import { AppException } from '../errors/app-exception';
import { buildOrderBy, likePattern } from '../pagination/sort';
import { resolveRequestId } from '../context/request-context';
import { assertVersion, formatEtag, parseIfMatch } from './etag';

describe('ETag / If-Match', () => {
  it('formats and parses strong, weak, multiple and wildcard values', () => {
    expect(formatEtag('123')).toBe('"123"');
    expect(parseIfMatch(undefined)).toBeUndefined();
    expect(parseIfMatch('*')).toBeUndefined();
    expect(parseIfMatch('"1", W/"2"')).toEqual(['1', '2']);
  });

  it('throws 412 only for a stale version', () => {
    expect(() => assertVersion(undefined, '5')).not.toThrow();
    expect(() => assertVersion('"5"', '5')).not.toThrow();
    try {
      assertVersion('"4"', '5');
      throw new Error('expected 412');
    } catch (err) {
      expect((err as AppException).code).toBe('PRECONDITION_FAILED');
      expect((err as AppException).getStatus()).toBe(412);
    }
  });
});

describe('buildOrderBy / likePattern', () => {
  const allowed = { fullName: 'u.full_name', createdAt: 'u.created_at' };

  it('maps whitelisted fields and appends a tiebreaker', () => {
    expect(buildOrderBy('createdAt:desc,fullName:asc', allowed, 'fullName:asc', 'u.id ASC')).toBe(
      'u.created_at DESC NULLS LAST, u.full_name ASC NULLS LAST, u.id ASC',
    );
    expect(buildOrderBy(undefined, allowed, 'fullName:asc', 'u.id ASC')).toBe('u.full_name ASC NULLS LAST, u.id ASC');
  });

  it('rejects anything not whitelisted (no SQL injection through sort)', () => {
    expect(() => buildOrderBy('password:asc', allowed, 'fullName:asc', 'u.id')).toThrow(AppException);
    expect(() => buildOrderBy('constructor:asc', allowed, 'fullName:asc', 'u.id')).toThrow(AppException);
    expect(() => buildOrderBy('fullName:sideways', allowed, 'fullName:asc', 'u.id')).toThrow(AppException);
  });

  it('escapes LIKE wildcards', () => {
    expect(likePattern(' 50%_off\\ ')).toBe('%50\\%\\_off\\\\%');
  });
});

describe('resolveRequestId', () => {
  it('keeps safe incoming ids and replaces unsafe ones', () => {
    expect(resolveRequestId('abc-123_456.7')).toBe('abc-123_456.7');
    expect(resolveRequestId('short')).toMatch(/^[0-9a-f-]{36}$/);
    expect(resolveRequestId('evil\r\nSet-Cookie: x')).toMatch(/^[0-9a-f-]{36}$/);
    expect(resolveRequestId(undefined)).toMatch(/^[0-9a-f-]{36}$/);
  });
});
