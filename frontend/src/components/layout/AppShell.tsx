// File: frontend/src/components/layout/AppShell.tsx
import { Globe, LogOut, Menu, UserCircle2, X } from 'lucide-react';
import { useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router';
import { useUpdateMe } from '@/api/hooks';
import { useAuth } from '@/auth/AuthProvider';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/I18nProvider';
import type { Locale } from '@/i18n/messages';
import { cn, initials } from '@/lib/utils';
import { visibleNav } from './nav';

export function LanguageSwitch({ className }: { className?: string }) {
  const { locale, setLocale, t } = useI18n();
  const { me } = useAuth();
  const updateMe = useUpdateMe();
  const next: Locale = locale === 'th' ? 'en' : 'th';
  return (
    <Button
      variant="ghost"
      size="sm"
      className={className}
      aria-label={`${t('profile.language')}: ${t(`lang.${next}`)}`}
      onClick={() => {
        setLocale(next);
        if (me) updateMe.mutate({ locale: next });
      }}
    >
      <Globe />
      {t(`lang.${next}`)}
    </Button>
  );
}

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { can } = useAuth();
  const { t } = useI18n();
  return (
    <nav aria-label="Main" className="flex flex-1 flex-col gap-5 overflow-y-auto px-3 py-4">
      {visibleNav(can).map((section, i) => (
        <div key={section.label ?? i} className="space-y-1">
          {section.label && <p className="px-3 pb-1 text-xs font-semibold uppercase tracking-wider text-navy-300">{t(section.label)}</p>}
          {section.items.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              onClick={onNavigate}
              className={({ isActive }) =>
                cn(
                  'flex items-center gap-3 rounded-md px-3 py-2 text-sm text-navy-100 transition-colors hover:bg-navy-800 hover:text-white',
                  isActive && 'bg-navy-700 font-medium text-white',
                )
              }
            >
              <item.icon className="size-4 shrink-0" />
              <span className="flex-1">{t(item.label)}</span>
              {item.phase !== undefined && <span className="rounded bg-navy-800 px-1.5 text-[10px] text-navy-300">P{item.phase}</span>}
            </NavLink>
          ))}
        </div>
      ))}
    </nav>
  );
}

export function AppShell() {
  const { me, signOut } = useAuth();
  const { t, pick } = useI18n();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const name = me ? pick(me.fullName, me.fullNameTh) : '';

  const brand = (
    <div className="flex h-16 items-center gap-3 border-b border-navy-800 px-5">
      <div className="flex size-8 items-center justify-center rounded-md bg-white font-bold text-navy-900">I</div>
      <div className="leading-tight">
        <p className="font-semibold text-white">{t('app.name')}</p>
        <p className="text-xs text-navy-300">{t('app.fullName')}</p>
      </div>
    </div>
  );

  return (
    <div className="flex h-full">
      <aside className="hidden w-64 shrink-0 flex-col bg-navy-900 lg:flex">
        {brand}
        <Sidebar />
      </aside>

      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-navy-950/50" onClick={() => setOpen(false)} />
          <aside className="relative flex h-full w-64 flex-col bg-navy-900">
            <button className="absolute right-2 top-5 p-1 text-navy-200" aria-label={t('common.close')} onClick={() => setOpen(false)}>
              <X className="size-5" />
            </button>
            {brand}
            <Sidebar onNavigate={() => setOpen(false)} />
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 shrink-0 items-center gap-3 border-b bg-card px-4 lg:px-8">
          <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Menu" onClick={() => setOpen(true)}>
            <Menu />
          </Button>
          <div className="flex-1" />
          <LanguageSwitch />
          <button
            className="flex items-center gap-2 rounded-md px-2 py-1 text-left hover:bg-muted"
            onClick={() => navigate('/profile')}
            aria-label={t('nav.profile')}
          >
            <span className="flex size-8 items-center justify-center rounded-full bg-navy-100 text-xs font-semibold text-navy-800">
              {name ? initials(name) : <UserCircle2 />}
            </span>
            <span className="hidden leading-tight sm:block">
              <span className="block text-sm font-medium" data-testid="current-user-name">
                {name}
              </span>
              <span className="block text-xs text-muted-foreground">{me ? pick(me.role.name, me.role.nameTh) : ''}</span>
            </span>
          </button>
          <Button variant="ghost" size="icon" aria-label={t('nav.signOut')} title={t('nav.signOut')} onClick={() => void signOut()}>
            <LogOut />
          </Button>
        </header>
        <main className="flex-1 overflow-y-auto px-4 py-6 lg:px-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
