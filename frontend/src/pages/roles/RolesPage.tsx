// File: frontend/src/pages/roles/RolesPage.tsx
import { Lock } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { isApiError, type Schemas } from '@/api/client';
import { usePermissionCatalog, useRoles, useUpdateRole } from '@/api/hooks';
import { useAuth } from '@/auth/AuthProvider';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, PageHeader, Skeleton } from '@/components/ui/feedback';
import { Checkbox, Input, Textarea } from '@/components/ui/input';
import { FormField } from '@/components/ui/label';
import { useI18n } from '@/i18n/I18nProvider';
import type { MessageKey } from '@/i18n/messages';
import { permissionGroupLabel, permissionLabel } from '@/i18n/permissions';
import { cn } from '@/lib/utils';
import { toastError } from '@/lib/errors';

interface Draft {
  nameTh: string;
  description: string;
  permissions: Set<string>;
}

const toDraft = (r: Schemas['RoleDto']): Draft => ({ nameTh: r.nameTh ?? '', description: r.description ?? '', permissions: new Set(r.permissions) });

function RoleEditor({ role, catalog, canManage }: { role: Schemas['RoleDto']; catalog: Schemas['PermissionInfoDto'][]; canManage: boolean }) {
  const { t, locale, pick } = useI18n();
  const update = useUpdateRole();
  const [draft, setDraft] = useState(() => toDraft(role));
  useEffect(() => setDraft(toDraft(role)), [role]);
  const locked = role.code === 'SUPER_ADMIN';
  const editable = canManage && !locked;

  const groups = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const p of catalog) map.set(p.group, [...(map.get(p.group) ?? []), p.code]);
    return [...map.entries()];
  }, [catalog]);

  const original = toDraft(role);
  const sortedPerms = (s: Set<string>) => [...s].sort().join(',');
  const dirty =
    draft.nameTh !== original.nameTh || draft.description !== original.description || sortedPerms(draft.permissions) !== sortedPerms(original.permissions);

  const toggle = (code: string, on: boolean) =>
    setDraft((d) => {
      const permissions = new Set(d.permissions);
      if (on) permissions.add(code);
      else permissions.delete(code);
      return { ...d, permissions };
    });

  const onSave = async () => {
    try {
      await update.mutateAsync({
        id: role.id,
        version: role.version,
        body: {
          nameTh: draft.nameTh.trim() || null,
          description: draft.description.trim() || null,
          ...(locked ? {} : { permissions: catalog.map((p) => p.code).filter((c) => draft.permissions.has(c)) }),
        },
      });
      toast.success(t('common.saved'));
    } catch (err) {
      if (isApiError(err, 'PRECONDITION_FAILED')) toast.warning(t('common.conflict'));
      else toastError(err, (id) => t('common.requestId', { id }));
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {pick(role.name, role.nameTh)}
          <Badge variant="outline">{role.code}</Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        {locked && (
          <Alert>
            <span className="inline-flex items-center gap-1">
              <Lock className="size-3" />
              {t('roles.superAdminLocked')}
            </span>
          </Alert>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField id="role-name" label={t('roles.name')} hint={role.isSystem ? t('roles.systemNameLocked') : undefined}>
            <Input id="role-name" value={role.name} disabled />
          </FormField>
          <FormField id="role-nameTh" label={t('roles.nameTh')}>
            <Input id="role-nameTh" value={draft.nameTh} disabled={!canManage} onChange={(e) => setDraft({ ...draft, nameTh: e.target.value })} />
          </FormField>
          <FormField id="role-description" label={t('roles.description')} className="sm:col-span-2">
            <Textarea id="role-description" value={draft.description} disabled={!canManage} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
          </FormField>
        </div>
        <div>
          <h3 className="mb-3 text-sm font-semibold">{t('roles.permissions')}</h3>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {groups.map(([group, codes]) => (
              <fieldset key={group} className="rounded-md border p-3">
                <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-navy-700">{permissionGroupLabel(group, locale)}</legend>
                <div className="space-y-1.5">
                  {codes.map((code) => (
                    <label key={code} className="flex items-start gap-2 text-sm">
                      <Checkbox className="mt-1" checked={draft.permissions.has(code)} disabled={!editable} onChange={(e) => toggle(code, e.target.checked)} />
                      <span>
                        {permissionLabel(code, locale)}
                        <span className="block font-mono text-[11px] text-muted-foreground">{code}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
          </div>
        </div>
      </CardContent>
      {canManage && (
        <CardFooter>
          <Button variant="outline" disabled={!dirty || update.isPending} onClick={() => setDraft(toDraft(role))}>
            {t('common.cancel')}
          </Button>
          <Button disabled={!dirty || update.isPending} onClick={() => void onSave()}>
            {update.isPending ? t('common.saving') : t('common.save')}
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}

export function RolesPage() {
  const { t, pick } = useI18n();
  const { can } = useAuth();
  const roles = useRoles();
  const catalog = usePermissionCatalog();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = roles.data?.find((r) => r.id === selectedId) ?? roles.data?.[0];

  return (
    <>
      <PageHeader title={t('roles.title')} description={t('roles.subtitle')} />
      {roles.isPending || catalog.isPending ? (
        <Skeleton className="h-64" />
      ) : roles.error || catalog.error ? (
        <Alert variant="error">{((roles.error ?? catalog.error) as Error).message}</Alert>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[18rem_1fr]">
          <nav aria-label={t('roles.title')} className="space-y-2">
            {roles.data?.map((r) => (
              <button
                key={r.id}
                onClick={() => setSelectedId(r.id)}
                className={cn(
                  'w-full rounded-md border bg-card p-3 text-left transition-colors hover:border-navy-300',
                  selected?.id === r.id && 'border-navy-600 ring-1 ring-navy-600',
                )}
              >
                <p className="font-medium">{pick(r.name, r.nameTh)}</p>
                <p className="text-xs text-muted-foreground">
                  {t('roles.users', { count: r.userCount })} · {r.warehouseScope ? t(`profile.scope.${r.warehouseScope}` as MessageKey) : ''}
                </p>
              </button>
            ))}
          </nav>
          {selected && catalog.data && <RoleEditor key={selected.id} role={selected} catalog={catalog.data} canManage={can('role.manage')} />}
        </div>
      )}
    </>
  );
}
