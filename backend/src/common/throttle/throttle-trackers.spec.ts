// File: backend/src/common/throttle/throttle-trackers.spec.ts
import { ipTracker, unverifiedSubject, userTracker } from './throttle-trackers';

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const jwt = (payload: unknown) => `Bearer ${b64({ alg: 'HS256' })}.${b64(payload)}.sig`;

describe('throttle trackers', () => {
  it('reads the subject of a bearer JWT without trusting anything else', () => {
    expect(unverifiedSubject(jwt({ sub: '4d6c8a62-1111-4222-8333-444455556666' }))).toBe('4d6c8a62-1111-4222-8333-444455556666');
    expect(unverifiedSubject(undefined)).toBeNull();
    expect(unverifiedSubject('Basic abc')).toBeNull();
    expect(unverifiedSubject('Bearer not-a-jwt')).toBeNull();
    expect(unverifiedSubject(`Bearer a.${Buffer.from('{bad json').toString('base64url')}.c`)).toBeNull();
    expect(unverifiedSubject(jwt({ sub: 42 }))).toBeNull();
    expect(unverifiedSubject(jwt({ sub: 'x'.repeat(65) }))).toBeNull(); // no unbounded keys
    expect(unverifiedSubject(jwt({ sub: 'a:b' }))).toBeNull(); // no key separators
  });

  it('keys per user when a token is present and per IP otherwise; the IP key ignores the token', () => {
    const withToken = { ip: '10.0.0.5', headers: { authorization: jwt({ sub: 'user-1' }) } };
    const anonymous = { ip: '10.0.0.5', headers: {} };
    expect(userTracker(withToken)).toBe('user:user-1');
    expect(userTracker(anonymous)).toBe('ip:10.0.0.5');
    expect(ipTracker(withToken)).toBe('ip:10.0.0.5');
  });
});
