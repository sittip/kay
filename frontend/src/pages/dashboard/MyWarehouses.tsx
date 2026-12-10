// File: frontend/src/pages/dashboard/MyWarehouses.tsx
// The warehouses the signed-in user can access, with their access flags.
import { Warehouse } from 'lucide-react';
import { useAuth } from '@/auth/AuthProvider';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useI18n } from '@/i18n/I18nProvider';

export function MyWarehouses() {
  const { me } = useAuth();
  const { t, pick } = useI18n();
  if (!me) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('dashboard.myWarehouses')}</CardTitle>
      </CardHeader>
      <CardContent>
        {me.warehouses.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('dashboard.noWarehouses')}</p>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2" data-testid="my-warehouses">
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
  );
}
