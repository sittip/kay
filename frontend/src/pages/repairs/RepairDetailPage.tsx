// File: frontend/src/pages/repairs/RepairDetailPage.tsx
// /repairs/:id — one repair request: asset and problem, who / when / due, workflow buttons (only those
// the API allows now), status history, repair logs with replaced parts (no price), and photos / files
// tagged before / after repair.
import { ArrowLeft, ArrowRight, FileText, Paperclip, Plus, Trash2, Upload, X } from 'lucide-react';
import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { toast } from 'sonner';
import { isApiError } from '@/api/client';
import {
  useAddRepairLog,
  useRemoveRepairAttachment,
  useRepairAttachments,
  useRepairRequest,
  useUploadRepairAttachment,
  type AttachmentTag,
  type RepairDetail,
  type SimpleRepairAction,
} from '@/api/repairs';
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_TYPES, type AttachmentMime } from '@/api/stock';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, PageHeader, Skeleton } from '@/components/ui/feedback';
import { Input, Textarea } from '@/components/ui/input';
import { FormField } from '@/components/ui/label';
import { useI18n } from '@/i18n/I18nProvider';
import { formatDateTime } from '@/lib/date';
import { toastError } from '@/lib/errors';
import { cn } from '@/lib/utils';
import { AssetStatusBadge, RepairPriorityBadge, RepairStatusBadge } from '../assets/AssetComponents';
import { AssignDialog, CancelDialog, CompleteDialog, SimpleActionDialog, StartDialog } from './RepairDialogs';
import { cleanParts, emptyPart, type PartRow } from './repair-ui';

type DialogName = SimpleRepairAction | 'assign' | 'start' | 'complete' | 'cancel' | null;

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm">{children || '—'}</dd>
    </div>
  );
}

export function RepairDetailPage() {
  const { id = '' } = useParams();
  const { t } = useI18n();
  const repair = useRepairRequest(id);
  const [dialog, setDialog] = useState<DialogName>(null);

  if (repair.isPending) return <Skeleton className="h-64" />;
  if (repair.error || !repair.data) return <Alert variant="error">{repair.error?.message ?? t('common.notFound')}</Alert>;
  const r = repair.data;
  const close = (open: boolean) => !open && setDialog(null);

  return (
    <>
      <Link to="/repairs" className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" />
        {t('repair.title')}
      </Link>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-mono">{r.repairNo}</span>
            <RepairStatusBadge status={r.status} />
            <RepairPriorityBadge priority={r.priority} />
            {r.overdue && <Badge variant="destructive">{t('repair.overdue')}</Badge>}
          </span>
        }
        description={r.legacyNo ? t('repair.legacyNo', { no: r.legacyNo }) : `${r.assetCode} · SN ${r.serialNumber}`}
        actions={<Actions repair={r} onOpen={setDialog} />}
      />

      <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
        <div className="space-y-4">
          <Info repair={r} />
          <Logs repair={r} />
          <Attachments repair={r} />
        </div>
        <StatusHistory repair={r} />
      </div>

      {(dialog === 'receive' || dialog === 'wait-parts' || dialog === 'close') && <SimpleActionDialog repair={r} action={dialog} open onOpenChange={close} />}
      {dialog === 'assign' && <AssignDialog repair={r} open onOpenChange={close} />}
      {dialog === 'start' && <StartDialog repair={r} open onOpenChange={close} />}
      {dialog === 'complete' && <CompleteDialog repair={r} open onOpenChange={close} />}
      {dialog === 'cancel' && <CancelDialog repair={r} open onOpenChange={close} />}
    </>
  );
}

function Actions({ repair, onOpen }: { repair: RepairDetail; onOpen: (d: DialogName) => void }) {
  const { t } = useI18n();
  const x = repair.actions;
  return (
    <>
      {x.receive && <Button onClick={() => onOpen('receive')}>{t('repair.action.receive')}</Button>}
      {x.start && <Button onClick={() => onOpen('start')}>{t('repair.action.start')}</Button>}
      {x.complete && <Button onClick={() => onOpen('complete')}>{t('repair.action.complete')}</Button>}
      {x.close && <Button onClick={() => onOpen('close')}>{t('repair.action.close')}</Button>}
      {x.waitParts && (
        <Button variant="outline" onClick={() => onOpen('wait-parts')}>
          {t('repair.action.waitParts')}
        </Button>
      )}
      {x.assign && (
        <Button variant="outline" onClick={() => onOpen('assign')}>
          {t('repair.action.assign')}
        </Button>
      )}
      {x.cancel && (
        <Button variant="destructive" onClick={() => onOpen('cancel')}>
          {t('repair.action.cancel')}
        </Button>
      )}
    </>
  );
}

