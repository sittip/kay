// File: frontend/src/pages/users/WarehouseAccessEditor.tsx
// Grants per warehouse: view / operate / adjust / custodian. Adjust implies operate; operate implies view.
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { isApiError, type Schemas } from '@/api/client';
import { useReplaceWarehouseAccess, useWarehouses } from '@/api/hooks';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, Skeleton } from '@/components/ui/feedback';
import { Checkbox } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useI18n } from '@/i18n/I18nProvider';
import { toastError } from '@/lib/errors';

export interface Grant {
  enabled: boolean;
  canOperate: boolean;
  canAdjust: boolean;
  isCustodian: boolean;
}

const NONE: Grant = { enabled: false, canOperate: false, canAdjust: false, isCustodian: false };

/** Applies one checkbox change and keeps the flags consistent. */
export function toggleGrant(grant: Grant, flag: keyof Grant, value: boolean): Grant {
  const next = { ...grant, [flag]: value };
  if (flag === 'enabled' && !value) return { ...NONE };
  if (flag === 'canAdjust' && value) next.canOperate = true;
  if (flag === 'canOperate' && !value) next.canAdjust = false;
  if (value) next.enabled = true;
  return next;
}

export function grantsFromUser(access: Schemas['WarehouseAccessDto'][]): Record<string, Grant> {
  return Object.fromEntries(access.map((a) => [a.warehouseId, { enabled: true, canOperate: a.canOperate, canAdjust: a.canAdjust, isCustodian: a.isCustodian }]));
}

export function grantsToItems(grants: Record<string, Grant>): Schemas['WarehouseAccessItemDto'][] {
  return Object.entries(grants)
    .filter(([, g]) => g.enabled)
    .map(([warehouseId, g]) => ({ warehouseId, canOperate: g.canOperate, canAdjust: g.canAdjust, isCustodian: g.isCustodian }));
}

export function WarehouseAccessEditor({ user, canManage, scopeLabel, onConflict }: {
  user: Schemas['UserDetailDto'];
  canManage: boolean;
  scopeLabel: string | null;
  onConflict: () => void;
}) {
  const { t, pick } = useI18n();
  const warehouses = useWarehouses(true);
  const save = useReplaceWarehouseAccess(user.id);
  const initial = useMemo(() => grantsFromUser(user.warehouseAccess), [user.warehouseAccess]);
  const [grants, setGrants] = useState(initial);
  useEffect(() => setGrants(initial), [initial]);
  const dirty = JSON.stringify(grantsToItems(grants)) !== JSON.stringify(grantsToItems(initial));

  const set = (warehouseId: string, flag: keyof Grant, value: boolean) =>
    setGrants((prev) => ({ ...prev, [warehouseId]: toggleGrant(prev[warehouseId] ?? NONE, flag, value) }));

  const onSave = async () => {
    try {
      await save.mutateAsync({ items: grantsToItems(grants), version: user.version });
      toast.success(t('users.accessSaved'));
    } catch (err) {
      if (isApiError(err, 'PRECONDITION_FAILED')) {
        toast.warning(t('common.conflict'));
        onConflict();
      } else {
        toastError(err, (id) => t('common.requestId', { id }));
      }
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('users.warehouseAccess')}</CardTitle>
        <CardDescription>{t('users.warehouseAccessHint')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {scopeLabel && <Alert>{t('users.warehouseScopeNote', { role: pick(user.role.name, user.role.nameTh), scope: scopeLabel })}</Alert>}
        {warehouses.isPending ? (
          <Skeleton className="h-24" />
        ) : (
          <Table data-testid="warehouse-access">
            <TableHeader>
              <TableRow>
                <TableHead>{t('access.warehouse')}</TableHead>
                <TableHead className="text-center">{t('access.view')}</TableHead>
                <TableHead className="text-center">{t('access.operate')}</TableHead>
                <TableHead className="text-center">{t('access.adjust')}</TableHead>
                <TableHead className="text-center">{t('access.custodian')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {warehouses.data?.map((w) => {
                const g = grants[w.id] ?? NONE;
                const name = pick(w.name, w.nameTh);
                const box = (flag: keyof Grant, label: string) => (
                  <TableCell className="text-center">
                    <Checkbox aria-label={`${label} ${w.code}`} checked={g[flag]} disabled={!canManage} onChange={(e) => set(w.id, flag, e.target.checked)} />
                  </TableCell>
                );
                return (
                  <TableRow key={w.id}>
                    <TableCell>
                      <span className="font-medium">{w.code}</span> <span className="text-muted-foreground">{name}</span>
                      {!w.isActive && (
                        <Badge variant="muted" className="ml-2">
                          {t('common.inactive')}
                        </Badge>
                      )}
                    </TableCell>
                    {box('enabled', t('access.view'))}
                    {box('canOperate', t('access.operate'))}
                    {box('canAdjust', t('access.adjust'))}
                    {box('isCustodian', t('access.custodian'))}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
      {canManage && (
        <CardFooter>
          <Button variant="outline" disabled={!dirty || save.isPending} onClick={() => setGrants(initial)}>
            {t('common.cancel')}
          </Button>
          <Button disabled={!dirty || save.isPending} onClick={() => void onSave()}>
            {save.isPending ? t('common.saving') : t('common.save')}
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}
