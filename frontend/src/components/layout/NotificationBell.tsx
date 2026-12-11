// File: frontend/src/components/layout/NotificationBell.tsx
// Header bell: unread count (polled), a dropdown with the latest notifications; opening one marks it
// read and follows its in-app link (e.g. /repairs/<id>).
import { Bell } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useMarkAllNotificationsRead, useMarkNotificationRead, useNotifications, useUnreadNotifications, type AppNotification } from '@/api/notifications';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/I18nProvider';
import { formatDateTime } from '@/lib/date';
import { cn } from '@/lib/utils';

export function NotificationBell() {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const unread = useUnreadNotifications();
  const list = useNotifications(open);
  const markRead = useMarkNotificationRead();
  const markAll = useMarkAllNotificationsRead();
  const count = unread.data?.unread ?? 0;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const follow = (n: AppNotification) => {
    if (!n.readAt) markRead.mutate(n.id);
    setOpen(false);
    if (n.link?.startsWith('/')) navigate(n.link);
  };

  return (
    <div ref={box} className="relative">
      <Button
        variant="ghost"
        size="icon"
        aria-label={t('notifications.open', { count })}
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => setOpen((o) => !o)}
        className="relative"
        data-testid="notification-bell"
      >
        <Bell />
        {count > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex min-w-[18px] items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold leading-[18px] text-white" data-testid="notification-count">
            {count > 99 ? '99+' : count}
          </span>
        )}
      </Button>
      {open && (
        <div className="absolute right-0 z-30 mt-2 w-[min(22rem,calc(100vw-2rem))] rounded-xl border bg-card shadow-raised" role="dialog" aria-label={t('notifications.title')}>
          <div className="flex items-center justify-between border-b px-4 py-2.5">
            <p className="text-sm font-semibold text-navy-900">{t('notifications.title')}</p>
            {count > 0 && (
              <button type="button" className="cursor-pointer text-xs text-navy-700 hover:underline" onClick={() => markAll.mutate()} disabled={markAll.isPending}>
                {t('notifications.markAll')}
              </button>
            )}
          </div>
          <ul className="max-h-96 overflow-y-auto">
            {list.isPending ? (
              <li className="px-4 py-6 text-center text-sm text-muted-foreground">{t('common.loading')}</li>
            ) : !list.data?.data.length ? (
              <li className="px-4 py-6 text-center text-sm text-muted-foreground">{t('notifications.empty')}</li>
            ) : (
              list.data.data.map((n) => (
                <li key={n.id}>
                  <button
                    type="button"
                    onClick={() => follow(n)}
                    className={cn('flex w-full cursor-pointer gap-3 border-b px-4 py-3 text-left last:border-b-0 hover:bg-navy-50', !n.readAt && 'bg-navy-50/60')}
                  >
                    <span className={cn('mt-1.5 size-2 shrink-0 rounded-full', n.readAt ? 'bg-transparent' : 'bg-navy-600')} aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className={cn('block text-sm', !n.readAt && 'font-medium')}>{n.title}</span>
                      {n.body && <span className="block truncate text-xs text-muted-foreground">{n.body}</span>}
                      <span className="block text-xs text-muted-foreground">{formatDateTime(n.createdAt, locale)}</span>
                    </span>
                  </button>
                </li>
              ))
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