function Info({ repair: r }: { repair: RepairDetail }) {
  const { t, pick, locale } = useI18n();
  return (
    <Card>
      <CardContent className="pt-5">
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label={t('repair.asset')}>
            <Link to={`/assets/${r.assetId}`} className="font-mono text-navy-700 hover:underline">
              {r.assetCode}
            </Link>
            <span className="ml-2 align-middle">
              <AssetStatusBadge status={r.assetStatus} />
            </span>
            <span className="block text-xs text-muted-foreground">
              {pick(r.productName, r.productNameTh)} · SN {r.serialNumber}
            </span>
            {r.holderName && <span className="block text-xs text-muted-foreground">{r.holderName}</span>}
          </Field>
          <Field label={t('repair.problemType')}>{t(`problemType.${r.problemType}`)}</Field>
          <Field label={t('stock.warehouse')}>{r.warehouseCode}</Field>
          <div className="sm:col-span-2 lg:col-span-3">
            <Field label={t('repair.problemDetail')}>
              <span className="whitespace-pre-line">{r.problemDetail}</span>
            </Field>
          </div>
          <Field label={t('repair.reporter')}>
            {r.reporterName}
            {r.departmentName && <span className="block text-xs text-muted-foreground">{r.departmentName}</span>}
            <span className="block text-xs text-muted-foreground">{formatDateTime(r.reportedAt, locale)}</span>
          </Field>
          <Field label={t('repair.technician')}>{r.technicianName ?? <span className="text-muted-foreground">{t('repair.unassigned')}</span>}</Field>
          <Field label={t('repair.dueAt')}>
            <span className={cn(r.overdue && 'font-medium text-destructive')}>{formatDateTime(r.dueAt, locale)}</span>
          </Field>
          {(r.supplierName || r.vendorName || r.isWarrantyClaim) && (
            <Field label={t('repair.vendor')}>
              {r.supplierName ?? r.vendorName}
              {r.isWarrantyClaim && <span className="block text-xs text-muted-foreground">{t('repair.warrantyClaim')}</span>}
            </Field>
          )}
          {r.outcome && (
            <>
              <Field label={t('repair.outcome')}>
                {t(`repairOutcome.${r.outcome}`)}
                {r.conditionAfter && <span className="block text-xs text-muted-foreground">{t(`condition.${r.conditionAfter}`)}</span>}
              </Field>
              <div className="sm:col-span-2">
                <Field label={t('repair.result')}>{r.result && <span className="whitespace-pre-line">{r.result}</span>}</Field>
              </div>
            </>
          )}
          {r.cancelReason && (
            <div className="sm:col-span-2 lg:col-span-3">
              <Field label={t('repair.cancelReason')}>{r.cancelReason}</Field>
            </div>
          )}
        </dl>
      </CardContent>
    </Card>
  );
}

