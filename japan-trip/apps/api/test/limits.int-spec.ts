import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Harness } from './harness.js';

describe('rate limiting', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await Harness.start({ RATE_LIMIT_PER_MINUTE: '5' });
  });
  afterAll(() => h.stop());

  it('answers 429 above the limit, before authentication', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) codes.push((await h.http().get('/api/trips')).status);
    expect(codes).toEqual([401, 401, 401, 401, 401, 429, 429]);
  });
  it('limits sign-in attempts more tightly', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await h.http().post('/api/auth/login').send({ email: 'bad', password: 'x' })).status);
    expect(codes.slice(0, 10).every((c) => c === 400)).toBe(true);
    expect(codes.slice(10)).toEqual([429, 429]);
  });
});
