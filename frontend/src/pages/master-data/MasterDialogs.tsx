// Create / edit dialogs for categories, units, suppliers and departments.
import { zodResolver } from '@hookform/resolvers/zod';
import { useEffect, useMemo } from 'react';
import { useForm, type FieldValues, type UseFormReturn } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { ITEM_TYPES, useSaveCategory, useSaveDepartment, useSaveSupplier, useSaveUnit } from '@/api/catalog';
import type { Schemas } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { FormField } from '@/components/ui/label';
import { useI18n, type I18n } from '@/i18n/I18nProvider';
import { applyFieldErrors, EMAIL_PATTERN, PHONE_PATTERN, toastError } from '@/lib/errors';
import { pathOptions, selfAndDescendants } from './tree';

/** Same rule as the API (it upper-cases before checking). */
export const MASTER_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const orNull = (v: string) => (v.trim() === '' ? null : v.trim());

function codeField(t: I18n['t']) {
  return z.string().trim().min(1, t('validation.required')).max(30).regex(MASTER_CODE_PATTERN, t('validation.code'));
}
function nameField(t: I18n['t'], max: number) {
  return z.string().trim().min(1, t('validation.required')).max(max);
}

interface DialogProps<T> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Row being edited; undefined = create. */
  editing?: T;
}

