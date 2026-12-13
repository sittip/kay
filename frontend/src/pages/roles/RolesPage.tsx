// File: frontend/src/pages/roles/RolesPage.tsx
// Roles & permissions. System roles (bootstrap) can be edited but not deleted; Super Admins (role.manage)
// can create custom roles with their own warehouse scope and permissions, and delete unused ones.
import { zodResolver } from '@hookform/resolvers/zod';
import { Lock, Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { isApiError, type Schemas } from '@/api/client';
import { useCreateRole, useDeleteRole, usePermissionCatalog, useRoles, useUpdateRole } from '@/api/hooks';
import { useAuth } from '@/auth/AuthProvider';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Alert, PageHeader, Skeleton } from '@/components/ui/feedback';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { FormField } from '@/components/ui/label';
import { useI18n } from '@/i18n/I18nProvider';
import type { MessageKey } from '@/i18n/messages';
import { permissionGroupLabel, permissionLabel } from '@/i18n/permissions';
import { cn } from '@/lib/utils';
import { toastError } from '@/lib/errors';

type Scope = Schemas['RoleDto']['warehouseScope'];
const SCOPES: Scope[] = ['ALL', 'VIEW_ALL', 'ASSIGNED'];
export const ROLE_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,49}$/;

interface Draft {
  name: string;
  nameTh: string;
  description: string;
  warehouseScope: Scope;
  permissions: Set<string>;
}

const toDraft = (r: Schemas['RoleDto']): Draft => ({
  name: r.name,
  nameTh: r.nameTh ?? '',
  description: r.description ?? '',
  warehouseScope: r.warehouseScope,
  permissions: new Set(r.permissions),
});

