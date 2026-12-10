// File: frontend/src/pages/assets/AssetDetailPage.tsx
// /assets/:id — one asset: where it is / who holds it, warranty, purchase, open repair, actions
// (edit, repair, mark damaged / usable, dispose), QR label and timeline / assignments / repairs.
import { ArrowLeft, ArrowRight, CheckCircle2, CircleAlert, Pencil, QrCode as QrIcon, Trash2, Wrench } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import {
  useAsset,
  useAssetAssignments,
  useAssetHistory,
  useAssetRepairs,
  type AssetDetail,
  type AssetHistoryEntry,
} from '@/api/assets';
import { QrCode } from '@/components/qr/QrCode';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, PageHeader, Skeleton } from '@/components/ui/feedback';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useI18n } from '@/i18n/I18nProvider';
import { formatDate, formatDateTime } from '@/lib/date';
import { formatMoney } from '@/lib/number';
import { cn } from '@/lib/utils';
import { AssetStatusBadge, ConditionBadge, RepairStatusBadge, WarrantyBadge } from './AssetComponents';
import { CancelRepairDialog, CompleteRepairDialog, DisposeDialog, EditAssetDialog, SendRepairDialog, StatusDialog } from './AssetDialogs';
import { labelsHref } from './asset-ui';

type DialogName = 'edit' | 'repair' | 'complete' | 'cancelRepair' | 'damaged' | 'inStock' | 'dispose' | null;
type Tab = 'history' | 'assignments' | 'repairs';

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm">{children || '—'}</dd>
    </div>
  );
}

export function AssetDetailPage() {
  const { id = '' } = useParams();
  const { t, locale } = useI18n();
  const asset = useAsset(id);
  const [dialog, setDialog] = useState<DialogName>(null);
  const [tab, setTab] = useState<Tab>('history');

  if (asset.isPending) return <Skeleton className="h-64" />;
  if (asset.error || !asset.data) return <Alert variant="error">{asset.error?.message ?? t('common.notFound')}</Alert>;
  const a = asset.data;
  const close = (open: boolean) => !open && setDialog(null);

  return (
    <>
      <Link to="/assets" className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" />
        {t('asset.title')}
      </Link>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-mono">{a.assetCode}</span>
            <AssetStatusBadge status={a.status} />
            <ConditionBadge condition={a.condition} />
          </span>
        }
        description={`${a.sku} · SN ${a.serialNumber}`}
        actions={<Actions asset={a} onOpen={setDialog} />}
      />

      <div className="grid gap-4 lg:grid-cols-[1fr_260px]">
        <div className="space-y-4">
          {a.openRepair && (
            <Alert variant="warning" title={t('repair.openTitle', { no: a.openRepair.repairNo })}>
              <p>{a.openRepair.problem}</p>
              <p className="text-xs">
                {t('repair.sentAtBy', { date: formatDate(a.openRepair.sentAt, locale), name: a.openRepair.createdByName })}
                {a.openRepair.vendorName || a.openRepair.supplierName ? ` · ${a.openRepair.supplierName ?? a.openRepair.vendorName}` : ''}
              </p>
              {a.actions.completeRepair && (
                <div className="mt-2 flex gap-2">
                  <Button size="sm" onClick={() => setDialog('complete')}>
                    <CheckCircle2 />
                    {t('repair.complete')}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setDialog('cancelRepair')}>
                    {t('repair.cancel')}
                  </Button>
                </div>
              )}
            </Alert>
          )}
          {a.status === 'DISPOSED' && (
            <Alert variant="info" title={t('asset.disposedTitle')}>
              {t(`disposal.${a.disposalMethod ?? 'SCRAPPED'}`)} · {formatDateTime(a.disposedAt, locale)}
              {a.disposalReason ? ` · ${a.disposalReason}` : ''}
              {a.disposalTransactionId && (
                <>
                  {' · '}
                  <Link to={`/stock-transactions/${a.disposalTransactionId}`} className="font-mono text-navy-700 hover:underline">
                    {a.disposalTransactionNo}
                  </Link>
                </>
              )}
            </Alert>
          )}
          <AssetInfo asset={a} />
          <Card>
            <div className="flex gap-1 border-b px-4 pt-3" role="tablist">
              {(['history', 'assignments', 'repairs'] as Tab[]).map((name) => (
                <button
                  key={name}
                  type="button"
                  role="tab"
                  aria-selected={tab === name}
                  onClick={() => setTab(name)}
                  className={cn(
                    '-mb-px border-b-2 px-3 py-2 text-sm',
                    tab === name ? 'border-navy-700 font-medium text-navy-900' : 'border-transparent text-muted-foreground hover:text-foreground',
                  )}
                >
                  {t(`asset.tab.${name}`)}
                </button>
              ))}
            </div>
            {tab === 'history' && <Timeline id={a.id} />}
            {tab === 'assignments' && <Assignments id={a.id} />}
            {tab === 'repairs' && <Repairs id={a.id} />}
          </Card>
        </div>

        <Card className="h-fit">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <QrIcon className="size-4" />
              {t('asset.qrLabel')}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col items-center gap-3">
            <QrCode value={a.qrCode} className="size-40" title={a.qrCode} />
            <p className="font-mono text-sm font-semibold">{a.assetCode}</p>
            <Button variant="outline" size="sm" asChild>
              <Link to={labelsHref([a.id])} target="_blank">
                {t('asset.printLabel')}
              </Link>
            </Button>
          </CardContent>
        </Card>
      </div>

      {dialog === 'edit' && <EditAssetDialog asset={a} open onOpenChange={close} />}
      {dialog === 'repair' && <SendRepairDialog asset={a} open onOpenChange={close} />}
      {dialog === 'complete' && a.openRepair && <CompleteRepairDialog repair={a.openRepair} open onOpenChange={close} />}
      {dialog === 'cancelRepair' && a.openRepair && <CancelRepairDialog repair={a.openRepair} open onOpenChange={close} />}
      {dialog === 'damaged' && <StatusDialog asset={a} target="DAMAGED" open onOpenChange={close} />}
      {dialog === 'inStock' && <StatusDialog asset={a} target="IN_STOCK" open onOpenChange={close} />}
      {dialog === 'dispose' && <DisposeDialog asset={a} open onOpenChange={close} />}
    </>
  );
}

