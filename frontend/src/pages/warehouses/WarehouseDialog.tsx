// File: frontend/src/pages/warehouses/WarehouseDialog.tsx
// Create / edit a warehouse. The code is fixed once created (location QR labels contain it).
import { zodResolver } from '@hookform/resolvers/zod';
import { useEffect, useMemo } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { useUsers } from '@/api/hooks';
import { useSaveWarehouse, type Warehouse } from '@/api/warehouses';
import { useAuth } from '@/auth/AuthProvider';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select, Textarea } from '@/components/ui/input';
import { FormField } from '@/components/ui/label';
import { useI18n, type I18n } from '@/i18n/I18nProvider';
import { applyFieldErrors, PHONE_PATTERN, toastError } from '@/lib/errors';
import { MASTER_CODE_PATTERN } from '../master-data/MasterDialogs';

const orNull = (v: string) => (v.trim() === '' ? null : v.trim());

export function warehouseSchema(t: I18n['t']) {
  const code = z.string().trim().min(1, t('validation.required')).max(30).regex(MASTER_CODE_PATTERN, t('validation.code'));
  return z.object({
    code,
    name: z.string().trim().min(1, t('validation.required')).max(200),
    nameTh: z.string().trim().max(200),
    branchCode: code,
    branchName: z.string().trim().max(200),
    address: z.string().trim().max(1000),
    phone: z.string().trim().max(50).regex(PHONE_PATTERN, t('validation.phone')),
    managerId: z.string(),
  });
}
const FIELDS = ['code', 'name', 'nameTh', 'branchCode', 'branchName', 'address', 'phone', 'managerId'] as const;

export function WarehouseDialog({ open, onOpenChange, editing }: { open: boolean; onOpenChange: (open: boolean) => void; editing?: Warehouse }) {
  const { t } = useI18n();
  const { can } = useAuth();
  const save = useSaveWarehouse();
  // Picking a manager needs the user list; without user.read the current manager is kept.
  const canPickManager = can('user.read');
  const users = useUsers({ page: 1, pageSize: 100, isActive: true, sort: 'fullName:asc' });
  const schema = useMemo(() => warehouseSchema(t), [t]);
  const defaults = useMemo(
    () => ({
      code: editing?.code ?? '',
      name: editing?.name ?? '',
      nameTh: editing?.nameTh ?? '',
      branchCode: editing?.branchCode ?? '',
      branchName: editing?.branchName ?? '',
      address: editing?.address ?? '',
      phone: editing?.phone ?? '',
      managerId: editing?.manager?.id ?? '',
    }),
    [editing],
  );
  const form = useForm({ resolver: zodResolver(schema), defaultValues: defaults });
  const { register, formState, reset, handleSubmit, setError } = form;
  useEffect(() => {
    if (open) reset(defaults);
  }, [open, defaults, reset]);

  const managers = useMemo(() => {
    const list = canPickManager ? (users.data?.data ?? []).map((u) => ({ id: u.id, label: u.fullName })) : [];
    if (editing?.manager && !list.some((u) => u.id === editing.manager!.id)) list.unshift({ id: editing.manager.id, label: editing.manager.fullName });
    return list;
  }, [canPickManager, users.data, editing]);

  const onSubmit = handleSubmit(async (v) => {
    try {
      await save.mutateAsync({
        id: editing?.id,
        version: editing?.version,
        body: {
          code: v.code.toUpperCase(),
          name: v.name,
          nameTh: orNull(v.nameTh),
          branchCode: v.branchCode.toUpperCase(),
          branchName: orNull(v.branchName),
          address: orNull(v.address),
          phone: orNull(v.phone),
          managerId: orNull(v.managerId),
        },
      });
      toast.success(t('common.saved'));
      onOpenChange(false);
    } catch (err) {
      if (!applyFieldErrors(err, setError, FIELDS)) toastError(err, (id) => t('common.requestId', { id }));
    }
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={editing ? t('warehouse.edit') : t('warehouse.create')} closeLabel={t('common.close')} className="max-w-xl">
        <form onSubmit={onSubmit} noValidate className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="wh-code" label={t('common.code')} error={formState.errors.code?.message} hint={editing ? t('warehouse.codeLocked') : undefined} required>
              <Input id="wh-code" className="font-mono uppercase" autoComplete="off" disabled={!!editing} aria-invalid={!!formState.errors.code} {...register('code')} />
            </FormField>
            <FormField id="wh-branchCode" label={t('warehouse.branchCode')} error={formState.errors.branchCode?.message} required>
              <Input id="wh-branchCode" className="font-mono uppercase" autoComplete="off" aria-invalid={!!formState.errors.branchCode} {...register('branchCode')} />
            </FormField>
            <FormField id="wh-name" label={t('common.nameEn')} error={formState.errors.name?.message} required>
              <Input id="wh-name" aria-invalid={!!formState.errors.name} {...register('name')} />
            </FormField>
            <FormField id="wh-nameTh" label={t('common.nameTh')} error={formState.errors.nameTh?.message}>
              <Input id="wh-nameTh" {...register('nameTh')} />
            </FormField>
            <FormField id="wh-branchName" label={t('warehouse.branchName')} error={formState.errors.branchName?.message}>
              <Input id="wh-branchName" {...register('branchName')} />
            </FormField>
            <FormField id="wh-phone" label={t('common.phone')} error={formState.errors.phone?.message}>
              <Input id="wh-phone" type="tel" aria-invalid={!!formState.errors.phone} {...register('phone')} />
            </FormField>
            <FormField id="wh-manager" label={t('warehouse.manager')} error={formState.errors.managerId?.message} className="sm:col-span-2">
              <Select id="wh-manager" disabled={!canPickManager} aria-invalid={!!formState.errors.managerId} {...register('managerId')}>
                <option value="">{t('common.noneOption')}</option>
                {managers.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.label}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField id="wh-address" label={t('common.address')} error={formState.errors.address?.message} className="sm:col-span-2">
              <Textarea id="wh-address" rows={2} {...register('address')} />
            </FormField>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={formState.isSubmitting}>
              {formState.isSubmitting ? t('common.saving') : editing ? t('common.save') : t('common.create')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
