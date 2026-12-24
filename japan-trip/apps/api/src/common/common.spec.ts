import { describe as group, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { describe } from '../modules/audit/audit.service.js';
import { sniff } from './storage.js';

group('uploads', () => {
  it('are recognized by content, not by name', () => {
    expect(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniff(Buffer.from('%PDF-1.7'))).toBe('application/pdf');
    expect(sniff(Buffer.from('<svg onload="alert(1)">'))).toBeNull();
    expect(sniff(Buffer.from('<html>'))).toBeNull();
  });
});
group('configuration', () => {
  const env = { DATABASE_URL: 'postgres://x', SUPABASE_URL: 'https://ref.supabase.co/', WEB_URL: 'https://trip.example' };
  it('needs the storage key when files go to Supabase', () => {
    expect(() => loadConfig(env)).toThrow(/SUPABASE_SECRET_KEY/);
    expect(loadConfig({ ...env, SUPABASE_SECRET_KEY: 'k' })).toMatchObject({ authUrl: 'https://ref.supabase.co/auth/v1', issuer: 'https://ref.supabase.co/auth/v1' });
  });
  it('understands the names of the Vercel integration, and prefers ours', () => {
    const c = loadConfig({ POSTGRES_URL: 'postgres://pool', SUPABASE_URL: env.SUPABASE_URL, WEB_URL: env.WEB_URL, SUPABASE_SERVICE_ROLE_KEY: 'old', SUPABASE_SECRET_KEY: 'new', SUPABASE_ANON_KEY: 'anon' });
    expect(c).toMatchObject({ DATABASE_URL: 'postgres://pool', SUPABASE_SECRET_KEY: 'new', SUPABASE_PUBLISHABLE_KEY: 'anon' });
  });
  it('names what is missing', () => expect(() => loadConfig({})).toThrow(/DATABASE_URL[\s\S]*SUPABASE_URL/));
});
group('audit text', () => {
  it('describes changes without internal columns', () => {
    expect(describe('UPDATE', 'expenses', { id: '1', name: 'Ramen', amount: 1000, version: 1 }, { id: '1', name: 'Ramen', amount: 2000, version: 2 })).toEqual({ summary: 'Changed expense: Ramen', changes: [{ field: 'amount', from: '1000', to: '2000' }] });
    expect(describe('UPDATE', 'expenses', { name: 'Ramen', deleted_at: null }, { name: 'Ramen', deleted_at: 'now' }).summary).toBe('Removed expense: Ramen');
  });
});