function Actions({ asset, onOpen }: { asset: AssetDetail; onOpen: (d: DialogName) => void }) {
  const { t } = useI18n();
  const x = asset.actions;
  return (
    <>
      {x.edit && (
        <Button variant="outline" onClick={() => onOpen('edit')}>
          <Pencil />
          {t('common.edit')}
        </Button>
      )}
      {x.repair && (
        <Button variant="outline" onClick={() => onOpen('repair')}>
          <Wrench />
          {t('repair.send')}
        </Button>
      )}
      {x.markDamaged && (
        <Button variant="outline" onClick={() => onOpen('damaged')}>
          <CircleAlert />
          {t('asset.markDamaged')}
        </Button>
      )}
      {x.markInStock && (
        <Button variant="outline" onClick={() => onOpen('inStock')}>
          <CheckCircle2 />
          {t('asset.markInStock')}
        </Button>
      )}
      {x.dispose && (
        <Button variant="destructive" onClick={() => onOpen('dispose')}>
          <Trash2 />
          {t('asset.dispose')}
        </Button>
      )}
    </>
  );
}

function AssetInfo({ asset: a }: { asset: AssetDetail }) {
  const { t, pick, locale } = useI18n();
  return (
    <Card>
      <CardContent className="pt-5">
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label={t('asset.product')}>
            <Link to={`/products/${a.productId}`} className="text-navy-700 hover:underline">
              {pick(a.productName, a.productNameTh)}
            </Link>
            <span className="block font-mono text-xs text-muted-foreground">
              {a.sku}
              {a.categoryName ? ` · ${a.categoryName}` : ''}
            </span>
          </Field>
          <Field label={t('asset.serial')}>
            <span className="font-mono">{a.serialNumber}</span>
          </Field>
          <Field label={t('asset.barcode')}>{a.barcode && <span className="font-mono">{a.barcode}</span>}</Field>
          {a.holderName ? (
            <>
              <Field label={t('asset.holder')}>
                {a.holderName}
                {a.holderEmployeeCode && <span className="text-muted-foreground"> ({a.holderEmployeeCode})</span>}
                {a.departmentName && <span className="block text-xs text-muted-foreground">{a.departmentName}</span>}
              </Field>
              <Field label={t('asset.assignedSince')}>
                {a.currentAssignment && (
                  <>
                    {formatDate(a.currentAssignment.assignedAt, locale)} ·{' '}
                    <Link to={`/stock-transactions/${a.currentAssignment.issueTransactionId}`} className="font-mono text-navy-700 hover:underline">
                      {a.currentAssignment.issueTransactionNo}
                    </Link>
                  </>
                )}
              </Field>
              <Field label={t('asset.expectedReturn')}>
                {a.currentAssignment?.expectedReturnAt && (
                  <span className={cn(a.currentAssignment.overdue && 'font-medium text-destructive')}>
                    {formatDate(a.currentAssignment.expectedReturnAt, locale)}
                    {a.currentAssignment.overdue && ` · ${t('asset.overdue')}`}
                  </span>
                )}
              </Field>
            </>
          ) : (
            <Field label={t('asset.location')}>
              {a.warehouseCode && (
                <>
                  {a.warehouseCode} · {a.warehouseName}
                  {a.locationCode && <span className="block font-mono text-xs">{a.locationCode}</span>}
                </>
              )}
            </Field>
          )}
          <Field label={t('asset.purchase')}>
            {formatMoney(a.purchaseCost, locale)}
            <span className="block text-xs text-muted-foreground">
              {a.purchaseDate ? formatDate(a.purchaseDate, locale) : ''}
              {a.supplierName ? ` · ${a.supplierName}` : ''}
            </span>
          </Field>
          <Field label={t('asset.warranty')}>
            {a.warrantyEnd ? (
              <>
                {a.warrantyStart ? `${formatDate(a.warrantyStart, locale)} – ` : ''}
                {formatDate(a.warrantyEnd, locale)}
                <span className="mt-1 block">
                  <WarrantyBadge state={a.warrantyState} daysLeft={a.warrantyDaysLeft} />
                </span>
              </>
            ) : (
              <WarrantyBadge state="NONE" daysLeft={null} />
            )}
          </Field>
          <Field label={t('asset.receipt')}>
            {a.receiptTransactionId && (
              <Link to={`/stock-transactions/${a.receiptTransactionId}`} className="font-mono text-navy-700 hover:underline">
                {a.receiptTransactionNo}
              </Link>
            )}
          </Field>
          {a.notes && (
            <div className="sm:col-span-2 lg:col-span-3">
              <Field label={t('asset.notes')}>
                <span className="whitespace-pre-line">{a.notes}</span>
              </Field>
            </div>
          )}
        </dl>
      </CardContent>
    </Card>
  );
}

