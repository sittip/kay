// File: frontend/src/lib/supabase.ts
// Supabase Auth runs in the browser with the PUBLIC anon key; the API verifies the access token.
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { env } from './env';

export const supabase: SupabaseClient = createClient(env.supabaseUrl || 'http://localhost:54321', env.supabaseAnonKey || 'public-anon-key', {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    // Invitation and password-recovery links land on /auth/set-password with the session in the URL.
    detectSessionInUrl: true,
    flowType: 'pkce',
  },
});

export async function getAccessToken(): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}