/** Dialog chrome + submit/cancel buttons shared by the four forms. */
function MasterDialog<V extends FieldValues>({
  open,
  onOpenChange,
  title,
  form,
  onSubmit,
  children,
  isEdit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  form: UseFormReturn<V>;
  onSubmit: (e?: React.BaseSyntheticEvent) => Promise<void>;
  children: React.ReactNode;
  isEdit: boolean;
}) {
  const { t } = useI18n();
  const submitting = form.formState.isSubmitting;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={title} closeLabel={t('common.close')} className="max-w-xl">
        <form onSubmit={onSubmit} noValidate className="space-y-4">
          {children}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? t('common.saving') : isEdit ? t('common.save') : t('common.create')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Wraps a save call: success toast + close, or field errors / toast. */
function useSubmit<V extends FieldValues>(form: UseFormReturn<V>, fields: readonly string[], onDone: () => void) {
  const { t } = useI18n();
  return async (save: () => Promise<unknown>) => {
    try {
      await save();
      toast.success(t('common.saved'));
      onDone();
    } catch (err) {
      if (!applyFieldErrors(err, form.setError, fields)) toastError(err, (id) => t('common.requestId', { id }));
    }
  };
}

// --- category ----------------------------------------------------------------------------------

type Category = Schemas['CategoryDto'];

export function categorySchema(t: I18n['t']) {
  return z.object({
    code: codeField(t),
    name: nameField(t, 200),
    nameTh: z.string().trim().max(200),
    itemType: z.enum(ITEM_TYPES as [Category['itemType'], ...Category['itemType'][]]),
    parentId: z.string(),
    description: z.string().trim().max(1000),
  });
}
const CATEGORY_FIELDS = ['code', 'name', 'nameTh', 'itemType', 'parentId', 'description'] as const;

export function CategoryDialog({
  open,
  onOpenChange,
  editing,
  parent,
  categories,
}: DialogProps<Category> & { parent?: Category; categories: Category[] }) {
  const { t, pick } = useI18n();
  const save = useSaveCategory();
  const schema = useMemo(() => categorySchema(t), [t]);
  const defaults = useMemo(
    () => ({
      code: editing?.code ?? '',
      name: editing?.name ?? '',
      nameTh: editing?.nameTh ?? '',
      itemType: editing?.itemType ?? parent?.itemType ?? ITEM_TYPES[0],
      parentId: editing?.parentId ?? parent?.id ?? '',
      description: editing?.description ?? '',
    }),
    [editing, parent],
  );
  const form = useForm({ resolver: zodResolver(schema), defaultValues: defaults });
  const { register, formState, reset, watch, setValue } = form;
  useEffect(() => {
    if (open) reset(defaults);
  }, [open, defaults, reset]);

  const parentId = watch('parentId');
  const selectedParent = categories.find((c) => c.id === parentId);
  // The item type follows the parent; a root's can change only while nothing depends on it.
  const itemTypeLocked = !!selectedParent || (!!editing && (editing.productCount > 0 || editing.childCount > 0));
  useEffect(() => {
    if (selectedParent) setValue('itemType', selectedParent.itemType);
  }, [selectedParent, setValue]);

  const excluded = useMemo(() => (editing ? selfAndDescendants(categories, editing.id) : new Set<string>()), [categories, editing]);
  const parents = useMemo(
    () =>
      pathOptions(
        categories.filter((c) => !excluded.has(c.id) && (c.isActive || c.id === defaults.parentId)),
        (c) => pick(c.name, c.nameTh),
      ).filter((o) => !editing || !itemTypeLockedByUse(editing) || o.item.itemType === editing.itemType),
    [categories, excluded, pick, editing, defaults.parentId],
  );

  const submit = useSubmit(form, CATEGORY_FIELDS, () => onOpenChange(false));
  const onSubmit = form.handleSubmit((v) =>
    submit(() =>
      save.mutateAsync({
        id: editing?.id,
        version: editing?.version,
        body: {
          code: v.code.toUpperCase(),
          name: v.name,
          nameTh: orNull(v.nameTh),
          // A child inherits the parent's type; the API checks they agree.
          itemType: v.parentId ? undefined : v.itemType,
          parentId: orNull(v.parentId),
          description: orNull(v.description),
        },
      }),
    ),
  );

  const title = editing ? t('category.edit') : parent ? t('category.addChild') : t('category.create');
  return (
    <MasterDialog open={open} onOpenChange={onOpenChange} title={title} form={form} onSubmit={onSubmit} isEdit={!!editing}>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id="cat-code" label={t('common.code')} error={formState.errors.code?.message} required>
          <Input id="cat-code" className="font-mono uppercase" autoComplete="off" aria-invalid={!!formState.errors.code} {...register('code')} />
        </FormField>
        <FormField
          id="cat-itemType"
          label={t('category.itemType')}
          error={formState.errors.itemType?.message}
          hint={selectedParent ? t('category.itemTypeInherited') : itemTypeLocked ? t('category.itemTypeLocked') : undefined}
          required
        >
          <Select id="cat-itemType" disabled={itemTypeLocked} aria-invalid={!!formState.errors.itemType} {...register('itemType')}>
            {ITEM_TYPES.map((it) => (
              <option key={it} value={it}>
                {t(`itemType.${it}`)}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField id="cat-name" label={t('common.nameEn')} error={formState.errors.name?.message} required>
          <Input id="cat-name" aria-invalid={!!formState.errors.name} {...register('name')} />
        </FormField>
        <FormField id="cat-nameTh" label={t('common.nameTh')} error={formState.errors.nameTh?.message}>
          <Input id="cat-nameTh" {...register('nameTh')} />
        </FormField>
        <FormField id="cat-parent" label={t('common.parent')} error={formState.errors.parentId?.message} className="sm:col-span-2">
          <Select id="cat-parent" aria-invalid={!!formState.errors.parentId} {...register('parentId')}>
            <option value="">{t('common.noneOption')}</option>
            {parents.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField id="cat-description" label={t('common.description')} error={formState.errors.description?.message} className="sm:col-span-2">
          <Textarea id="cat-description" rows={3} {...register('description')} />
        </FormField>
      </div>
    </MasterDialog>
  );
}

/** A category with products or sub-categories cannot change item type, so it may only move under the same type. */
function itemTypeLockedByUse(c: Category) {
  return c.productCount > 0 || c.childCount > 0;
}

// --- unit --------------------------------------------------------------------------------------

type Unit = Schemas['UnitDto'];

export function unitSchema(t: I18n['t']) {
  return z.object({ code: codeField(t), name: nameField(t, 100), nameTh: z.string().trim().max(100), allowDecimal: z.boolean() });
}
const UNIT_FIELDS = ['code', 'name', 'nameTh', 'allowDecimal'] as const;

export function UnitDialog({ open, onOpenChange, editing }: DialogProps<Unit>) {
  const { t } = useI18n();
  const save = useSaveUnit();
  const schema = useMemo(() => unitSchema(t), [t]);
  const defaults = useMemo(
    () => ({ code: editing?.code ?? '', name: editing?.name ?? '', nameTh: editing?.nameTh ?? '', allowDecimal: editing?.allowDecimal ?? false }),
    [editing],
  );
  const form = useForm({ resolver: zodResolver(schema), defaultValues: defaults });
  const { register, formState, reset } = form;
  useEffect(() => {
    if (open) reset(defaults);
  }, [open, defaults, reset]);

  const submit = useSubmit(form, UNIT_FIELDS, () => onOpenChange(false));
  const onSubmit = form.handleSubmit((v) =>
    submit(() =>
      save.mutateAsync({
        id: editing?.id,
        version: editing?.version,
        body: { code: v.code.toUpperCase(), name: v.name, nameTh: orNull(v.nameTh), allowDecimal: v.allowDecimal },
      }),
    ),
  );

  return (
    <MasterDialog open={open} onOpenChange={onOpenChange} title={editing ? t('unit.edit') : t('unit.create')} form={form} onSubmit={onSubmit} isEdit={!!editing}>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id="unit-code" label={t('common.code')} error={formState.errors.code?.message} required className="sm:col-span-2">
          <Input id="unit-code" className="font-mono uppercase" autoComplete="off" aria-invalid={!!formState.errors.code} {...register('code')} />
        </FormField>
        <FormField id="unit-name" label={t('common.nameEn')} error={formState.errors.name?.message} required>
          <Input id="unit-name" aria-invalid={!!formState.errors.name} {...register('name')} />
        </FormField>
        <FormField id="unit-nameTh" label={t('common.nameTh')} error={formState.errors.nameTh?.message}>
          <Input id="unit-nameTh" {...register('nameTh')} />
        </FormField>
      </div>
      <div className="space-y-1">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox {...register('allowDecimal')} />
          {t('unit.allowDecimal')}
        </label>
        <p className={formState.errors.allowDecimal ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'} role={formState.errors.allowDecimal ? 'alert' : undefined}>
          {formState.errors.allowDecimal?.message ?? t('unit.allowDecimalHint')}
        </p>
      </div>
    </MasterDialog>
  );
}

// --- supplier ----------------------------------------------------------------------------------

type Supplier = Schemas['SupplierDto'];

export function supplierSchema(t: I18n['t']) {
  return z.object({
    code: codeField(t),
    name: nameField(t, 200),
    taxId: z.string().trim().max(20),
    contactName: z.string().trim().max(200),
    phone: z.string().trim().max(30).regex(PHONE_PATTERN, t('validation.phone')),
    email: z
      .string()
      .trim()
      .max(254)
      .refine((v) => v === '' || EMAIL_PATTERN.test(v), t('validation.email')),
    address: z.string().trim().max(1000),
    paymentTerms: z.string().trim().max(100),
  });
}
const SUPPLIER_FIELDS = ['code', 'name', 'taxId', 'contactName', 'phone', 'email', 'address', 'paymentTerms'] as const;

export function SupplierDialog({ open, onOpenChange, editing }: DialogProps<Supplier>) {
  const { t } = useI18n();
  const save = useSaveSupplier();
  const schema = useMemo(() => supplierSchema(t), [t]);
  const defaults = useMemo(
    () => ({
      code: editing?.code ?? '',
      name: editing?.name ?? '',
      taxId: editing?.taxId ?? '',
      contactName: editing?.contactName ?? '',
      phone: editing?.phone ?? '',
      email: editing?.email ?? '',
      address: editing?.address ?? '',
      paymentTerms: editing?.paymentTerms ?? '',
    }),
    [editing],
  );
  const form = useForm({ resolver: zodResolver(schema), defaultValues: defaults });
  const { register, formState, reset } = form;
  useEffect(() => {
    if (open) reset(defaults);
  }, [open, defaults, reset]);

  const submit = useSubmit(form, SUPPLIER_FIELDS, () => onOpenChange(false));
  const onSubmit = form.handleSubmit((v) =>
    submit(() =>
      save.mutateAsync({
        id: editing?.id,
        version: editing?.version,
        body: {
          code: v.code.toUpperCase(),
          name: v.name,
          taxId: orNull(v.taxId),
          contactName: orNull(v.contactName),
          phone: orNull(v.phone),
          email: orNull(v.email)?.toLowerCase() ?? null,
          address: orNull(v.address),
          paymentTerms: orNull(v.paymentTerms),
        },
      }),
    ),
  );

  const e = formState.errors;
  return (
    <MasterDialog open={open} onOpenChange={onOpenChange} title={editing ? t('supplier.edit') : t('supplier.create')} form={form} onSubmit={onSubmit} isEdit={!!editing}>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id="sup-code" label={t('common.code')} error={e.code?.message} required>
          <Input id="sup-code" className="font-mono uppercase" autoComplete="off" aria-invalid={!!e.code} {...register('code')} />
        </FormField>
        <FormField id="sup-taxId" label={t('supplier.taxId')} error={e.taxId?.message}>
          <Input id="sup-taxId" inputMode="numeric" {...register('taxId')} />
        </FormField>
        <FormField id="sup-name" label={t('user.name')} error={e.name?.message} required className="sm:col-span-2">
          <Input id="sup-name" aria-invalid={!!e.name} {...register('name')} />
        </FormField>
        <FormField id="sup-contact" label={t('supplier.contactName')} error={e.contactName?.message}>
          <Input id="sup-contact" {...register('contactName')} />
        </FormField>
        <FormField id="sup-phone" label={t('supplier.phone')} error={e.phone?.message}>
          <Input id="sup-phone" type="tel" aria-invalid={!!e.phone} {...register('phone')} />
        </FormField>
        <FormField id="sup-email" label={t('supplier.email')} error={e.email?.message}>
          <Input id="sup-email" type="email" aria-invalid={!!e.email} {...register('email')} />
        </FormField>
        <FormField id="sup-terms" label={t('supplier.paymentTerms')} error={e.paymentTerms?.message}>
          <Input id="sup-terms" {...register('paymentTerms')} />
        </FormField>
        <FormField id="sup-address" label={t('supplier.address')} error={e.address?.message} className="sm:col-span-2">
          <Textarea id="sup-address" rows={3} {...register('address')} />
        </FormField>
      </div>
    </MasterDialog>
  );
}

// --- department --------------------------------------------------------------------------------

type Department = Schemas['DepartmentDto'];

export function departmentSchema(t: I18n['t']) {
  return z.object({ code: codeField(t), name: nameField(t, 200), nameTh: z.string().trim().max(200), parentId: z.string(), costCenter: z.string().trim().max(50) });
}
const DEPARTMENT_FIELDS = ['code', 'name', 'nameTh', 'parentId', 'costCenter'] as const;

export function DepartmentDialog({ open, onOpenChange, editing, departments }: DialogProps<Department> & { departments: Department[] }) {
  const { t, pick } = useI18n();
  const save = useSaveDepartment();
  const schema = useMemo(() => departmentSchema(t), [t]);
  const defaults = useMemo(
    () => ({
      code: editing?.code ?? '',
      name: editing?.name ?? '',
      nameTh: editing?.nameTh ?? '',
      parentId: editing?.parentId ?? '',
      costCenter: editing?.costCenter ?? '',
    }),
    [editing],
  );
  const form = useForm({ resolver: zodResolver(schema), defaultValues: defaults });
  const { register, formState, reset } = form;
  useEffect(() => {
    if (open) reset(defaults);
  }, [open, defaults, reset]);

  const excluded = useMemo(() => (editing ? selfAndDescendants(departments, editing.id) : new Set<string>()), [departments, editing]);
  const parents = useMemo(
    () => pathOptions(departments.filter((d) => !excluded.has(d.id) && (d.isActive || d.id === defaults.parentId)), (d) => pick(d.name, d.nameTh)),
    [departments, excluded, pick, defaults.parentId],
  );

  const submit = useSubmit(form, DEPARTMENT_FIELDS, () => onOpenChange(false));
  const onSubmit = form.handleSubmit((v) =>
    submit(() =>
      save.mutateAsync({
        id: editing?.id,
        version: editing?.version,
        body: { code: v.code.toUpperCase(), name: v.name, nameTh: orNull(v.nameTh), parentId: orNull(v.parentId), costCenter: orNull(v.costCenter) },
      }),
    ),
  );

  const e = formState.errors;
  return (
    <MasterDialog open={open} onOpenChange={onOpenChange} title={editing ? t('department.edit') : t('department.create')} form={form} onSubmit={onSubmit} isEdit={!!editing}>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id="dep-code" label={t('common.code')} error={e.code?.message} required>
          <Input id="dep-code" className="font-mono uppercase" autoComplete="off" aria-invalid={!!e.code} {...register('code')} />
        </FormField>
        <FormField id="dep-cost" label={t('department.costCenter')} error={e.costCenter?.message}>
          <Input id="dep-cost" {...register('costCenter')} />
        </FormField>
        <FormField id="dep-name" label={t('common.nameEn')} error={e.name?.message} required>
          <Input id="dep-name" aria-invalid={!!e.name} {...register('name')} />
        </FormField>
        <FormField id="dep-nameTh" label={t('common.nameTh')} error={e.nameTh?.message}>
          <Input id="dep-nameTh" {...register('nameTh')} />
        </FormField>
        <FormField id="dep-parent" label={t('common.parent')} error={e.parentId?.message} className="sm:col-span-2">
          <Select id="dep-parent" aria-invalid={!!e.parentId} {...register('parentId')}>
            <option value="">{t('common.noneOption')}</option>
            {parents.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </Select>
        </FormField>
      </div>
    </MasterDialog>
  );
}