function Timeline({ id }: { id: string }) {
  const { t, locale } = useI18n();
  const history = useAssetHistory(id);
  if (history.isPending) return <Skeleton className="m-4 h-32" />;
  if (history.error) return <Alert variant="error" className="m-4">{history.error.message}</Alert>;
  return (
    <ol className="space-y-0 p-4" aria-label={t('asset.tab.history')}>
      {history.data.map((h, i) => (
        <li key={h.id} className="relative flex gap-3 pb-5 last:pb-0" data-testid="timeline-entry">
          {i < history.data.length - 1 && <span className="absolute left-[7px] top-4 h-full w-px bg-border" aria-hidden />}
          <span className={cn('mt-1 size-[15px] shrink-0 rounded-full border-2 border-card ring-1 ring-border', EVENT_DOT[h.eventType] ?? 'bg-navy-300')} aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
              {t(`assetEvent.${h.eventType}`)}
              {h.fromStatus && h.toStatus && h.fromStatus !== h.toStatus && (
                <span className="inline-flex items-center gap-1 text-xs font-normal text-muted-foreground">
                  {t(`assetStatus.${h.fromStatus}`)} <ArrowRight className="size-3" /> {t(`assetStatus.${h.toStatus}`)}
                </span>
              )}
            </p>
            <TimelineDetails entry={h} />
            <p className="text-xs text-muted-foreground">
              {formatDateTime(h.occurredAt, locale)} · {h.performedByName}
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}

const EVENT_DOT: Partial<Record<AssetHistoryEntry['eventType'], string>> = {
  RECEIVED: 'bg-success',
  ASSIGNED: 'bg-navy-600',
  RETURNED: 'bg-navy-400',
  REPAIR_SENT: 'bg-warning',
  REPAIR_COMPLETED: 'bg-success',
  STATUS_CHANGED: 'bg-amber-400',
  DISPOSED: 'bg-destructive',
};

function TimelineDetails({ entry: h }: { entry: AssetHistoryEntry }) {
  const { t } = useI18n();
  const d = h.details as Record<string, unknown>;
  const parts: ReactNode[] = [];
  if (h.toHolderName) parts.push(t('asset.timeline.to', { name: h.toHolderName }));
  if (h.fromHolderName) parts.push(t('asset.timeline.from', { name: h.fromHolderName }));
  const where = h.toLocationCode ?? h.fromLocationCode;
  if (where && h.eventType !== 'STATUS_CHANGED' && h.eventType !== 'REPAIR_COMPLETED') parts.push(`${h.toWarehouseCode ?? h.fromWarehouseCode ?? ''} · ${where}`);
  if (typeof d.problem === 'string') parts.push(d.problem);
  if (typeof d.reason === 'string') parts.push(d.reason);
  if (typeof d.result === 'string' && d.result) parts.push(d.result);
  if (typeof d.method === 'string') parts.push(t(`disposal.${d.method as 'SOLD'}`));
  if (h.condition && (h.eventType === 'REPAIR_COMPLETED' || h.eventType === 'STATUS_CHANGED')) parts.push(t(`condition.${h.condition}`));
  if (h.eventType === 'UPDATED' && d.changes && typeof d.changes === 'object') {
    parts.push(Object.keys(d.changes as object).map((k) => t(`asset.field.${k as 'notes'}`)).join(', '));
  }
  const ref = h.transactionId ? (
    <Link to={`/stock-transactions/${h.transactionId}`} className="font-mono text-navy-700 hover:underline">
      {h.transactionNo}
    </Link>
  ) : h.repairNo ? (
    <span className="font-mono">{h.repairNo}</span>
  ) : null;
  if (!parts.length && !ref) return null;
  return (
    <p className="text-sm text-muted-foreground">
      {ref}
      {ref && parts.length > 0 && ' · '}
      {parts.join(' · ')}
    </p>
  );
}

function Assignments({ id }: { id: string }) {
  const { t, locale } = useI18n();
  const rows = useAssetAssignments(id);
  if (rows.isPending) return <Skeleton className="m-4 h-24" />;
  if (rows.error) return <Alert variant="error" className="m-4">{rows.error.message}</Alert>;
  if (!rows.data.length) return <p className="p-4 text-sm text-muted-foreground">{t('asset.noAssignments')}</p>;
  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t('asset.holder')}</TableHead>
            <TableHead>{t('asset.issuedOn')}</TableHead>
            <TableHead>{t('asset.expectedReturn')}</TableHead>
            <TableHead>{t('asset.returnedOn')}</TableHead>
            <TableHead>{t('asset.condition')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.data.map((r) => (
            <TableRow key={r.id}>
              <TableCell>
                {r.assigneeName}
                <p className="text-xs text-muted-foreground">{r.departmentName}</p>
              </TableCell>
              <TableCell className="whitespace-nowrap">
                {formatDate(r.assignedAt, locale)}
                <Link to={`/stock-transactions/${r.issueTransactionId}`} className="block font-mono text-xs text-navy-700 hover:underline">
                  {r.issueTransactionNo}
                </Link>
              </TableCell>
              <TableCell className={cn('whitespace-nowrap', r.overdue && 'text-destructive')}>{r.expectedReturnAt ? formatDate(r.expectedReturnAt, locale) : '—'}</TableCell>
              <TableCell className="whitespace-nowrap">
                {r.returnedAt ? formatDate(r.returnedAt, locale) : <span className="text-muted-foreground">{t('asset.stillHeld')}</span>}
              </TableCell>
              <TableCell className="text-xs">
                {t(`condition.${r.conditionOnIssue}`)}
                {r.conditionOnReturn && ` → ${t(`condition.${r.conditionOnReturn}`)}`}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function Repairs({ id }: { id: string }) {
  const { t, locale } = useI18n();
  const rows = useAssetRepairs(id);
  if (rows.isPending) return <Skeleton className="m-4 h-24" />;
  if (rows.error) return <Alert variant="error" className="m-4">{rows.error.message}</Alert>;
  if (!rows.data.length) return <p className="p-4 text-sm text-muted-foreground">{t('repair.none')}</p>;
  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t('repair.no')}</TableHead>
            <TableHead>{t('repair.problem')}</TableHead>
            <TableHead>{t('repair.sentAt')}</TableHead>
            <TableHead>{t('common.status')}</TableHead>
            <TableHead className="text-right">{t('repair.cost')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.data.map((r) => (
            <TableRow key={r.id}>
              <TableCell className="font-mono text-xs">{r.repairNo}</TableCell>
              <TableCell>
                {r.problem}
                {(r.supplierName || r.vendorName) && <p className="text-xs text-muted-foreground">{r.supplierName ?? r.vendorName}</p>}
                {r.result && <p className="text-xs text-muted-foreground">{r.result}</p>}
              </TableCell>
              <TableCell className="whitespace-nowrap">
                {formatDate(r.sentAt, locale)}
                {r.completedAt && <p className="text-xs text-muted-foreground">→ {formatDate(r.completedAt, locale)}</p>}
              </TableCell>
              <TableCell>
                <RepairStatusBadge status={r.status} />
                {r.isWarrantyClaim && <p className="mt-1 text-xs text-muted-foreground">{t('repair.warrantyClaim')}</p>}
              </TableCell>
              <TableCell className="text-right tabular-nums">{r.status === 'COMPLETED' ? formatMoney(r.cost, locale) : '—'}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

