// File: frontend/src/pages/assets/AssetDialogs.tsx
// Dialogs of the asset detail page: edit, send to repair, complete / cancel a repair, mark damaged /
// usable, dispose. Each validates like the API and shows API errors in place.
import { useState, type FormEvent, type ReactNode } from 'react';
import { toast } from 'sonner';
import {
  ASSET_CONDITIONS,
  DISPOSAL_METHODS,
  newIdempotencyKey,
  useCancelRepair,
  useChangeAssetStatus,
  useCompleteRepair,
  useDisposeAsset,
  useSendToRepair,
  useUpdateAsset,
  type AssetCondition,
  type AssetDetail,
  type DisposalMethod,
  type Repair,
} from '@/api/assets';
import { useSuppliers } from '@/api/catalog';
import { isApiError } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Alert } from '@/components/ui/feedback';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { FormField } from '@/components/ui/label';
import { useI18n } from '@/i18n/I18nProvider';
import { toastError } from '@/lib/errors';
import { formatMoney } from '@/lib/number';
import { conditionsFor, isMoney, statusAfterRepair } from './asset-ui';

type Errors = Record<string, string>;

function useSubmitError() {
  const { t } = useI18n();
  const [error, setError] = useState<string | null>(null);
  const handle = (err: unknown) => {
    if (isApiError(err, 'INVALID_ASSET_TRANSITION') || isApiError(err, 'REPAIR_NOT_OPEN') || isApiError(err, 'PRECONDITION_FAILED')) {
      setError((err as Error).message || t('asset.changedMeanwhile'));
    } else if (isApiError(err)) {
      setError((err as Error).message);
    } else toastError(err, (id) => t('common.requestId', { id }));
  };
  return { error, setError, handle };
}

