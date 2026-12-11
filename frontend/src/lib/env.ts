// File: frontend/src/lib/env.ts
// Public configuration. Runtime values from /config.js (window.__IAMS_CONFIG__, written by the nginx
// container from its environment) win over build-time VITE_* values, so one image can be promoted from
// staging to production. Only public values belong here (the anon key, never the service-role key).
export interface RuntimeConfig {
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  apiUrl?: string;
}

declare global {
  interface Window {
    __IAMS_CONFIG__?: RuntimeConfig;
  }
}

export function resolveEnv(runtime: RuntimeConfig | undefined, build: Record<string, string | undefined>, origin: string | undefined) {
  const pick = (value: string | undefined, fallback: string | undefined) => (value?.trim() ? value.trim() : (fallback ?? ''));
  return {
    supabaseUrl: pick(runtime?.supabaseUrl, build.VITE_SUPABASE_URL),
    supabaseAnonKey: pick(runtime?.supabaseAnonKey, build.VITE_SUPABASE_ANON_KEY),
    /** API origin; empty = same origin as the web app (dev proxy / reverse proxy). */
    apiUrl: (pick(runtime?.apiUrl, build.VITE_API_URL) || origin || 'http://localhost').replace(/\/+$/, ''),
  };
}

export const env = resolveEnv(
  (globalThis as { __IAMS_CONFIG__?: RuntimeConfig }).__IAMS_CONFIG__,
  import.meta.env as Record<string, string | undefined>,
  globalThis.location?.origin,
);

export const isSupabaseConfigured = () => Boolean(env.supabaseUrl && env.supabaseAnonKey);
