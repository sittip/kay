// File: frontend/src/api/notifications.ts
// In-app notifications (V3): the unread count is polled every 60 s while the tab is visible; the list
// loads when the bell opens.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Schemas, unwrap } from './client';

export type AppNotification = Schemas['NotificationDto'];

export const NOTIFICATION_POLL_MS = 60_000;

const keys = {
  unread: ['notifications', 'unread'] as const,
  list: ['notifications', 'list'] as const,
};

export function useUnreadNotifications() {
  return useQuery({
    queryKey: keys.unread,
    queryFn: () => unwrap(api.GET('/api/v1/notifications/unread-count')),
    refetchInterval: NOTIFICATION_POLL_MS,
    refetchIntervalInBackground: false,
    staleTime: 15_000,
  });
}

export function useNotifications(enabled: boolean) {
  return useQuery({
    queryKey: keys.list,
    queryFn: () => unwrap(api.GET('/api/v1/notifications', { params: { query: { page: 1, pageSize: 15 } } })),
    enabled,
  });
}

function useInvalidate() {
  const qc = useQueryClient();
  return () => void qc.invalidateQueries({ queryKey: ['notifications'] });
}

export function useMarkNotificationRead() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (id: string) => unwrap(api.POST('/api/v1/notifications/{id}/read', { params: { path: { id } } })),
    onSuccess: invalidate,
  });
}

export function useMarkAllNotificationsRead() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: () => unwrap(api.POST('/api/v1/notifications/read-all')),
    onSuccess: invalidate,
  });
}
