// File: frontend/src/lib/env.test.ts
import { describe, expect, it } from 'vitest';
import { resolveEnv } from './env';

describe('resolveEnv', () => {
  const build = { VITE_SUPABASE_URL: 'https://build.supabase.co', VITE_SUPABASE_ANON_KEY: 'build-key', VITE_API_URL: '' };

  it('uses build-time values when there is no runtime config', () => {
    expect(resolveEnv(undefined, build, 'https://iams.example.com')).toEqual({
      supabaseUrl: 'https://build.supabase.co',
      supabaseAnonKey: 'build-key',
      apiUrl: 'https://iams.example.com',
    });
  });

  it('lets non-empty runtime values win (one image, many environments)', () => {
    const env = resolveEnv({ supabaseUrl: ' https://prod.supabase.co ', supabaseAnonKey: '', apiUrl: 'https://api.example.com/' }, build, 'https://x');
    expect(env).toEqual({ supabaseUrl: 'https://prod.supabase.co', supabaseAnonKey: 'build-key', apiUrl: 'https://api.example.com' });
  });
});
