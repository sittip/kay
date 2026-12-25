// File: frontend/src/components/layout/AppShell.tsx
import { ChevronDown, ChevronRight, Globe, LogOut, Menu, UserCircle2, X } from 'lucide-react';
import { useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { useUpdateMe } from '@/api/hooks';
import { useAuth } from '@/auth/AuthProvider';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/I18nProvider';
import type { Locale } from '@/i18n/messages';
import { cn, initials } from '@/lib/utils';
import { BrandMark } from './BrandMark';
import { NotificationBell } from './NotificationBell';
import { activeNav, visibleNav } from './nav';

export function LanguageSwitch({ className, compact }: { className?: string; /** Icon only on phones. */ compact?: boolean }) {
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
      <span className={compact ? 'hidden sm:inline' : undefined}>{t(`lang.${next}`)}</span>
    </Button>
  );
}

const LINK =
  'group relative flex items-center gap-3 rounded-lg px-3 py-2 text-sm text-navy-100/85 transition-colors duration-150 hover:bg-white/[0.06] hover:text-white';
const LINK_ACTIVE =
  'bg-white/[0.09] font-medium text-white before:absolute before:inset-y-2 before:-left-3 before:w-[3px] before:rounded-r-full before:bg-navy-300';
const ICON = 'size-[18px] shrink-0 text-navy-300 transition-colors group-hover:text-navy-100 group-aria-[current=page]:text-white';

/** The 6 main menus (V3): single links, or groups that expand to their pages. */
function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { can } = useAuth();
  const { t } = useI18n();
  const { pathname } = useLocation();
  const current = activeNav(pathname)?.section?.key;
  // Groups the user opened or closed; the group of the current page is open unless closed by hand.
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const isOpen = (key: string) => toggled[key] ?? key === current;

  return (
    <nav aria-label="Main" className="scrollbar-dark flex flex-1 flex-col gap-1 overflow-y-auto px-3 py-5">
      {visibleNav(can).map((section) => {
        if (section.single) {
          const item = section.items[0];
          return (
            <NavLink key={section.key} to={item.to} end={item.to === '/'} onClick={onNavigate} className={({ isActive }) => cn(LINK, isActive && LINK_ACTIVE)}>
              <section.icon className={ICON} />
              <span className="flex-1">{t(section.label)}</span>
            </NavLink>
          );
        }
        const open = isOpen(section.key);
        const panelId = `nav-${section.key}`;
        return (
          <div key={section.key}>
            <button
              type="button"
              className={cn(LINK, 'w-full text-left', section.key === current && 'font-medium text-white')}
              aria-expanded={open}
              aria-controls={panelId}
              onClick={() => setToggled((s) => ({ ...s, [section.key]: !open }))}
            >
              <section.icon className={ICON} />
              <span className="flex-1">{t(section.label)}</span>
              <ChevronDown className={cn('size-4 text-navy-300 transition-transform duration-150', open && 'rotate-180')} aria-hidden />
            </button>
            {open && (
              <ul id={panelId} className="mb-1 ml-[1.15rem] mt-0.5 space-y-0.5 border-l border-white/10 pl-2">
                {section.items.map((item) => (
                  <li key={item.to}>
                    <NavLink to={item.to} onClick={onNavigate} className={({ isActive }) => cn(LINK, 'py-1.5', isActive && LINK_ACTIVE)}>
                      <item.icon className={cn(ICON, 'size-4')} />
                      <span className="flex-1">{t(item.label)}</span>
                      {item.phase !== undefined && <span className="rounded bg-navy-800 px-1.5 text-[10px] text-navy-300">P{item.phase}</span>}
                    </NavLink>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </nav>
  );
}

export function AppShell() {
  const { me, signOut } = useAuth();
  const { t, pick } = useI18n();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  const name = me ? pick(me.fullName, me.fullNameTh) : '';
  const here = activeNav(pathname);

  const brand = (
    <div className="flex h-16 shrink-0 items-center gap-3 border-b border-white/[0.07] px-5">
      <BrandMark />
      <div className="min-w-0 leading-tight">
        <p className="font-semibold tracking-wide text-white">{t('app.name')}</p>
        <p className="truncate text-xs text-navy-300" title={t('app.fullName')}>
          {t('app.tagline')}
        </p>
      </div>
    </div>
  );
  const sidebarSurface = 'flex-col bg-gradient-to-b from-navy-900 to-navy-950';

  return (
    <div className="flex h-full">
      <aside className={cn('hidden w-64 shrink-0 lg:flex', sidebarSurface)}>
        {brand}
        <Sidebar />
      </aside>

      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-navy-950/50 backdrop-blur-[2px]" onClick={() => setOpen(false)} />
          <aside className={cn('relative flex h-full w-72 max-w-[85vw] shadow-2xl', sidebarSurface)}>
            <button className="absolute right-2 top-5 p-1 text-navy-200" aria-label={t('common.close')} onClick={() => setOpen(false)}>
              <X className="size-5" />
            </button>
            {brand}
            <Sidebar onNavigate={() => setOpen(false)} />
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 shrink-0 items-center gap-1 border-b bg-card/90 px-3 sm:gap-3 sm:px-4 backdrop-blur lg:px-8">
          <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Menu" onClick={() => setOpen(true)}>
            <Menu />
          </Button>
          <nav aria-label={t('nav.breadcrumb')} className="min-w-0 flex-1">
            {here && (
              <ol className="flex items-center gap-1.5 truncate text-sm">
                {here.section && !here.section.single && (
                  <li className="hidden items-center gap-1.5 text-muted-foreground sm:flex">
                    {t(here.section.label)}
                    <ChevronRight className="size-3.5 text-navy-200" aria-hidden />
                  </li>
                )}
                <li className="flex min-w-0 items-center gap-2 font-medium text-navy-900">
                  <here.item.icon className="hidden size-4 shrink-0 text-navy-400 sm:block" aria-hidden />
                  <span className="truncate">{t(here.item.label)}</span>
                </li>
              </ol>
            )}
          </nav>
          <NotificationBell />
          <LanguageSwitch compact />
          <span className="hidden h-6 w-px bg-border sm:block" aria-hidden />
          <button
            className="flex cursor-pointer items-center gap-2.5 rounded-lg px-1 py-1 text-left sm:px-2 transition-colors hover:bg-navy-50"
            onClick={() => navigate('/profile')}
            aria-label={t('nav.profile')}
          >
            <span className="flex size-9 items-center justify-center rounded-full bg-gradient-to-br from-navy-500 to-navy-800 text-xs font-semibold text-white ring-2 ring-white shadow-sm">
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
        <main className="flex-1 overflow-y-auto px-4 py-6 lg:px-8 lg:py-8">
          <div className="mx-auto w-full max-w-[1600px]">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}
