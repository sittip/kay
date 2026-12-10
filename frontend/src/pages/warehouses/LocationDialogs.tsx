// File: frontend/src/pages/warehouses/LocationDialogs.tsx
// Create / edit one location, and create a grid of locations in one go.
import { zodResolver } from '@hookform/resolvers/zod';
import { Minus, Plus } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { useUnits } from '@/api/catalog';
import { isApiError } from '@/api/client';
import { childLevel, useBulkCreateLocations, useCreateLocation, useUpdateLocation, type LocationDetail, type LocationLevel } from '@/api/warehouses';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Alert } from '@/components/ui/feedback';
import { Input, Select } from '@/components/ui/input';
import { FormField, Label } from '@/components/ui/label';
import { useI18n, type I18n } from '@/i18n/I18nProvider';
import { applyFieldErrors, toastError } from '@/lib/errors';
import { DECIMAL_PATTERN } from '@/lib/number';
import { BULK_MAX, bulkPreview, emptyBulkLevel, LOCATION_CODE_PATTERN, toLevelSpec, type BulkLevelForm } from './location-tree';

export interface ParentRef {
  id: string;
  fullCode: string;
  level: LocationLevel;
}

const orNull = (v: string) => (v.trim() === '' ? null : v.trim());

export function locationSchema(t: I18n['t']) {
  const decimal = z
    .string()
    .trim()
    .refine((v) => v === '' || (DECIMAL_PATTERN.test(v) && Number(v) > 0), t('validation.positiveNumber'));
  return z.object({
    code: z
      .string()
      .trim()
      .min(1, t('validation.required'))
      .max(10)
      .refine((v) => LOCATION_CODE_PATTERN.test(v.toUpperCase()), t('location.codeRule')),
    name: z.string().trim().max(200),
    capacity: decimal,
    capacityUnitId: z.string(),
    maxWeightKg: decimal,
  });
}
const FIELDS = ['code', 'name', 'capacity', 'capacityUnitId', 'maxWeightKg'] as const;

