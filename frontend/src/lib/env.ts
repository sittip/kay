// File: frontend/src/lib/env.ts
// Build-time configuration (Vite injects VITE_* variables). Only public values belong here.
export const env = {
  supabaseUrl: (import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? '',
  supabaseAnonKey: (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) ?? '',
  /** API origin; empty = same origin as the web app (dev proxy / reverse proxy). */
  apiUrl: ((import.meta.env.VITE_API_URL as string | undefined) || globalThis.location?.origin || 'http://localhost').replace(/\/+$/, ''),
};

export const isSupabaseConfigured = () => Boolean(env.supabaseUrl && env.supabaseAnonKey);
