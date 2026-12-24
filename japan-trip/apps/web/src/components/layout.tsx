import type { Notification, Page } from '@jtrip/shared-types';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeftRight, Bell, ChartPie, CloudOff, FileText, HandCoins, LayoutDashboard, LogOut, Menu as MenuIcon, PiggyBank, Plus, Receipt, Settings, ShoppingBag, Ticket, TrainFront, Users, Wallet, type LucideIcon } from 'lucide-react';
import { Suspense, useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useOnline } from '@/lib/connection';
import { useTrips, useWrite } from '@/lib/queries';
import { cn, dateTime } from '@/lib/utils';
import { InstallButton } from './pwa';
import { Button } from './ui/button';
import { Dialog } from './ui/dialog';

interface Item { to: string; label: string; icon: LucideIcon }
const tripItems: Item[] = [
  { to: 'dashboard', label: 'Dashboard', icon: LayoutDashboard }, { to: '/trips', label: 'My Trips', icon: Ticket }, { to: 'budget', label: 'Budget Planner', icon: PiggyBank },
  { to: 'expenses', label: 'Expenses', icon: Receipt }, { to: 'converter', label: 'Currency Converter', icon: ArrowLeftRight }, { to: 'split', label: 'Split Expenses', icon: ChartPie },
  { to: 'settlements', label: 'Settlements', icon: HandCoins }, { to: 'wallet', label: 'Cash Wallet', icon: Wallet }, { to: 'shopping', label: 'Shopping Calculator', icon: ShoppingBag },
  { to: 'transport', label: 'Transportation', icon: TrainFront }, { to: 'reports', label: 'Reports', icon: FileText }, { to: 'members', label: 'Members', icon: Users }, { to: 'settings', label: 'Settings', icon: Settings },
];
const LAST = 'jtrip.last-trip';

