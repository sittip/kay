// File: frontend/src/pages/warehouses/WarehousesPage.tsx
// /warehouses — warehouses the user can see, with location and stock statistics.
import { Building2, MapPin, Pencil, Plus, Power, PowerOff, User } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { isApiError } from '@/api/client';
import { useSetWarehouseStatus, useWarehouseList, type Warehouse } from '@/api/warehouses';
import { useAuth } from '@/auth/AuthProvider';
import { ScanButton } from '@/components/qr/ScanButton';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, PageHeader, Skeleton } from '@/components/ui/feedback';
import { Checkbox } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useI18n } from '@/i18n/I18nProvider';
import { toastError } from '@/lib/errors';
import { formatMoney } from '@/lib/number';
import { cn } from '@/lib/utils';
import { WarehouseDialog } from './WarehouseDialog';

export function WarehousesPage() {
  const { t } = useI18n();
  const { can } = useAuth();
  const canManage = can('warehouse.manage');
  const [showInactive, setShowInactive] = useState(false);
  const list = useWarehouseList(canManage && showInactive);
  const [dialog, setDialog] = useState<{ open: boolean; editing?: Warehouse }>({ open: false });

  return (
    <>
      <PageHeader
        title={t('warehouses.title')}
        description={t('warehouses.subtitle')}
        actions={
          <>
            <ScanButton />
            {canManage && (
              <Button onClick={() => setDialog({ open: true })}>
                <Plus />
                {t('warehouse.create')}
              </Button>
            )}
          </>
        }
      />
      {canManage && (
        <div className="mb-4 flex items-center gap-2">
          <Checkbox id="wh-inactive" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
          <Label htmlFor="wh-inactive">{t('common.showInactive')}</Label>
        </div>
      )}

      {list.isPending ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-56" />
          ))}
        </div>
      ) : list.error ? (
        <Alert variant="error">{(list.error as Error).message}</Alert>
      ) : list.data.length === 0 ? (
        <Alert>{t('warehouses.empty')}</Alert>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {list.data.map((w) => (
            <WarehouseCard key={w.id} warehouse={w} canManage={canManage} onEdit={() => setDialog({ open: true, editing: w })} />
          ))}
        </div>
      )}
      <WarehouseDialog open={dialog.open} onOpenChange={(open) => setDialog((d) => ({ ...d, open }))} editing={dialog.editing} />
    </>
  );
}

function WarehouseCard({ warehouse: w, canManage, onEdit }: { warehouse: Warehouse; canManage: boolean; onEdit: () => void }) {
  const { t, pick, locale } = useI18n();
  const status = useSetWarehouseStatus();
  const toggle = async () => {
    try {
      await status.mutateAsync({ id: w.id, version: w.version, isActive: !w.isActive });
      toast.success(t('common.statusChanged'));
    } catch (err) {
      if (isApiError(err, 'PRECONDITION_FAILED')) toast.warning(t('common.conflict'));
      else toastError(err, (id) => t('common.requestId', { id }));
    }
  };
  // Deactivation is refused while stock remains: say so up front.
  const hasStock = w.totalValue !== '0' || w.productCount > 0;

  return (
    <Card className={cn('flex flex-col', !w.isActive && 'opacity-70')} data-testid={`warehouse-${w.code}`}>
      <CardHeader>
        <div className="flex items-start justify-between gap-2">
          <div>
            <CardTitle>
              <Link to={`/warehouses/${w.id}`} className="hover:underline">
                {pick(w.name, w.nameTh)}
              </Link>
            </CardTitle>
            <p className="font-mono text-xs text-muted-foreground">{w.code}</p>
          </div>
          {w.isActive ? <Badge variant="success">{t('common.active')}</Badge> : <Badge variant="muted">{t('common.inactive')}</Badge>}
        </div>
      </CardHeader>
      <CardContent className="flex-1 space-y-3 text-sm">
        <p className="flex items-center gap-2 text-muted-foreground">
          <Building2 className="size-4" />
          {w.branchName ?? w.branchCode}
        </p>
        <p className="flex items-center gap-2 text-muted-foreground">
          <User className="size-4" />
          {w.manager?.fullName ?? t('common.none')}
        </p>
        <dl className="grid grid-cols-3 gap-2 rounded-md bg-muted/50 p-3 text-center">
          <Stat label={t('warehouse.slots')} value={w.slotCount.toLocaleString(locale === 'th' ? 'th-TH' : 'en-US')} />
          <Stat label={t('warehouse.products')} value={w.productCount.toLocaleString(locale === 'th' ? 'th-TH' : 'en-US')} />
          <Stat label={t('warehouse.value')} value={formatMoney(w.totalValue, locale)} />
        </dl>
        {!w.canOperate && <p className="text-xs text-muted-foreground">{t('common.readOnly')}</p>}
      </CardContent>
      <CardFooter className="justify-between">
        <Button asChild variant="secondary" size="sm">
          <Link to={`/warehouses/${w.id}`}>
            <MapPin />
            {t('warehouse.locations')}
          </Link>
        </Button>
        {canManage && (
          <div className="flex gap-1">
            <Button variant="ghost" size="sm" onClick={onEdit} aria-label={`${t('common.edit')} ${w.code}`}>
              <Pencil />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void toggle()}
              disabled={status.isPending || (w.isActive && hasStock)}
              title={w.isActive && hasStock ? t('warehouse.deactivateHint') : undefined}
              aria-label={`${w.isActive ? t('common.deactivate') : t('common.activate')} ${w.code}`}
            >
              {w.isActive ? <PowerOff /> : <Power />}
            </Button>
          </div>
        )}
      </CardFooter>
    </Card>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-semibold text-navy-900">{value}</dd>
    </div>
  );
}
