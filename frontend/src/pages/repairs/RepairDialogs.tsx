// File: frontend/src/pages/repairs/RepairDialogs.tsx
// Workflow dialogs of a repair request: receive / diagnose / wait parts / close (remark), assign a technician,
// start (external shop, warranty claim), complete (outcome, condition, result) and cancel (reason).
// Which ones show is decided by the API (detail.actions).
import { useState } from 'react';
import { toast } from 'sonner';
import { ASSET_CONDITIONS, type AssetCondition } from '@/api/assets';
import { useSuppliers } from '@/api/catalog';
import {
  REPAIR_OUTCOMES,
  useAssignRepair,
  useCancelRepair,
  useCompleteRepair,
  useSimpleRepairAction,
  useStartRepair,
  useTechnicians,
  type RepairDetail,
  type RepairOutcome,
  type SimpleRepairAction,
} from '@/api/repairs';
import { useAuth } from '@/auth/AuthProvider';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { FormField } from '@/components/ui/label';
import { useI18n } from '@/i18n/I18nProvider';
import { DialogShell, useSubmitError } from '../assets/AssetDialogs';
import { serviceStatus } from './repair-ui';

interface Props {
  repair: RepairDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function TechnicianSelect({ repair, value, onChange, optional }: { repair: RepairDetail; value: string; onChange: (id: string) => void; optional?: boolean }) {
  const { t } = useI18n();
  const technicians = useTechnicians(repair.warehouseId);
  return (
    <FormField id="repair-technician" label={t('repair.technician')} required={!optional}>
      <Select id="repair-technician" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{optional ? t('repair.unassigned') : '—'}</option>
        {technicians.data?.map((x) => (
          <option key={x.id} value={x.id}>
            {x.fullName}
            {x.employeeCode ? ` (${x.employeeCode})` : ''} · {x.activeRepairs}
          </option>
        ))}
      </Select>
    </FormField>
  );
}

const ACTION_LABEL: Record<SimpleRepairAction, 'repair.action.receive' | 'repair.action.diagnose' | 'repair.action.waitParts' | 'repair.action.close'> = {
  receive: 'repair.action.receive',
  diagnose: 'repair.action.diagnose',
  'wait-parts': 'repair.action.waitParts',
  close: 'repair.action.close',
};

export function SimpleActionDialog({ repair, action, open, onOpenChange }: Props & { action: SimpleRepairAction }) {
  const { t } = useI18n();
  const { can } = useAuth();
  const run = useSimpleRepairAction(repair.id);
  const { error, setError, handle } = useSubmitError();
  const [remark, setRemark] = useState('');
  const [technicianId, setTechnicianId] = useState(repair.technicianId ?? '');
  const label = t(ACTION_LABEL[action]);
  const pickTechnician = action === 'receive' && can('repair.assign');

  const submit = () => {
    setError(null);
    run.mutate(
      { action, remark, technicianId: pickTechnician ? technicianId : undefined },
      {
        onSuccess: () => {
          toast.success(t('repair.done', { action: label }));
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
      title={`${label} · ${repair.repairNo}`}
      description={action === 'close' ? t('repair.closeHint', { status: t(`assetStatus.${serviceStatus(repair.holderId, repair.assetCondition)}`) }) : undefined}
      error={error}
      pending={run.isPending}
      submitLabel={label}
      onSubmit={submit}
    >
      {pickTechnician && <TechnicianSelect repair={repair} value={technicianId} onChange={setTechnicianId} optional />}
      <FormField id="repair-remark" label={t('repair.remark')}>
        <Textarea id="repair-remark" rows={2} value={remark} onChange={(e) => setRemark(e.target.value)} maxLength={1000} />
      </FormField>
    </DialogShell>
  );
}

export function AssignDialog({ repair, open, onOpenChange }: Props) {
  const { t } = useI18n();
  const assign = useAssignRepair(repair.id);
  const { error, setError, handle } = useSubmitError();
  const [technicianId, setTechnicianId] = useState(repair.technicianId ?? '');
  const [remark, setRemark] = useState('');

  const submit = () => {
    setError(null);
    if (!technicianId) return setError(t('repair.technician'));
    assign.mutate(
      { technicianId, remark },
      {
        onSuccess: () => {
          toast.success(t('repair.done', { action: t('repair.action.assign') }));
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
      title={`${t('repair.action.assign')} · ${repair.repairNo}`}
      error={error}
      pending={assign.isPending}
      submitLabel={t('repair.action.assign')}
      onSubmit={submit}
    >
      <TechnicianSelect repair={repair} value={technicianId} onChange={setTechnicianId} />
      <FormField id="assign-remark" label={t('repair.remark')}>
        <Textarea id="assign-remark" rows={2} value={remark} onChange={(e) => setRemark(e.target.value)} maxLength={1000} />
      </FormField>
    </DialogShell>
  );
}

export function StartDialog({ repair, open, onOpenChange }: Props) {
  const { t } = useI18n();
  const start = useStartRepair(repair.id);
  const suppliers = useSuppliers({ page: 1, pageSize: 100, isActive: true, sort: 'name:asc' }, open);
  const { error, setError, handle } = useSubmitError();
  const [vendorName, setVendorName] = useState(repair.vendorName ?? '');
  const [supplierId, setSupplierId] = useState(repair.supplierId ?? '');
  const [warranty, setWarranty] = useState(repair.isWarrantyClaim);
  const [remark, setRemark] = useState('');

  const submit = () => {
    setError(null);
    start.mutate(
      { vendorName: vendorName.trim() || null, supplierId: supplierId || null, isWarrantyClaim: warranty, remark: remark.trim() || null },
      {
        onSuccess: () => {
          toast.success(t('repair.done', { action: t('repair.action.start') }));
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
      title={`${t('repair.action.start')} · ${repair.repairNo}`}
      error={error}
      pending={start.isPending}
      submitLabel={t('repair.action.start')}
      onSubmit={submit}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id="start-supplier" label={t('repair.supplier')}>
          <Select id="start-supplier" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
            <option value="">—</option>
            {suppliers.data?.data.map((s) => (
              <option key={s.id} value={s.id}>
                {s.code} · {s.name}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField id="start-vendor" label={t('repair.vendor')}>
          <Input id="start-vendor" value={vendorName} onChange={(e) => setVendorName(e.target.value)} maxLength={200} />
        </FormField>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={warranty} onChange={(e) => setWarranty(e.target.checked)} />
        {t('repair.warrantyClaim')}
      </label>
      <FormField id="start-remark" label={t('repair.remark')}>
        <Textarea id="start-remark" rows={2} value={remark} onChange={(e) => setRemark(e.target.value)} maxLength={1000} />
      </FormField>
    </DialogShell>
  );
}

export function CompleteDialog({ repair, open, onOpenChange }: Props) {
  const { t } = useI18n();
  const complete = useCompleteRepair(repair.id);
  const { error, setError, handle } = useSubmitError();
  const [outcome, setOutcome] = useState<RepairOutcome>('REPAIRED');
  const [condition, setCondition] = useState<AssetCondition>('GOOD');
  const [result, setResult] = useState('');
  const [resultError, setResultError] = useState<string>();

  const submit = () => {
    setError(null);
    if (result.trim().length < 3) return setResultError(t('asset.minChars', { count: 3 }));
    setResultError(undefined);
    complete.mutate(
      { outcome, conditionAfter: condition, result: result.trim() },
      {
        onSuccess: () => {
          toast.success(t('repair.done', { action: t('repair.action.complete') }));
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
      title={`${t('repair.action.complete')} · ${repair.repairNo}`}
      description={t('repair.completeHint')}
      error={error}
      pending={complete.isPending}
      submitLabel={t('repair.action.complete')}
      onSubmit={submit}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id="complete-outcome" label={t('repair.outcome')} required>
          <Select
            id="complete-outcome"
            value={outcome}
            onChange={(e) => {
              const next = e.target.value as RepairOutcome;
              setOutcome(next);
              setCondition(next === 'REPAIRED' ? 'GOOD' : 'BROKEN');
            }}
          >
            {REPAIR_OUTCOMES.map((o) => (
              <option key={o} value={o}>
                {t(`repairOutcome.${o}`)}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField id="complete-condition" label={t('repair.conditionAfter')} required>
          <Select id="complete-condition" value={condition} onChange={(e) => setCondition(e.target.value as AssetCondition)}>
            {ASSET_CONDITIONS.filter((c) => c !== 'NEW').map((c) => (
              <option key={c} value={c}>
                {t(`condition.${c}`)}
              </option>
            ))}
          </Select>
        </FormField>
      </div>
      <FormField id="complete-result" label={t('repair.result')} error={resultError} required>
        <Textarea id="complete-result" rows={3} value={result} onChange={(e) => setResult(e.target.value)} aria-invalid={!!resultError} maxLength={2000} />
      </FormField>
    </DialogShell>
  );
}

export function CancelDialog({ repair, open, onOpenChange }: Props) {
  const { t } = useI18n();
  const cancel = useCancelRepair(repair.id);
  const { error, setError, handle } = useSubmitError();
  const [reason, setReason] = useState('');
  const [fieldError, setFieldError] = useState<string>();

  const submit = () => {
    setError(null);
    if (reason.trim().length < 3) return setFieldError(t('asset.minChars', { count: 3 }));
    setFieldError(undefined);
    cancel.mutate(reason.trim(), {
      onSuccess: () => {
        toast.success(t('repair.done', { action: t('repair.action.cancel') }));
        onOpenChange(false);
      },
      onError: handle,
    });
  };

  return (
    <DialogShell
      open={open}
      onOpenChange={onOpenChange}
      title={`${t('repair.action.cancel')} · ${repair.repairNo}`}
      description={t('repair.closeHint', { status: t(`assetStatus.${serviceStatus(repair.holderId, repair.assetCondition)}`) })}
      error={error}
      pending={cancel.isPending}
      submitLabel={t('repair.action.cancel')}
      destructive
      onSubmit={submit}
    >
      <FormField id="cancel-reason" label={t('repair.cancelReason')} error={fieldError} required>
        <Textarea id="cancel-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={!!fieldError} maxLength={500} />
      </FormField>
    </DialogShell>
  );
}
