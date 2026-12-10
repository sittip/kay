// File: frontend/src/auth/guards.tsx
// Route guards. The API enforces every permission again; these only shape the UI.
import { ShieldAlert, UserX } from 'lucide-react';
import type { ReactNode } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Spinner } from '@/components/ui/feedback';
import { useI18n } from '@/i18n/I18nProvider';
import { useAuth } from './AuthProvider';

function FullPage({ children }: { children: ReactNode }) {
  return <div className="flex min-h-full items-center justify-center bg-background p-6">{children}</div>;
}

/** Signed-in users with an IAMS profile only; everyone else goes to /login or sees why not. */
export function RequireAuth() {
  const { state, signOut } = useAuth();
  const { t } = useI18n();
  const location = useLocation();

  if (state.status === 'loading') {
    return (
      <FullPage>
        <Spinner label={t('common.loading')} />
      </FullPage>
    );
  }
  if (state.status === 'signedOut') {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  }
  if (state.status === 'error') {
    const code = state.error.code;
    const [title, body] =
      code === 'USER_NOT_PROVISIONED'
        ? [t('auth.notProvisioned.title'), t('auth.notProvisioned.body')]
        : code === 'USER_INACTIVE'
          ? [t('auth.inactive.title'), t('auth.inactive.body')]
          : [t('auth.error.title'), state.error.message];
    return (
      <FullPage>
        <Card className="w-full max-w-md text-center">
          <CardHeader className="items-center">
            <UserX className="size-10 text-navy-600" />
            <CardTitle>{title}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">{body}</p>
            {state.error.requestId && <p className="text-xs text-muted-foreground">{t('common.requestId', { id: state.error.requestId })}</p>}
            <Button variant="outline" onClick={() => void signOut()}>
              {t('nav.signOut')}
            </Button>
          </CardContent>
        </Card>
      </FullPage>
    );
  }
  return <Outlet />;
}

export function Forbidden() {
  const { t } = useI18n();
  return (
    <div className="flex flex-col items-center gap-2 py-20 text-center">
      <ShieldAlert className="size-10 text-navy-500" />
      <h1 className="text-xl font-semibold text-navy-900">{t('forbidden.title')}</h1>
      <p className="text-sm text-muted-foreground">{t('forbidden.body')}</p>
    </div>
  );
}

/** Renders children only when the user holds at least one of the permissions. */
export function RequirePermission({ any, children }: { any: string[]; children: ReactNode }) {
  const { can } = useAuth();
  return can(...any) ? <>{children}</> : <Forbidden />;
}