export function Layout({ fallback }: { fallback: ReactNode }) {
  const params = useParams();
  const { pathname } = useLocation();
  const { data: trips } = useTrips();
  const [more, setMore] = useState(false);
  const online = useOnline();

  // Pages outside a trip keep the menu of the trip opened last.
  const known = (id: string | null | undefined) => trips?.find((t) => t.id === id)?.id;
  const tripId = params.tripId ?? known(localStorage.getItem(LAST)) ?? trips?.[0]?.id;
  useEffect(() => {
    if (params.tripId && known(params.tripId)) localStorage.setItem(LAST, params.tripId);
  });
  useEffect(() => { setMore(false); window.scrollTo(0, 0); }, [pathname]);

  const items = tripItems.filter((i) => tripId || ['/trips', 'converter', 'settings'].includes(i.to)).map((i) => ({ ...i, to: i.to.startsWith('/') ? i.to : tripId ? `/trips/${tripId}/${i.to}` : `/${i.to}` }));
  const find = (l: string) => items.find((i) => i.label === l);

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[15.5rem_1fr]">
      <a href="#main" className="sr-only z-50 rounded bg-white p-3 focus:not-sr-only focus:fixed focus:top-2 focus:left-2">Skip to content</a>
      <aside className="sticky top-0 hidden h-dvh flex-col overflow-y-auto bg-navy-900 text-white lg:flex">
        <Link to="/trips" className="flex items-center gap-3 px-5 pt-5 pb-4"><img src="/favicon.svg" alt="" className="size-9 rounded-lg ring-1 ring-white/25" /><span className="font-display leading-tight font-bold">Japan Trip<br />Expenses</span></Link>
        <nav aria-label="Main" className="flex-1 px-3 pb-4">
          {items.map((i) => (
            <NavLink key={i.label} to={i.to} end={i.to === '/trips'} className={({ isActive }) => cn('flex h-10 items-center gap-3 rounded-md px-3 text-[15px] text-navy-100 hover:bg-white/10', isActive && 'bg-white font-medium text-navy-900 hover:bg-white [&_svg]:text-hinomaru')}>
              <i.icon className="size-[1.15rem]" aria-hidden />{i.label}
            </NavLink>
          ))}
        </nav>
        <div className="px-5 pb-5 empty:hidden"><InstallButton className="w-full" /></div>
      </aside>

      <div className="min-w-0">
        <header className="sticky top-0 z-30 border-b bg-white pt-[env(safe-area-inset-top)]">
          {!online && <p role="status" className="flex items-center justify-center gap-2 bg-warn-soft px-4 py-2 text-center text-sm font-medium text-warn"><CloudOff className="size-4 shrink-0" />You are offline. Changes are switched off until the connection is back.</p>}
          <div className="flex h-14 items-center gap-2 px-4 lg:px-8">
            <TripSwitcher tripId={params.tripId} />
            <div className="ml-auto flex items-center gap-1">
              <span className="hidden items-center gap-2 px-2 text-sm text-muted sm:flex"><span className={cn('size-2 rounded-full', online ? 'bg-good' : 'bg-warn')} />{online ? 'Online' : 'Offline'}</span>
              <Notifications />
              <UserMenu settings={find('Settings')!.to} />
            </div>
          </div>
        </header>
        <main id="main" className="mx-auto max-w-6xl px-4 pt-5 pb-28 lg:px-8 lg:pt-7 lg:pb-12"><Suspense fallback={fallback}><Outlet /></Suspense></main>
      </div>

      <nav aria-label="Quick" className="fixed inset-x-0 bottom-0 z-30 grid auto-cols-fr grid-flow-col border-t bg-white pb-[env(safe-area-inset-bottom)] lg:hidden">
        {tripId ? (
          <>
            <Tab item={find('Dashboard')!} />
            <Tab item={find('Expenses')!} />
            <Link to={`/trips/${tripId}/expenses/new`} className="flex h-16 items-center justify-center"><span className="grid size-12 place-items-center rounded-full bg-hinomaru text-white"><Plus aria-hidden /></span><span className="sr-only">Add expense</span></Link>
            <Tab item={{ ...find('Split Expenses')!, label: 'Split' }} />
          </>
        ) : <Tab item={find('My Trips')!} />}
        <button type="button" onClick={() => setMore(true)} className="flex h-16 flex-col items-center justify-center gap-1 text-xs font-medium text-muted"><MenuIcon className="size-5" aria-hidden />More</button>
      </nav>
      <Dialog open={more} onClose={() => setMore(false)} title="Menu">
        <nav aria-label="All pages" className="grid grid-cols-3 gap-2">
          {items.map((i) => (
            <NavLink key={i.label} to={i.to} end onClick={() => setMore(false)} className={({ isActive }) => cn('flex min-h-20 flex-col items-center justify-center gap-1.5 rounded-lg border p-2 text-center text-sm leading-tight font-medium text-navy-900', isActive && 'border-navy-900 bg-navy-50')}>
              <i.icon className="size-5" aria-hidden />{i.label}
            </NavLink>
          ))}
        </nav>
        <div className="mt-4 empty:hidden"><InstallButton className="w-full" /></div>
      </Dialog>
    </div>
  );
}

const Tab = ({ item }: { item: Item }) => (
  <NavLink to={item.to} className={({ isActive }) => cn('flex h-16 flex-col items-center justify-center gap-1 text-xs font-medium text-muted', isActive && 'text-navy-900 [&_svg]:text-hinomaru')}>
    <item.icon className="size-5" aria-hidden />{item.label}
  </NavLink>
);

