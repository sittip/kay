// File: frontend/src/pages/SimplePages.tsx
// Dashboard placeholder, "under development" and 404 pages.
import { Construction, SearchX, Warehouse } from 'lucide-react';
import { Link } from 'react-router';
import { useAuth } from '@/auth/AuthProvider';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/feedback';
import { useI18n } from '@/i18n/I18nProvider';

export function DashboardPage() {
  const { me } = useAuth();
  const { t, pick } = useI18n();
  if (!me) return null;
  return (
    <>
      <PageHeader title={t('dashboard.welcome', { name: pick(me.fullName, me.fullNameTh) })} description={t('dashboard.subtitle')} />
      <Card>
        <CardHeader>
          <CardTitle>{t('dashboard.myWarehouses')}</CardTitle>
        </CardHeader>
        <CardContent>
          {me.warehouses.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('dashboard.noWarehouses')}</p>
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" data-testid="my-warehouses">
              {me.warehouses.map((w) => (
                <li key={w.id} className="flex items-start gap-3 rounded-md border p-3">
                  <Warehouse className="mt-0.5 size-5 text-navy-600" />
                  <div className="min-w-0 space-y-1">
                    <p className="font-medium">{pick(w.name, w.nameTh)}</p>
                    <p className="text-xs text-muted-foreground">
                      {w.code} · {w.branchCode}
                    </p>
                    <div className="flex flex-wrap gap-1">
                      <Badge variant="muted">{t('access.view')}</Badge>
                      {w.canOperate && <Badge>{t('access.operate')}</Badge>}
                      {w.canAdjust && <Badge>{t('access.adjust')}</Badge>}
                      {w.isCustodian && <Badge variant="success">{t('access.custodian')}</Badge>}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </>
  );
}

export function ComingSoonPage({ phase }: { phase: number }) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col items-center gap-3 py-20 text-center">
      <Construction className="size-12 text-navy-500" />
      <h1 className="text-xl font-semibold text-navy-900">{t('comingSoon.title')}</h1>
      <p className="text-sm text-muted-foreground">{t('comingSoon.body', { phase })}</p>
    </div>
  );
}

export function NotFoundPage() {
  const { t } = useI18n();
  return (
    <div className="flex flex-col items-center gap-3 py-20 text-center">
      <SearchX className="size-12 text-navy-500" />
      <h1 className="text-xl font-semibold text-navy-900">{t('notFound.title')}</h1>
      <Button asChild variant="outline">
        <Link to="/">{t('nav.dashboard')}</Link>
      </Button>
    </div>
  );
}
