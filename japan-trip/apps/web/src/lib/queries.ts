import { hasRole, type Category, type Member, type PaymentMethod, type Role, type Trip, type Wallet } from '@jtrip/shared-types';
import { useMutation, useQuery, useQueryClient, type UseQueryOptions } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { toast } from 'sonner';
import { api } from './api';

type Params = Record<string, string | number | undefined>;
export const useTripId = () => useParams().tripId!;

export function useTripQuery<T>(path: string, query: Params = {}, options: Partial<UseQueryOptions<T>> = {}) {
  const id = useTripId();
  return useQuery<T>({ queryKey: ['trip', id, path, query], queryFn: () => api<T>(`/trips/${id}${path}`, { query }), ...options });
}
export const useTrips = () => useQuery({ queryKey: ['trips'], queryFn: () => api<Trip[]>('/trips') });
export const useTrip = () => useTripQuery<Trip>('');
export const useMembers = () => useTripQuery<Member[]>('/members');
export const useCategories = () => useTripQuery<Category[]>('/categories');
export const usePaymentMethods = () => useTripQuery<PaymentMethod[]>('/payment-methods');
export const useWallets = () => useTripQuery<Wallet[]>('/wallets');

/** True when the signed-in user has at least this role here and the trip is not archived. */
export function useCan(min: Role): boolean {
  const { data } = useTrip();
  return !!data && hasRole(data.myRole, min) && data.status !== 'ARCHIVED';
}

/** After any write, everything about the trip is read again: totals, balances and lists depend on each other. */
export function useWrite<V = void, R = unknown>(fn: (v: V) => Promise<R>, done?: string | ((r: R) => void), o: { quiet?: boolean } = {}) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async (r) => {
      await Promise.all(['trip', 'trips', 'notifications', 'invitations', 'expense', 'wallet', 'rates'].map((k) => client.invalidateQueries({ queryKey: [k] })));
      if (typeof done === 'string') toast.success(done);
      else done?.(r);
    },
    // Forms show the error next to the button; everything else shows a toast.
    onError: (e) => void (o.quiet || toast.error(e.message)),
  });
}
