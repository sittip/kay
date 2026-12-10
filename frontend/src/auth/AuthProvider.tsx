// File: frontend/src/auth/AuthProvider.tsx
// Session from Supabase Auth + the IAMS profile (GET /auth/me: role, permissions, warehouses).
import type { Session } from '@supabase/supabase-js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, configureApi, type Schemas, unwrap } from '@/api/client';
import { useI18n } from '@/i18n/I18nProvider';
import { supabase } from '@/lib/supabase';

export type Me = Schemas['MeDto'];

export type AuthState =
  | { status: 'loading' }
  | { status: 'signedOut' }
  | { status: 'error'; error: ApiError }
  | { status: 'ready'; me: Me };

interface AuthContextValue {
  state: AuthState;
  session: Session | null;
  me: Me | null;
  can: (...permissions: string[]) => boolean;
  canAll: (...permissions: string[]) => boolean;
  signOut: () => Promise<void>;
  refreshMe: () => Promise<unknown>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const ME_QUERY_KEY = ['auth', 'me'] as const;

export function AuthProvider({ children }: { children: ReactNode }) {
  const { locale, setLocale } = useI18n();
  const queryClient = useQueryClient();
  const [session, setSession] = useState<Session | null>(null);
  const [sessionLoaded, setSessionLoaded] = useState(false);
  const localeRef = useRef(locale);
  localeRef.current = locale;

  useEffect(() => {
    configureApi({
      getToken: async () => (await supabase.auth.getSession()).data.session?.access_token ?? null,
      getLocale: () => localeRef.current,
    });
  }, []);

  useEffect(() => {
    let mounted = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!mounted) return;
      setSession(data.session);
      setSessionLoaded(true);
    });
    const { data } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next);
      setSessionLoaded(true);
      if (!next) queryClient.removeQueries({ queryKey: ME_QUERY_KEY });
    });
    return () => {
      mounted = false;
      data.subscription.unsubscribe();
    };
  }, [queryClient]);

  const userId = session?.user.id;
  const meQuery = useQuery({
    queryKey: [...ME_QUERY_KEY, userId],
    queryFn: () => unwrap(api.GET('/api/v1/auth/me')),
    enabled: Boolean(userId),
    staleTime: 60_000,
    retry: (count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
  });

  // Adopt the user's saved language once per sign-in.
  const syncedFor = useRef<string | null>(null);
  useEffect(() => {
    const me = meQuery.data;
    if (me && syncedFor.current !== me.id) {
      syncedFor.current = me.id;
      if (me.locale !== localeRef.current) setLocale(me.locale);
    }
  }, [meQuery.data, setLocale]);

  const state: AuthState = useMemo(() => {
    if (!sessionLoaded) return { status: 'loading' };
    if (!session) return { status: 'signedOut' };
    if (meQuery.data) return { status: 'ready', me: meQuery.data };
    if (meQuery.error) {
      const error = meQuery.error instanceof ApiError ? meQuery.error : new ApiError({ statusCode: 0, code: 'INTERNAL_ERROR', message: String(meQuery.error) });
      return { status: 'error', error };
    }
    return { status: 'loading' };
  }, [sessionLoaded, session, meQuery.data, meQuery.error]);

  const me = state.status === 'ready' ? state.me : null;
  const permissions = useMemo(() => new Set<string>(me?.permissions ?? []), [me]);

  const signOut = useCallback(async () => {
    await supabase.auth.signOut();
    queryClient.clear();
  }, [queryClient]);

  const value = useMemo<AuthContextValue>(
    () => ({
      state,
      session,
      me,
      can: (...p) => p.length === 0 || p.some((x) => permissions.has(x)),
      canAll: (...p) => p.every((x) => permissions.has(x)),
      signOut,
      refreshMe: () => meQuery.refetch(),
    }),
    [state, session, me, permissions, signOut, meQuery],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
