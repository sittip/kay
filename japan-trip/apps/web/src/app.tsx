import { lazy, Suspense } from 'react';
import { Navigate, Outlet, Route, Routes, useLocation } from 'react-router';
import { Layout } from './components/layout';
import { Button } from './components/ui/button';
import { OfflineNotice, Skeleton } from './components/ui/display';
import { useAuth } from './lib/auth';
import { ForgotPassword, Login, Register, ResetPassword } from './pages/auth';
import { Link } from 'react-router';

const page = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) => lazy(async () => ({ default: (await load())[name] }));
const Trips = page(() => import('./pages/trips'), 'Trips');
const Dashboard = page(() => import('./pages/dashboard'), 'DashboardPage');
const Budget = page(() => import('./pages/budget'), 'BudgetPage');
const Expenses = page(() => import('./pages/expenses'), 'Expenses');
const ExpenseEditor = page(() => import('./pages/expense-form'), 'ExpenseEditor');
const ExpenseView = page(() => import('./pages/expense-detail'), 'ExpenseView');
const Converter = page(() => import('./pages/currency'), 'CurrencyPage');
const Split = page(() => import('./pages/split'), 'SplitPage');
const Settlements = page(() => import('./pages/settlements'), 'Settlements');
const Wallets = page(() => import('./pages/wallets'), 'Wallets');
const Shopping = page(() => import('./pages/shopping'), 'Shopping');
const Transport = page(() => import('./pages/transport'), 'Transport');
const Reports = page(() => import('./pages/reports'), 'Reports');
const Members = page(() => import('./pages/members'), 'Members');
const Settings = page(() => import('./pages/settings'), 'Settings');
const Invite = page(() => import('./pages/invite'), 'Invite');

const Splash = () => <div role="status" aria-label="Loading" className="grid min-h-dvh place-items-center"><img src="/favicon.svg" alt="" className="size-16 animate-pulse" /></div>;

function Private() {
  const { state } = useAuth();
  const { pathname, search } = useLocation();
  if (state === 'loading') return <Splash />;
  if (state === 'offline') return <main className="mx-auto max-w-lg px-4 pt-[15dvh]"><OfflineNotice /></main>;
  if (state === 'signed-out') return <Navigate to={`/login${pathname === '/' ? '' : `?next=${encodeURIComponent(pathname + search)}`}`} replace />;
  return <Outlet />;
}
/** Supabase sends people back with tokens in the hash. A recovery link may land on any page. */
function Public() {
  const { state } = useAuth();
  const { hash, pathname, search } = useLocation();
  if (hash.includes('type=recovery') && pathname !== '/reset-password') return <Navigate to={`/reset-password${hash}`} replace />;
  if (state === 'loading') return <Splash />;
  if (state === 'signed-in' && pathname !== '/reset-password') {
    const next = new URLSearchParams(search).get('next');
    return <Navigate to={next?.startsWith('/') && !next.startsWith('//') ? next : '/trips'} replace />;
  }
  return <Outlet />;
}
const NotFound = () => (
  <div className="py-16 text-center">
    <h1 className="text-2xl">This page does not exist</h1>
    <p className="mt-2 text-muted">The link may be old, or you may have left the trip.</p>
    <Button asChild className="mt-5"><Link to="/trips">Go to my trips</Link></Button>
  </div>
);

export function App() {
  return (
    <Suspense fallback={<Splash />}>
      <Routes>
        <Route element={<Public />}>
          <Route path="/login" element={<Login />} />
          <Route path="/register" element={<Register />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/reset-password" element={<ResetPassword />} />
        </Route>
        <Route element={<Private />}>
          <Route element={<Layout fallback={<div className="space-y-4"><Skeleton className="h-10 w-56" /><Skeleton className="h-64" /></div>} />}>
            <Route path="/" element={<Navigate to="/trips" replace />} />
            <Route path="/trips" element={<Trips />} />
            <Route path="/invitations/:token" element={<Invite />} />
            <Route path="/converter" element={<Converter />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="/trips/:tripId">
              <Route index element={<Navigate to="dashboard" replace />} />
              <Route path="dashboard" element={<Dashboard />} />
              <Route path="budget" element={<Budget />} />
              <Route path="expenses" element={<Expenses />} />
              <Route path="expenses/new" element={<ExpenseEditor key="new" />} />
              <Route path="expenses/:expenseId" element={<ExpenseView />} />
              <Route path="expenses/:expenseId/edit" element={<ExpenseEditor key="edit" />} />
              <Route path="converter" element={<Converter />} />
              <Route path="split" element={<Split />} />
              <Route path="settlements" element={<Settlements />} />
              <Route path="wallet" element={<Wallets />} />
              <Route path="shopping" element={<Shopping />} />
              <Route path="transport" element={<Transport />} />
              <Route path="transport/new" element={<ExpenseEditor key="transport" />} />
              <Route path="reports" element={<Reports />} />
              <Route path="members" element={<Members />} />
              <Route path="settings" element={<Settings />} />
            </Route>
            <Route path="*" element={<NotFound />} />
          </Route>
        </Route>
      </Routes>
    </Suspense>
  );
}