function RoleEditor({
  role,
  catalog,
  canManage,
  onDeleted,
}: {
  role: Schemas['RoleDto'];
  catalog: Schemas['PermissionInfoDto'][];
  canManage: boolean;
  onDeleted: () => void;
}) {
  const { t, locale, pick } = useI18n();
  const update = useUpdateRole();
  const remove = useDeleteRole();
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
  const nameValid = draft.name.trim().length >= 2;
  const dirty =
    draft.name !== original.name ||
    draft.nameTh !== original.nameTh ||
    draft.description !== original.description ||
    draft.warehouseScope !== original.warehouseScope ||
    sortedPerms(draft.permissions) !== sortedPerms(original.permissions);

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
          ...(role.isSystem ? {} : { name: draft.name.trim(), warehouseScope: draft.warehouseScope }),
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

  const onDelete = async () => {
    if (!window.confirm(t('roles.confirmDelete', { name: pick(role.name, role.nameTh) }))) return;
    try {
      await remove.mutateAsync({ id: role.id, version: role.version });
      toast.success(t('roles.deleted'));
      onDeleted();
    } catch (err) {
      if (isApiError(err, 'ROLE_IN_USE')) toast.error(t('roles.inUse'));
      else if (isApiError(err, 'PRECONDITION_FAILED')) toast.warning(t('common.conflict'));
      else toastError(err, (id) => t('common.requestId', { id }));
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          {pick(role.name, role.nameTh)}
          <Badge variant="outline">{role.code}</Badge>
          <Badge variant={role.isSystem ? 'outline' : 'default'}>{role.isSystem ? t('roles.system') : t('roles.custom')}</Badge>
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
            <Input
              id="role-name"
              value={draft.name}
              disabled={role.isSystem || !canManage}
              aria-invalid={!nameValid}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </FormField>
          <FormField id="role-nameTh" label={t('roles.nameTh')}>
            <Input id="role-nameTh" value={draft.nameTh} disabled={!canManage} onChange={(e) => setDraft({ ...draft, nameTh: e.target.value })} />
          </FormField>
          <FormField id="role-scope" label={t('roles.scope')} hint={role.isSystem ? t('roles.systemScopeLocked') : undefined}>
            <Select
              id="role-scope"
              value={draft.warehouseScope}
              disabled={role.isSystem || !canManage}
              onChange={(e) => setDraft({ ...draft, warehouseScope: e.target.value as Scope })}
            >
              {SCOPES.map((s) => (
                <option key={s} value={s}>
                  {t(`profile.scope.${s}` as MessageKey)}
                </option>
              ))}
            </Select>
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
          {!role.isSystem && (
            <Button variant="outline" className="mr-auto text-destructive" disabled={remove.isPending || role.userCount > 0} title={role.userCount > 0 ? t('roles.inUse') : undefined} onClick={() => void onDelete()}>
              <Trash2 className="size-4" />
              {t('roles.delete')}
            </Button>
          )}
          <Button variant="outline" disabled={!dirty || update.isPending} onClick={() => setDraft(toDraft(role))}>
            {t('common.cancel')}
          </Button>
          <Button disabled={!dirty || !nameValid || update.isPending} onClick={() => void onSave()}>
            {update.isPending ? t('common.saving') : t('common.save')}
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}

function NewRoleDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (open: boolean) => void; onCreated: (id: string) => void }) {
  const { t } = useI18n();
  const create = useCreateRole();
  const schema = useMemo(
    () =>
      z.object({
        code: z
          .string()
          .trim()
          .transform((v) => v.toUpperCase())
          .pipe(z.string().regex(ROLE_CODE_PATTERN, t('roles.codeHint'))),
        name: z.string().trim().min(2, t('validation.required')).max(100),
        nameTh: z.string().trim().max(100),
        warehouseScope: z.enum(['ALL', 'VIEW_ALL', 'ASSIGNED']),
      }),
    [t],
  );
  const form = useForm<z.input<typeof schema>, unknown, z.output<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { code: '', name: '', nameTh: '', warehouseScope: 'ASSIGNED' },
  });
  const { register, formState, reset, setError } = form;
  useEffect(() => {
    if (open) reset();
  }, [open, reset]);

  const onSubmit = form.handleSubmit(async (v) => {
    try {
      // Starts without permissions: they are ticked in the editor afterwards (least privilege).
      const role = await create.mutateAsync({ code: v.code, name: v.name, nameTh: v.nameTh || null, warehouseScope: v.warehouseScope, permissions: [] });
      toast.success(t('roles.created'));
      onCreated(role.id);
      onOpenChange(false);
    } catch (err) {
      if (isApiError(err, 'ROLE_CODE_TAKEN')) setError('code', { message: (err as Error).message });
      else toastError(err, (id) => t('common.requestId', { id }));
    }
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('roles.new')} description={t('roles.newDescription')} closeLabel={t('common.close')} className="max-w-lg">
        <form className="space-y-4" onSubmit={(e) => void onSubmit(e)} noValidate>
          <FormField id="new-role-code" label={t('roles.code')} hint={t('roles.codeHint')} error={formState.errors.code?.message} required>
            <Input id="new-role-code" className="font-mono uppercase" autoComplete="off" aria-invalid={!!formState.errors.code} {...register('code')} />
          </FormField>
          <FormField id="new-role-name" label={t('roles.name')} error={formState.errors.name?.message} required>
            <Input id="new-role-name" aria-invalid={!!formState.errors.name} {...register('name')} />
          </FormField>
          <FormField id="new-role-nameTh" label={t('roles.nameTh')} error={formState.errors.nameTh?.message}>
            <Input id="new-role-nameTh" {...register('nameTh')} />
          </FormField>
          <FormField id="new-role-scope" label={t('roles.scope')} required>
            <Select id="new-role-scope" {...register('warehouseScope')}>
              {SCOPES.map((s) => (
                <option key={s} value={s}>
                  {t(`profile.scope.${s}` as MessageKey)}
                </option>
              ))}
            </Select>
          </FormField>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={create.isPending}>
              {create.isPending ? t('common.saving') : t('common.save')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function RolesPage() {
  const { t, pick } = useI18n();
  const { can } = useAuth();
  const roles = useRoles();
  const catalog = usePermissionCatalog();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const selected = roles.data?.find((r) => r.id === selectedId) ?? roles.data?.[0];
  const canManage = can('role.manage');

  return (
    <>
      <PageHeader
        title={t('roles.title')}
        description={t('roles.subtitle')}
        actions={
          canManage ? (
            <Button onClick={() => setCreating(true)}>
              <Plus className="size-4" />
              {t('roles.new')}
            </Button>
          ) : undefined
        }
      />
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
                <p className="font-medium">
                  {pick(r.name, r.nameTh)}
                  {!r.isSystem && <span className="ml-2 text-xs font-normal text-navy-600">({t('roles.custom')})</span>}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t('roles.users', { count: r.userCount })} · {t(`profile.scope.${r.warehouseScope}` as MessageKey)}
                </p>
              </button>
            ))}
          </nav>
          {selected && catalog.data && (
            <RoleEditor key={selected.id} role={selected} catalog={catalog.data} canManage={canManage} onDeleted={() => setSelectedId(null)} />
          )}
        </div>
      )}
      {canManage && <NewRoleDialog open={creating} onOpenChange={setCreating} onCreated={setSelectedId} />}
    </>
  );
}
