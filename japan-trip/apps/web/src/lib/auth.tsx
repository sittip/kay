import type { Session } from '@jtrip/shared-types';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, use, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, onSessionChange, refresh, setSession } from './api';
import { useOnline } from './connection';

type State = 'loading' | 'signed-in' | 'signed-out' | 'offline';
interface Auth { state: State; user: Session['user'] | null; signIn: (s: Session) => void; signOut: () => Promise<void> }
const Context = createContext<Auth | null>(null);
export const useAuth = () => use(Context)!;

export function AuthProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const online = useOnline();
  const [state, setState] = useState<State>('loading');
  const [user, setUser] = useState<Session['user'] | null>(null);

  const apply = useCallback((s: Session | null) => {
    setUser(s?.user ?? null);
    setState(s ? 'signed-in' : 'signed-out');
    if (!s) client.clear(); // the next person on this device must not see cached data
  }, [client]);

  useEffect(() => onSessionChange(apply), [apply]);
  useEffect(() => {
    if (state !== 'loading' && state !== 'offline') return;
    if (!online) return setState('offline');
    refresh().catch(() => setState('offline'));
  }, [state, online]);

  const value = useMemo<Auth>(() => ({
    state, user, signIn: setSession,
    signOut: async () => {
      await api('/auth/logout', { method: 'POST' });
      setSession(null);
    },
  }), [state, user]);
  return <Context value={value}>{children}</Context>;
}