function StatusHistory({ repair }: { repair: RepairDetail }) {
  const { t, locale } = useI18n();
  return (
    <Card className="h-fit">
      <CardHeader>
        <CardTitle>{t('repair.timeline')}</CardTitle>
      </CardHeader>
      <CardContent>
        <ol aria-label={t('repair.timeline')}>
          {repair.statusHistory.map((h, i) => (
            <li key={h.id} className="relative flex gap-3 pb-4 last:pb-0" data-testid="repair-status-entry">
              {i < repair.statusHistory.length - 1 && <span className="absolute left-[7px] top-4 h-full w-px bg-border" aria-hidden />}
              <span className="mt-1 size-[15px] shrink-0 rounded-full border-2 border-card bg-navy-400 ring-1 ring-border" aria-hidden />
              <div className="min-w-0 flex-1 text-sm">
                <p className="flex flex-wrap items-center gap-1 font-medium">
                  {h.fromStatus && (
                    <>
                      <span className="font-normal text-muted-foreground">{t(`repairStatus.${h.fromStatus}`)}</span>
                      <ArrowRight className="size-3 text-muted-foreground" />
                    </>
                  )}
                  {t(`repairStatus.${h.toStatus}`)}
                </p>
                {h.remark && <p className="text-muted-foreground">{h.remark}</p>}
                <p className="text-xs text-muted-foreground">
                  {formatDateTime(h.changedAt, locale)} · {h.changedByName}
                </p>
              </div>
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}

function Logs({ repair }: { repair: RepairDetail }) {
  const { t, locale } = useI18n();
  const [adding, setAdding] = useState(false);
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between">
        <CardTitle>{t('repair.logs')}</CardTitle>
        {repair.actions.log && !adding && (
          <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
            <Plus />
            {t('repair.addLog')}
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {adding && <LogForm repairId={repair.id} onDone={() => setAdding(false)} />}
        {repair.logs.length === 0 && !adding ? (
          <p className="text-sm text-muted-foreground">{t('repair.noLogs')}</p>
        ) : (
          <ul className="divide-y">
            {repair.logs.map((log) => (
              <li key={log.id} className="space-y-1 py-3 text-sm" data-testid="repair-log">
                <p className="text-xs text-muted-foreground">
                  {formatDateTime(log.inspectedAt, locale)} · {log.performedByName}
                </p>
                {log.findings && (
                  <p>
                    <span className="text-muted-foreground">{t('repair.findings')}: </span>
                    {log.findings}
                  </p>
                )}
                {log.actionTaken && (
                  <p>
                    <span className="text-muted-foreground">{t('repair.actionTaken')}: </span>
                    {log.actionTaken}
                  </p>
                )}
                {log.result && (
                  <p>
                    <span className="text-muted-foreground">{t('repair.result')}: </span>
                    {log.result}
                  </p>
                )}
                {log.remarks && <p className="text-muted-foreground">{log.remarks}</p>}
                {log.parts.length > 0 && (
                  <ul className="mt-1 flex flex-wrap gap-1" aria-label={t('repair.parts')}>
                    {log.parts.map((p) => (
                      <li key={p.id}>
                        <Badge variant="outline">
                          {p.partName} × {p.quantity}
                          {p.unit ? ` ${p.unit}` : ''}
                          {p.productSku ? ` · ${p.productSku}` : ''}
                        </Badge>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function LogForm({ repairId, onDone }: { repairId: string; onDone: () => void }) {
  const { t } = useI18n();
  const add = useAddRepairLog(repairId);
  const [findings, setFindings] = useState('');
  const [actionTaken, setActionTaken] = useState('');
  const [result, setResult] = useState('');
  const [rows, setRows] = useState<PartRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<number, 'name' | 'quantity'>>({});

  const setRow = (i: number, patch: Partial<PartRow>) => setRows((all) => all.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const { parts, errors } = cleanParts(rows);
    setRowErrors(errors);
    setError(null);
    if (Object.keys(errors).length) return;
    if (![findings, actionTaken, result].some((v) => v.trim()) && parts.length === 0) return setError(t('repair.logNeedsContent'));
    add.mutate(
      { findings: findings.trim() || null, actionTaken: actionTaken.trim() || null, result: result.trim() || null, parts },
      {
        onSuccess: () => {
          toast.success(t('repair.logAdded'));
          onDone();
        },
        onError: (err) => {
          if (isApiError(err)) setError((err as Error).message);
          else toastError(err, (id) => t('common.requestId', { id }));
        },
      },
    );
  };

  return (
    <form onSubmit={submit} className="space-y-3 rounded-lg border p-3" noValidate aria-label={t('repair.addLog')}>
      {error && <Alert variant="error">{error}</Alert>}
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id="log-findings" label={t('repair.findings')}>
          <Textarea id="log-findings" rows={2} value={findings} onChange={(e) => setFindings(e.target.value)} maxLength={2000} />
        </FormField>
        <FormField id="log-action" label={t('repair.actionTaken')}>
          <Textarea id="log-action" rows={2} value={actionTaken} onChange={(e) => setActionTaken(e.target.value)} maxLength={2000} />
        </FormField>
      </div>
      <FormField id="log-result" label={t('repair.result')}>
        <Input id="log-result" value={result} onChange={(e) => setResult(e.target.value)} maxLength={2000} />
      </FormField>
      <div className="space-y-2">
        <p className="text-sm font-medium">{t('repair.parts')}</p>
        {rows.map((row, i) => (
          <div key={i} className="grid grid-cols-[1fr_90px_90px_auto] gap-2" data-testid={`part-${i}`}>
            <Input
              aria-label={t('repair.partName')}
              placeholder={t('repair.partName')}
              value={row.partName}
              onChange={(e) => setRow(i, { partName: e.target.value })}
              aria-invalid={rowErrors[i] === 'name'}
              maxLength={200}
            />
            <Input
              aria-label={t('repair.partQty')}
              inputMode="decimal"
              value={row.quantity}
              onChange={(e) => setRow(i, { quantity: e.target.value })}
              aria-invalid={rowErrors[i] === 'quantity'}
            />
            <Input aria-label={t('repair.partUnit')} placeholder={t('repair.partUnit')} value={row.unit} onChange={(e) => setRow(i, { unit: e.target.value })} maxLength={50} />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t('repair.removePart', { name: row.partName || String(i + 1) })}
              onClick={() => setRows((all) => all.filter((_, j) => j !== i))}
            >
              <X />
            </Button>
          </div>
        ))}
        <Button type="button" variant="outline" size="sm" onClick={() => setRows((all) => [...all, emptyPart()])} disabled={rows.length >= 50}>
          <Plus />
          {t('repair.addPart')}
        </Button>
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onDone}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" disabled={add.isPending}>
          {add.isPending ? t('common.saving') : t('common.save')}
        </Button>
      </div>
    </form>
  );
}

function Attachments({ repair }: { repair: RepairDetail }) {
  const { t, locale } = useI18n();
  const files = useRepairAttachments(repair.id);
  const upload = useUploadRepairAttachment(repair.id);
  const remove = useRemoveRepairAttachment(repair.id);
  const input = useRef<HTMLInputElement>(null);
  const [tag, setTag] = useState<AttachmentTag>('BEFORE');
  const canAttach = repair.actions.attach;

  const pickFile = (next: AttachmentTag) => {
    setTag(next);
    input.current?.click();
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    if (!ATTACHMENT_TYPES.includes(file.type as AttachmentMime)) return toast.error(t('attachments.badType'));
    if (file.size > ATTACHMENT_MAX_BYTES) return toast.error(t('attachments.tooLarge'));
    try {
      await upload.mutateAsync({ file, tag });
      toast.success(t('attachments.uploaded'));
    } catch (err) {
      toastError(err, (id) => t('common.requestId', { id }));
    } finally {
      if (input.current) input.current.value = '';
    }
  };

  const done = repair.status === 'COMPLETED' || repair.status === 'UNDER_REPAIR' || repair.status === 'WAITING_PARTS';

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle className="flex items-center gap-2">
          <Paperclip className="size-4" />
          {t('repair.attachments')}
        </CardTitle>
        {canAttach && (
          <div className="flex gap-2">
            <input ref={input} type="file" className="hidden" accept={ATTACHMENT_TYPES.join(',')} onChange={(e) => void onFile(e.target.files?.[0])} aria-label={t('attachments.add')} />
            <Button variant="outline" size="sm" onClick={() => pickFile('BEFORE')} disabled={upload.isPending}>
              <Upload />
              {t('repair.uploadBefore')}
            </Button>
            {done && (
              <Button variant="outline" size="sm" onClick={() => pickFile('AFTER')} disabled={upload.isPending}>
                <Upload />
                {t('repair.uploadAfter')}
              </Button>
            )}
          </div>
        )}
      </CardHeader>
      <CardContent>
        {files.isPending ? (
          <Skeleton className="h-12" />
        ) : files.error ? (
          <Alert variant="error">{files.error.message}</Alert>
        ) : files.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('attachments.empty')}</p>
        ) : (
          <ul className="divide-y">
            {files.data.map((a) => (
              <li key={a.id} className="flex items-center gap-3 py-2">
                <FileText className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    {a.downloadUrl ? (
                      <a href={a.downloadUrl} target="_blank" rel="noreferrer" className="truncate text-sm text-navy-700 hover:underline">
                        {a.fileName}
                      </a>
                    ) : (
                      <span className="truncate text-sm">{a.fileName}</span>
                    )}
                    {a.tag && <Badge variant={a.tag === 'AFTER' ? 'success' : 'outline'}>{t(`repair.tag.${a.tag}`)}</Badge>}
                  </span>
                  <p className="text-xs text-muted-foreground">
                    {(a.sizeBytes / 1024).toFixed(0)} KB · {a.uploadedByName} · {formatDateTime(a.uploadedAt, locale)}
                  </p>
                </div>
                {canAttach && (
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t('attachments.remove', { name: a.fileName })}
                    disabled={remove.isPending}
                    onClick={() => {
                      if (window.confirm(t('attachments.confirmRemove', { name: a.fileName }))) {
                        remove.mutate(a.id, { onError: (err) => toastError(err, (id) => t('common.requestId', { id })) });
                      }
                    }}
                  >
                    <Trash2 />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