function DialogShell({
  open,
  onOpenChange,
  title,
  description,
  error,
  pending,
  submitLabel,
  destructive,
  onSubmit,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  error: string | null;
  pending: boolean;
  submitLabel: string;
  destructive?: boolean;
  onSubmit: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit();
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={title} description={description} closeLabel={t('common.close')} className="max-w-lg">
        <form onSubmit={submit} className="space-y-4" noValidate>
          {error && <Alert variant="error">{error}</Alert>}
          {children}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant={destructive ? 'destructive' : 'default'} disabled={pending}>
              {pending ? t('common.saving') : submitLabel}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface DialogProps {
  asset: AssetDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

// ------------------------------------------------------------------------------------------------ edit

export function EditAssetDialog({ asset, open, onOpenChange }: DialogProps) {
  const { t } = useI18n();
  const update = useUpdateAsset(asset.id);
  const { error, setError, handle } = useSubmitError();
  const [form, setForm] = useState({
    barcode: asset.barcode ?? '',
    purchaseDate: asset.purchaseDate ?? '',
    warrantyStart: asset.warrantyStart ?? '',
    warrantyEnd: asset.warrantyEnd ?? '',
    notes: asset.notes ?? '',
  });
  const [errors, setErrors] = useState<Errors>({});
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = () => {
    const next: Errors = {};
    if (form.warrantyStart && form.warrantyEnd && form.warrantyEnd < form.warrantyStart) next.warrantyEnd = t('asset.warrantyOrder');
    setErrors(next);
    setError(null);
    if (Object.keys(next).length) return;
    update.mutate(
      {
        version: asset.version,
        body: {
          barcode: form.barcode.trim() || null,
          purchaseDate: form.purchaseDate || null,
          warrantyStart: form.warrantyStart || null,
          warrantyEnd: form.warrantyEnd || null,
          notes: form.notes.trim() || null,
        },
      },
      {
        onSuccess: () => {
          toast.success(t('common.saved'));
          onOpenChange(false);
        },
        onError: (err) => {
          if (isApiError(err, 'DUPLICATE_BARCODE')) setErrors({ barcode: (err as Error).message });
          else handle(err);
        },
      },
    );
  };

  return (
    <DialogShell open={open} onOpenChange={onOpenChange} title={t('asset.edit')} error={error} pending={update.isPending} submitLabel={t('common.save')} onSubmit={submit}>
      <FormField id="asset-barcode" label={t('asset.barcode')} error={errors.barcode}>
        <Input id="asset-barcode" value={form.barcode} onChange={set('barcode')} maxLength={100} />
      </FormField>
      <div className="grid gap-4 sm:grid-cols-3">
        <FormField id="asset-purchase" label={t('asset.purchaseDate')}>
          <Input id="asset-purchase" type="date" value={form.purchaseDate} onChange={set('purchaseDate')} />
        </FormField>
        <FormField id="asset-wstart" label={t('asset.warrantyStart')}>
          <Input id="asset-wstart" type="date" value={form.warrantyStart} onChange={set('warrantyStart')} />
        </FormField>
        <FormField id="asset-wend" label={t('asset.warrantyEnd')} error={errors.warrantyEnd}>
          <Input id="asset-wend" type="date" value={form.warrantyEnd} onChange={set('warrantyEnd')} aria-invalid={!!errors.warrantyEnd} />
        </FormField>
      </div>
      <FormField id="asset-notes" label={t('asset.notes')}>
        <Textarea id="asset-notes" rows={3} value={form.notes} onChange={set('notes')} maxLength={2000} />
      </FormField>
    </DialogShell>
  );
}

// ---------------------------------------------------------------------------------------------- repair

export function SendRepairDialog({ asset, open, onOpenChange }: DialogProps) {
  const { t } = useI18n();
  const send = useSendToRepair(asset.id);
  const suppliers = useSuppliers({ page: 1, pageSize: 100, isActive: true, sort: 'name:asc' }, open);
  const { error, setError, handle } = useSubmitError();
  const [problem, setProblem] = useState('');
  const [vendorName, setVendorName] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [warrantyClaim, setWarrantyClaim] = useState(asset.warrantyState === 'ACTIVE' || asset.warrantyState === 'EXPIRING');
  const [errors, setErrors] = useState<Errors>({});

  const submit = () => {
    const next: Errors = {};
    if (problem.trim().length < 3) next.problem = t('asset.minChars', { count: 3 });
    setErrors(next);
    setError(null);
    if (Object.keys(next).length) return;
    send.mutate(
      { problem: problem.trim(), vendorName: vendorName.trim() || null, supplierId: supplierId || null, isWarrantyClaim: warrantyClaim },
      {
        onSuccess: (repair) => {
          toast.success(t('repair.sent', { no: repair.repairNo }));
          onOpenChange(false);
        },
        onError: handle,
      },
    );
  };

  return (
    <DialogShell
      open={open}
      onOpenChange={onOpenChange}
      title={t('repair.send')}
      description={t('repair.sendHint')}
      error={error}
      pending={send.isPending}
      submitLabel={t('repair.send')}
      onSubmit={submit}
    >
      <FormField id="repair-problem" label={t('repair.problem')} error={errors.problem} required>
        <Textarea id="repair-problem" rows={3} value={problem} onChange={(e) => setProblem(e.target.value)} aria-invalid={!!errors.problem} maxLength={1000} />
      </FormField>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id="repair-supplier" label={t('repair.supplier')}>
          <Select id="repair-supplier" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
            <option value="">—</option>
            {suppliers.data?.data.map((s) => (
              <option key={s.id} value={s.id}>
                {s.code} · {s.name}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField id="repair-vendor" label={t('repair.vendor')}>
          <Input id="repair-vendor" value={vendorName} onChange={(e) => setVendorName(e.target.value)} maxLength={200} />
        </FormField>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={warrantyClaim} onChange={(e) => setWarrantyClaim(e.target.checked)} />
        {t('repair.warrantyClaim')}
      </label>
    </DialogShell>
  );
}

export function CompleteRepairDialog({ repair, open, onOpenChange }: { repair: Repair; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t, locale } = useI18n();
  const complete = useCompleteRepair();
  const { error, setError, handle } = useSubmitError();
  const [condition, setCondition] = useState<AssetCondition>('GOOD');
  const [cost, setCost] = useState('');
  const [result, setResult] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const after = statusAfterRepair(condition);

  const submit = () => {
    const next: Errors = {};
    if (!isMoney(cost)) next.cost = t('validation.decimal');
    setErrors(next);
    setError(null);
    if (Object.keys(next).length) return;
    complete.mutate(
      { repairId: repair.id, body: { conditionAfter: condition, cost: cost.trim() || '0', result: result.trim() || null } },
      {
        onSuccess: () => {
          toast.success(t('repair.completed', { no: repair.repairNo }));
          onOpenChange(false);
        },
        onError: handle,
      },
    );
  };

  return (
    <DialogShell
      open={open}
      onOpenChange={onOpenChange}
      title={t('repair.complete')}
      description={`${repair.repairNo} · ${repair.problem}`}
      error={error}
      pending={complete.isPending}
      submitLabel={t('repair.complete')}
      onSubmit={submit}
    >
      <FormField id="repair-condition" label={t('repair.conditionAfter')} required hint={t('repair.resultingStatus', { status: t(`assetStatus.${after}`) })}>
        <Select id="repair-condition" value={condition} onChange={(e) => setCondition(e.target.value as AssetCondition)}>
          {ASSET_CONDITIONS.filter((c) => c !== 'NEW').map((c) => (
            <option key={c} value={c}>
              {t(`condition.${c}`)}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField id="repair-cost" label={t('repair.cost')} error={errors.cost} hint={cost && isMoney(cost) ? formatMoney(cost || '0', locale) : undefined}>
        <Input id="repair-cost" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} aria-invalid={!!errors.cost} placeholder="0.00" />
      </FormField>
      <FormField id="repair-result" label={t('repair.result')}>
        <Textarea id="repair-result" rows={3} value={result} onChange={(e) => setResult(e.target.value)} maxLength={1000} />
      </FormField>
    </DialogShell>
  );
}

export function CancelRepairDialog({ repair, open, onOpenChange }: { repair: Repair; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useI18n();
  const cancel = useCancelRepair();
  const { error, setError, handle } = useSubmitError();
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Errors>({});

  const submit = () => {
    const next: Errors = {};
    if (reason.trim().length < 3) next.reason = t('asset.minChars', { count: 3 });
    setErrors(next);
    setError(null);
    if (Object.keys(next).length) return;
    cancel.mutate(
      { repairId: repair.id, reason: reason.trim() },
      {
        onSuccess: () => {
          toast.success(t('repair.cancelled', { no: repair.repairNo }));
          onOpenChange(false);
        },
        onError: handle,
      },
    );
  };

  return (
    <DialogShell
      open={open}
      onOpenChange={onOpenChange}
      title={t('repair.cancel')}
      description={t('repair.cancelHint', { status: t(`assetStatus.${repair.statusBefore ?? 'IN_STOCK'}`) })}
      error={error}
      pending={cancel.isPending}
      submitLabel={t('repair.cancel')}
      destructive
      onSubmit={submit}
    >
      <FormField id="repair-cancel-reason" label={t('asset.reason')} error={errors.reason} required>
        <Textarea id="repair-cancel-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={!!errors.reason} maxLength={500} />
      </FormField>
    </DialogShell>
  );
}

// ---------------------------------------------------------------------------------------------- status

export function StatusDialog({ asset, target, open, onOpenChange }: DialogProps & { target: 'IN_STOCK' | 'DAMAGED' }) {
  const { t } = useI18n();
  const change = useChangeAssetStatus(asset.id);
  const { error, setError, handle } = useSubmitError();
  const options = conditionsFor(target);
  const [condition, setCondition] = useState<AssetCondition>(target === 'DAMAGED' ? 'DAMAGED' : 'GOOD');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Errors>({});

  const submit = () => {
    const next: Errors = {};
    if (reason.trim().length < 3) next.reason = t('asset.minChars', { count: 3 });
    setErrors(next);
    setError(null);
    if (Object.keys(next).length) return;
    change.mutate(
      { status: target, condition, reason: reason.trim() },
      {
        onSuccess: () => {
          toast.success(t('asset.statusChanged', { status: t(`assetStatus.${target}`) }));
          onOpenChange(false);
        },
        onError: handle,
      },
    );
  };

  return (
    <DialogShell
      open={open}
      onOpenChange={onOpenChange}
      title={target === 'DAMAGED' ? t('asset.markDamaged') : t('asset.markInStock')}
      description={t('asset.statusHint')}
      error={error}
      pending={change.isPending}
      submitLabel={t('common.save')}
      destructive={target === 'DAMAGED'}
      onSubmit={submit}
    >
      <FormField id="status-condition" label={t('asset.condition')} required>
        <Select id="status-condition" value={condition} onChange={(e) => setCondition(e.target.value as AssetCondition)}>
          {options.map((c) => (
            <option key={c} value={c}>
              {t(`condition.${c}`)}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField id="status-reason" label={t('asset.reason')} error={errors.reason} required>
        <Textarea id="status-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={!!errors.reason} maxLength={500} />
      </FormField>
    </DialogShell>
  );
}

// --------------------------------------------------------------------------------------------- dispose

export function DisposeDialog({ asset, open, onOpenChange }: DialogProps) {
  const { t, locale } = useI18n();
  const dispose = useDisposeAsset(asset.id);
  const { error, setError, handle } = useSubmitError();
  // One key per dialog: a retry after a timeout replays the same disposal instead of failing.
  const [key] = useState(newIdempotencyKey);
  const [method, setMethod] = useState<DisposalMethod>('SCRAPPED');
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState<Errors>({});

  const submit = () => {
    const next: Errors = {};
    if (!isMoney(value)) next.value = t('validation.decimal');
    if (reason.trim().length < 3) next.reason = t('asset.minChars', { count: 3 });
    if (confirm.trim().toUpperCase() !== asset.assetCode.toUpperCase()) next.confirm = t('asset.disposeConfirmMismatch');
    setErrors(next);
    setError(null);
    if (Object.keys(next).length) return;
    dispose.mutate(
      { key, body: { method, value: value.trim() || undefined, reason: reason.trim() } },
      {
        onSuccess: (res) => {
          toast.success(t('asset.disposed', { no: res.transactionNo }));
          onOpenChange(false);
        },
        onError: handle,
      },
    );
  };

  return (
    <DialogShell
      open={open}
      onOpenChange={onOpenChange}
      title={t('asset.dispose')}
      description={t('asset.disposeHint', { cost: formatMoney(asset.purchaseCost, locale) })}
      error={error}
      pending={dispose.isPending}
      submitLabel={t('asset.disposeSubmit')}
      destructive
      onSubmit={submit}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id="dispose-method" label={t('asset.disposalMethod')} required>
          <Select id="dispose-method" value={method} onChange={(e) => setMethod(e.target.value as DisposalMethod)}>
            {DISPOSAL_METHODS.map((m) => (
              <option key={m} value={m}>
                {t(`disposal.${m}`)}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField id="dispose-value" label={t('asset.disposalValue')} error={errors.value}>
          <Input id="dispose-value" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} aria-invalid={!!errors.value} placeholder="0.00" />
        </FormField>
      </div>
      <FormField id="dispose-reason" label={t('asset.reason')} error={errors.reason} required>
        <Textarea id="dispose-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={!!errors.reason} maxLength={500} />
      </FormField>
      <FormField id="dispose-confirm" label={t('asset.disposeConfirm', { code: asset.assetCode })} error={errors.confirm} required>
        <Input id="dispose-confirm" value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-invalid={!!errors.confirm} autoComplete="off" />
      </FormField>
    </DialogShell>
  );
}