export function LocationDialog({
  open,
  onOpenChange,
  warehouseId,
  parent,
  editing,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  warehouseId: string;
  /** Create below this location (null: a zone at the root). Ignored when editing. */
  parent: ParentRef | null;
  editing?: LocationDetail;
  onSaved?: (location: LocationDetail) => void;
}) {
  const { t, pick } = useI18n();
  const create = useCreateLocation(warehouseId);
  const update = useUpdateLocation();
  const level = editing?.level ?? childLevel(parent?.level ?? null);
  const isSlot = level === 'SLOT';
  const units = useUnits(false, open && isSlot);
  const schema = useMemo(() => locationSchema(t), [t]);
  const defaults = useMemo(
    () => ({
      code: editing?.code ?? '',
      name: editing?.name ?? '',
      capacity: editing?.capacity ?? '',
      capacityUnitId: editing?.capacityUnit?.id ?? '',
      maxWeightKg: editing?.maxWeightKg ?? '',
    }),
    [editing],
  );
  const form = useForm({ resolver: zodResolver(schema), defaultValues: defaults });
  const { register, formState, reset, handleSubmit, setError, watch } = form;
  useEffect(() => {
    if (open) reset(defaults);
  }, [open, defaults, reset]);

  const code = watch('code').trim().toUpperCase();
  const renaming = !!editing && code !== '' && code !== editing.code;
  const prefix = editing ? editing.fullCode.slice(0, editing.fullCode.length - editing.code.length) : parent ? `${parent.fullCode}-` : '';

  const onSubmit = handleSubmit(async (v) => {
    const body = {
      code: v.code.toUpperCase(),
      name: orNull(v.name),
      capacity: isSlot ? orNull(v.capacity) : undefined,
      capacityUnitId: isSlot ? orNull(v.capacityUnitId) : undefined,
      maxWeightKg: orNull(v.maxWeightKg),
    };
    try {
      const saved = editing
        ? await update.mutateAsync({ id: editing.id, version: editing.version, body })
        : await create.mutateAsync({ ...body, parentId: parent?.id ?? null });
      toast.success(renaming ? t('location.renamed') : t('common.saved'));
      onSaved?.(saved);
      onOpenChange(false);
    } catch (err) {
      if (isApiError(err, 'PRECONDITION_FAILED')) {
        toast.warning(t('common.conflict'));
        onOpenChange(false);
      } else if (!applyFieldErrors(err, setError, FIELDS)) {
        toastError(err, (id) => t('common.requestId', { id }));
      }
    }
  });

  if (!level) return null;
  const title = editing ? t('location.edit') : t('location.createLevel', { level: t(`level.${level}`) });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={title}
        description={parent && !editing ? t('location.under', { code: parent.fullCode }) : undefined}
        closeLabel={t('common.close')}
        className="max-w-lg"
      >
        <form onSubmit={onSubmit} noValidate className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              id="loc-code"
              label={t('common.code')}
              error={formState.errors.code?.message}
              hint={
                <span className="font-mono">
                  {prefix}
                  {code || '…'}
                </span>
              }
              required
            >
              <Input id="loc-code" className="font-mono uppercase" autoComplete="off" maxLength={10} aria-invalid={!!formState.errors.code} {...register('code')} />
            </FormField>
            <FormField id="loc-name" label={t('location.name')} error={formState.errors.name?.message}>
              <Input id="loc-name" {...register('name')} />
            </FormField>
            {isSlot && (
              <>
                <FormField id="loc-capacity" label={t('location.capacity')} error={formState.errors.capacity?.message}>
                  <Input id="loc-capacity" inputMode="decimal" aria-invalid={!!formState.errors.capacity} {...register('capacity')} />
                </FormField>
                <FormField id="loc-unit" label={t('location.capacityUnit')} error={formState.errors.capacityUnitId?.message}>
                  <Select id="loc-unit" aria-invalid={!!formState.errors.capacityUnitId} {...register('capacityUnitId')}>
                    <option value="">{t('common.noneOption')}</option>
                    {(units.data ?? []).map((u) => (
                      <option key={u.id} value={u.id}>
                        {pick(u.name, u.nameTh)} ({u.code})
                      </option>
                    ))}
                  </Select>
                </FormField>
              </>
            )}
            <FormField id="loc-weight" label={t('location.maxWeight')} error={formState.errors.maxWeightKg?.message}>
              <Input id="loc-weight" inputMode="decimal" aria-invalid={!!formState.errors.maxWeightKg} {...register('maxWeightKg')} />
            </FormField>
          </div>
          {renaming && editing && (
            <Alert variant="warning" title={t('location.renameWarningTitle')}>
              {t('location.renameWarning', { count: editing.childCount > 0 ? t('location.renameWithChildren') : '' })}
            </Alert>
          )}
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

// --- bulk grid ---------------------------------------------------------------------------------

export function BulkLocationsDialog({
  open,
  onOpenChange,
  warehouseId,
  parent,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  warehouseId: string;
  /** Grid below this location (null: zones at the root). */
  parent: ParentRef | null;
}) {
  const { t, pick, locale } = useI18n();
  const bulk = useBulkCreateLocations(warehouseId);
  const firstLevel = childLevel(parent?.level ?? null);
  const maxDepth = firstLevel ? 4 - ['ZONE', 'RACK', 'SHELF', 'SLOT'].indexOf(firstLevel) : 0;
  const [levels, setLevels] = useState<BulkLevelForm[]>([]);
  const [slotCapacity, setSlotCapacity] = useState('');
  const [slotUnitId, setSlotUnitId] = useState('');
  useEffect(() => {
    if (open) {
      setLevels([emptyBulkLevel()]);
      setSlotCapacity('');
      setSlotUnitId('');
    }
  }, [open]);

  const levelNames = useMemo(() => {
    const names: LocationLevel[] = [];
    let current: LocationLevel | null = parent?.level ?? null;
    for (let i = 0; i < levels.length; i++) {
      const next = childLevel(current);
      if (!next) break;
      names.push(next);
      current = next;
    }
    return names;
  }, [parent, levels.length]);
  const createsSlots = levelNames.includes('SLOT');
  const units = useUnits(false, open && createsSlots);
  const preview = bulkPreview(parent?.fullCode ?? null, levels);
  const capacityInvalid = slotCapacity.trim() !== '' && !(DECIMAL_PATTERN.test(slotCapacity.trim()) && Number(slotCapacity) > 0);
  const invalid = preview.errors.some(Boolean) || preview.total === 0 || preview.total > BULK_MAX || capacityInvalid;
  const fmt = (n: number) => n.toLocaleString(locale === 'th' ? 'th-TH' : 'en-US');

  const setLevel = (i: number, patch: Partial<BulkLevelForm>) => setLevels((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  const submit = async () => {
    try {
      const result = await bulk.mutateAsync({
        parentId: parent?.id ?? null,
        levels: levels.map((l) => toLevelSpec(l).spec!),
        slotCapacity: createsSlots ? orNull(slotCapacity) : undefined,
        slotCapacityUnitId: createsSlots ? orNull(slotUnitId) : undefined,
      });
      toast.success(t('bulk.done', { created: fmt(result.created), existing: fmt(result.existing) }));
      onOpenChange(false);
    } catch (err) {
      toastError(err, (id) => t('common.requestId', { id }));
    }
  };

  if (!firstLevel) return null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t('bulk.title')}
        description={parent ? t('location.under', { code: parent.fullCode }) : t('bulk.atRoot')}
        closeLabel={t('common.close')}
        className="max-w-2xl"
      >
        <div className="space-y-4">
          {levels.map((level, i) => {
            const name = levelNames[i];
            const error = preview.errors[i];
            return (
              <fieldset key={i} className="rounded-md border p-3" aria-label={t(`level.${name}`)}>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <legend className="text-sm font-semibold text-navy-900">
                    {i + 1}. {t(`level.${name}`)}{' '}
                    <span className="font-normal text-muted-foreground">({t('bulk.count', { count: fmt(preview.perLevel[i] ?? 0) })})</span>
                  </legend>
                  <Select
                    aria-label={t('bulk.mode')}
                    className="h-8 w-auto"
                    value={level.mode}
                    onChange={(e) => setLevel(i, { mode: e.target.value as BulkLevelForm['mode'] })}
                  >
                    <option value="range">{t('bulk.modeRange')}</option>
                    <option value="list">{t('bulk.modeList')}</option>
                  </Select>
                </div>
                {level.mode === 'range' ? (
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div>
                      <Label htmlFor={`bulk-${i}-prefix`}>{t('bulk.prefix')}</Label>
                      <Input id={`bulk-${i}-prefix`} className="font-mono uppercase" maxLength={4} value={level.prefix} onChange={(e) => setLevel(i, { prefix: e.target.value })} />
                    </div>
                    <div>
                      <Label htmlFor={`bulk-${i}-from`}>{t('bulk.from')}</Label>
                      <Input id={`bulk-${i}-from`} type="number" min={0} value={level.from} onChange={(e) => setLevel(i, { from: e.target.value })} />
                    </div>
                    <div>
                      <Label htmlFor={`bulk-${i}-to`}>{t('bulk.to')}</Label>
                      <Input id={`bulk-${i}-to`} type="number" min={0} value={level.to} onChange={(e) => setLevel(i, { to: e.target.value })} />
                    </div>
                    <div>
                      <Label htmlFor={`bulk-${i}-pad`}>{t('bulk.pad')}</Label>
                      <Select id={`bulk-${i}-pad`} value={level.pad} onChange={(e) => setLevel(i, { pad: e.target.value })}>
                        {['1', '2', '3', '4'].map((p) => (
                          <option key={p} value={p}>
                            {'1'.padStart(Number(p), '0')}
                          </option>
                        ))}
                      </Select>
                    </div>
                  </div>
                ) : (
                  <div>
                    <Label htmlFor={`bulk-${i}-codes`}>{t('bulk.codes')}</Label>
                    <Input
                      id={`bulk-${i}-codes`}
                      className="font-mono uppercase"
                      placeholder="A, B, C"
                      value={level.codes}
                      onChange={(e) => setLevel(i, { codes: e.target.value })}
                    />
                  </div>
                )}
                {error && (
                  <p role="alert" className="mt-1 text-xs text-destructive">
                    {t(`bulk.error.${error}`)}
                  </p>
                )}
              </fieldset>
            );
          })}

          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={levels.length >= maxDepth} onClick={() => setLevels((ls) => [...ls, emptyBulkLevel()])}>
              <Plus />
              {t('bulk.addLevel')}
            </Button>
            <Button variant="ghost" size="sm" disabled={levels.length <= 1} onClick={() => setLevels((ls) => ls.slice(0, -1))}>
              <Minus />
              {t('bulk.removeLevel')}
            </Button>
          </div>

          {createsSlots && (
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="bulk-capacity" label={t('bulk.slotCapacity')} error={capacityInvalid ? t('validation.positiveNumber') : undefined}>
                <Input id="bulk-capacity" inputMode="decimal" value={slotCapacity} aria-invalid={capacityInvalid} onChange={(e) => setSlotCapacity(e.target.value)} />
              </FormField>
              <FormField id="bulk-unit" label={t('location.capacityUnit')}>
                <Select id="bulk-unit" value={slotUnitId} onChange={(e) => setSlotUnitId(e.target.value)}>
                  <option value="">{t('common.noneOption')}</option>
                  {(units.data ?? []).map((u) => (
                    <option key={u.id} value={u.id}>
                      {pick(u.name, u.nameTh)} ({u.code})
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>
          )}

          <Alert variant={preview.total > BULK_MAX ? 'error' : 'info'} title={t('bulk.total', { count: fmt(preview.total) })}>
            {preview.total > BULK_MAX ? (
              t('bulk.tooMany', { max: fmt(BULK_MAX) })
            ) : (
              <span className="font-mono text-xs" data-testid="bulk-sample">
                {preview.sample.join(', ')}
                {preview.total > preview.sample.length ? ', …' : ''}
              </span>
            )}
          </Alert>
          <p className="text-xs text-muted-foreground">{t('bulk.existingKept')}</p>

          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            <Button disabled={invalid || bulk.isPending} onClick={() => void submit()}>
              {bulk.isPending ? t('common.saving') : t('bulk.submit', { count: fmt(preview.total) })}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
