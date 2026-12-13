// File: frontend/src/pages/assets/AssetDialogs.tsx
// Dialogs of the asset detail page: edit (condition included), retire, dispose. Each validates like
// the API and shows API errors in place. Repairs have their own pages (/repairs).
import { useState, type FormEvent, type ReactNode } from 'react';
import { toast } from 'sonner';
import {
  ASSET_CONDITIONS,
  DISPOSAL_METHODS,
  newIdempotencyKey,
  RETIREMENT_CODES,
  useDisposeAsset,
  useRetireAsset,
  useUpdateAsset,
  type AssetCondition,
  type AssetDetail,
  type DisposalMethod,
  type RetirementCode,
} from '@/api/assets';
import { isApiError } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Alert } from '@/components/ui/feedback';
import { Input, Select, Textarea } from '@/components/ui/input';
import { FormField } from '@/components/ui/label';
import { useI18n } from '@/i18n/I18nProvider';
import { toastError } from '@/lib/errors';

type Errors = Record<string, string>;

/** API errors in the dialog (business rules, stale versions); anything else as a toast. */
export function useSubmitError() {
  const { t } = useI18n();
  const [error, setError] = useState<string | null>(null);
  const handle = (err: unknown) => {
    if (
      isApiError(err, 'INVALID_ASSET_TRANSITION') ||
      isApiError(err, 'REPAIR_INVALID_STATUS') ||
      isApiError(err, 'REPAIR_ALREADY_OPEN') ||
      isApiError(err, 'PRECONDITION_FAILED')
    ) {
      setError((err as Error).message || t('asset.changedMeanwhile'));
    } else if (isApiError(err)) {
      setError((err as Error).message);
    } else toastError(err, (id) => t('common.requestId', { id }));
  };
  return { error, setError, handle };
}

export function DialogShell({
  open,
  onOpenChange,
  title,
  description,
  error,
  pending,
  submitLabel,
  destructive,
  wide,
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
  /** Wider dialog for forms with line items. */
  wide?: boolean;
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
      <DialogContent title={title} description={description} closeLabel={t('common.close')} className={wide ? 'max-w-3xl' : 'max-w-lg'}>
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
    condition: asset.condition,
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
          condition: form.condition as AssetCondition,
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
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id="asset-barcode" label={t('asset.barcode')} error={errors.barcode}>
          <Input id="asset-barcode" value={form.barcode} onChange={set('barcode')} maxLength={100} />
        </FormField>
        <FormField id="asset-condition" label={t('asset.condition')}>
          <Select id="asset-condition" value={form.condition} onChange={set('condition')}>
            {ASSET_CONDITIONS.map((c) => (
              <option key={c} value={c}>
                {t(`condition.${c}`)}
              </option>
            ))}
          </Select>
        </FormField>
      </div>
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

// ---------------------------------------------------------------------------------------------- retire

export function RetireDialog({ asset, open, onOpenChange }: DialogProps) {
  const { t } = useI18n();
  const retire = useRetireAsset(asset.id);
  const { error, setError, handle } = useSubmitError();
  const [key] = useState(newIdempotencyKey);
  const [code, setCode] = useState<RetirementCode>('UNREPAIRABLE');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Errors>({});

  const submit = () => {
    const next: Errors = {};
    if (reason.trim().length < 3) next.reason = t('asset.minChars', { count: 3 });
    setErrors(next);
    setError(null);
    if (Object.keys(next).length) return;
    retire.mutate(
      { key, body: { code, reason: reason.trim(), note: note.trim() || null } },
      {
        onSuccess: (res) => {
          toast.success(t('asset.retired', { no: res.transactionNo ?? '—' }));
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
      title={t('asset.retire')}
      description={t('asset.retireHint')}
      error={error}
      pending={retire.isPending}
      submitLabel={t('asset.retire')}
      destructive
      onSubmit={submit}
    >
      <FormField id="retire-code" label={t('asset.retireCode')} required>
        <Select id="retire-code" value={code} onChange={(e) => setCode(e.target.value as RetirementCode)}>
          {RETIREMENT_CODES.map((c) => (
            <option key={c} value={c}>
              {t(`retirement.${c}`)}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField id="retire-reason" label={t('asset.reason')} error={errors.reason} required>
        <Textarea id="retire-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={!!errors.reason} maxLength={500} />
      </FormField>
      <FormField id="retire-note" label={t('asset.retireNote')}>
        <Textarea id="retire-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
      </FormField>
    </DialogShell>
  );
}

// --------------------------------------------------------------------------------------------- dispose

export function DisposeDialog({ asset, open, onOpenChange }: DialogProps) {
  const { t } = useI18n();
  const dispose = useDisposeAsset(asset.id);
  const { error, setError, handle } = useSubmitError();
  // One key per dialog: a retry after a timeout replays the same disposal instead of failing.
  const [key] = useState(newIdempotencyKey);
  const [method, setMethod] = useState<DisposalMethod>('SCRAPPED');
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState<Errors>({});

  const submit = () => {
    const next: Errors = {};
    if (reason.trim().length < 3) next.reason = t('asset.minChars', { count: 3 });
    if (confirm.trim().toUpperCase() !== asset.assetCode.toUpperCase()) next.confirm = t('asset.disposeConfirmMismatch');
    setErrors(next);
    setError(null);
    if (Object.keys(next).length) return;
    dispose.mutate(
      { key, body: { method, reason: reason.trim() } },
      {
        onSuccess: (res) => {
          toast.success(t('asset.disposed', { no: res.transactionNo ?? '' }));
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
      description={t('asset.disposeHint')}
      error={error}
      pending={dispose.isPending}
      submitLabel={t('asset.disposeSubmit')}
      destructive
      onSubmit={submit}
    >
      <FormField id="dispose-method" label={t('asset.disposalMethod')} required>
        <Select id="dispose-method" value={method} onChange={(e) => setMethod(e.target.value as DisposalMethod)}>
          {DISPOSAL_METHODS.map((m) => (
            <option key={m} value={m}>
              {t(`disposal.${m}`)}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField id="dispose-reason" label={t('asset.reason')} error={errors.reason} required>
        <Textarea id="dispose-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={!!errors.reason} maxLength={500} />
      </FormField>
      <FormField id="dispose-confirm" label={t('asset.disposeConfirm', { code: asset.assetCode })} error={errors.confirm} required>
        <Input id="dispose-confirm" value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-invalid={!!errors.confirm} autoComplete="off" />
      </FormField>
    </DialogShell>
  );
}