function TripSwitcher({ tripId }: { tripId: string | undefined }) {
  const { data: trips } = useTrips();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  if (!tripId || !trips?.some((t) => t.id === tripId)) return <Link to="/trips" className="font-display font-bold text-navy-900 lg:invisible">Japan Trip Expenses</Link>;
  // Stays on the same page of the other trip, but not on one of this trip's own expenses.
  const section = pathname.split('/')[3] ?? 'dashboard';
  return (
    <label className="min-w-0">
      <span className="sr-only">Trip</span>
      <select value={tripId} onChange={(e) => navigate(`/trips/${e.target.value}/${section}`)} className="h-10 max-w-[52vw] truncate rounded-md bg-transparent pr-7 font-display font-bold text-navy-900 hover:bg-navy-50 sm:max-w-sm">
        {trips.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
      </select>
    </label>
  );
}

const menu = 'z-50 max-h-[70dvh] overflow-y-auto rounded-lg border bg-white p-1 shadow-xl';
const entry = 'flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-left outline-none data-highlighted:bg-navy-50';

function Notifications() {
  const { data } = useQuery({ queryKey: ['notifications'], queryFn: () => api<Page<Notification> & { unread: number }>('/notifications', { query: { pageSize: 30 } }), refetchInterval: 60_000 });
  const navigate = useNavigate();
  const read = useWrite((id: string | null) => api(id ? `/notifications/${id}/read` : '/notifications/read', { method: 'POST' }));
  const unread = data?.unread ?? 0;
  return (
    <Menu.Root>
      <Menu.Trigger asChild>
        <Button variant="ghost" size="icon" aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'} className="relative">
          <Bell />{unread > 0 && <span className="absolute top-1 right-1 grid h-4 min-w-4 place-items-center rounded-full bg-hinomaru px-1 text-[11px] leading-none text-white">{Math.min(unread, 99)}</span>}
        </Button>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content align="end" sideOffset={6} className={cn(menu, 'w-[min(24rem,calc(100vw-1rem))]')}>
          <div className="flex min-h-10 items-center justify-between px-3"><span className="font-medium text-navy-900">Notifications</span>{unread > 0 && <Menu.Item onSelect={(e) => { e.preventDefault(); read.mutate(null); }} className="cursor-pointer rounded px-2 py-1 text-sm text-navy-700 underline outline-none data-highlighted:bg-navy-50">Mark all as read</Menu.Item>}</div>
          {data?.items.length === 0 && <p className="px-3 pt-2 pb-5 text-muted">Invitations, shared expenses, repayments and budget alerts appear here.</p>}
          {data?.items.map((n) => (
            <Menu.Item key={n.id} className={cn(entry, 'cursor-pointer items-start')} onSelect={() => { if (!n.readAt) read.mutate(n.id); if (n.link) void navigate(n.link); }}>
              <span aria-hidden className={cn('mt-2 size-2 shrink-0 rounded-full', n.readAt ? 'bg-transparent' : 'bg-hinomaru')} />
              <span className="min-w-0"><span className={cn('block text-navy-900', !n.readAt && 'font-medium')}>{n.title}{!n.readAt && <span className="sr-only">, unread</span>}</span><span className="block text-sm">{n.body}</span><span className="block text-xs text-muted">{dateTime(n.createdAt)}</span></span>
            </Menu.Item>
          ))}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

function UserMenu({ settings }: { settings: string }) {
  const { user, signOut } = useAuth();
  return (
    <Menu.Root>
      <Menu.Trigger asChild><button type="button" aria-label="Account" className="grid size-9 place-items-center rounded-full bg-navy-900 font-medium text-white">{user?.displayName.charAt(0).toUpperCase()}</button></Menu.Trigger>
      <Menu.Portal>
        <Menu.Content align="end" sideOffset={6} className={cn(menu, 'min-w-56')}>
          <p className="px-3 py-2"><span className="block font-medium text-navy-900">{user?.displayName}</span><span className="block text-sm text-muted">{user?.email}</span></p>
          <Menu.Item asChild className={entry}><Link to={settings}><Settings className="size-4" />Settings</Link></Menu.Item>
          <Menu.Item className={cn(entry, 'cursor-pointer')} onSelect={() => void signOut().catch((e: Error) => toast.error(e.message))}><LogOut className="size-4" />Sign out</Menu.Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
