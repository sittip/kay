// File: frontend/src/pages/stock/StockDocumentPage.tsx
// /stock-transactions/:id — a posted document: header, lines, attachments, print, and reversal
// (a REV document that mirrors every line; the original becomes REVERSED).
import { ArrowLeft, FileText, Paperclip, Printer, QrCode, Trash2, Undo2, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { isApiError } from '@/api/client';
import { useReverseDocument } from '@/api/movements';
import { ATTACHMENT_MAX_BYTES, newIdempotencyKey, ATTACHMENT_TYPES, useRemoveAttachment, useStockDocument, useUploadAttachment, type AttachmentMime, type StockDocumentDetail } from '@/api/stock';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Alert, PageHeader, Skeleton } from '@/components/ui/feedback';
import { Input, Textarea } from '@/components/ui/input';
import { FormField } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useI18n } from '@/i18n/I18nProvider';
import { formatDate, formatDateTime } from '@/lib/date';
import { toastError } from '@/lib/errors';
import { formatMoney, formatQty } from '@/lib/number';
import { labelsHref } from '../assets/asset-ui';
import { DocumentStatusBadge, DocumentTypeBadge } from './StockComponents';
import { todayBangkok } from './stock-form';

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm">{children || '—'}</dd>
    </div>
  );
}

export function DocumentHeaderFields({ doc }: { doc: StockDocumentDetail }) {
  const { t, pick, locale } = useI18n();
  return (
    <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <Field label={t('stock.documentDate')}>{formatDate(doc.transactionDate, locale)}</Field>
      <Field label={t('stock.warehouse')}>
        {doc.warehouseCode} · {pick(doc.warehouseName, doc.warehouseNameTh)}
      </Field>
      {doc.type === 'STOCK_IN' ? (
        <>
          <Field label={t('stockIn.supplier')}>{doc.supplierName && `${doc.supplierCode} · ${doc.supplierName}`}</Field>
          <Field label={t('stock.referenceDocNo')}>{doc.referenceDocNo}</Field>
        </>
      ) : doc.type === 'TRANSFER' ? (
        <>
          <Field label={t('transfer.toWarehouse')}>{doc.toWarehouseCode && `${doc.toWarehouseCode} · ${pick(doc.toWarehouseName, doc.toWarehouseNameTh)}`}</Field>
          <Field label={t('stock.referenceDocNo')}>{doc.referenceDocNo}</Field>
        </>
      ) : doc.type === 'RETURN' ? (
        <>
          <Field label={t('stockOut.requester')}>
            {doc.requesterName}
            {doc.requesterEmployeeCode && <span className="text-muted-foreground"> ({doc.requesterEmployeeCode})</span>}
          </Field>
          <Field label={t('stock.referenceDocNo')}>{doc.referenceDocNo}</Field>
        </>
      ) : doc.type === 'REVERSAL' ? (
        <>
          <Field label={t('reverse.of')}>
            {doc.reversalOfId && (
              <Link to={`/stock-transactions/${doc.reversalOfId}`} className="font-mono text-navy-700 hover:underline">
                {doc.reversalOfNo}
              </Link>
            )}
          </Field>
          <Field label={t('reverse.reason')}>{doc.reversalReason}</Field>
        </>
      ) : doc.type !== 'STOCK_OUT' ? (
        <Field label={t('stock.referenceDocNo')}>{doc.referenceDocNo}</Field>
      ) : (
        <>
          <Field label={t('stockOut.requester')}>
            {doc.requesterName}
            {doc.requesterEmployeeCode && <span className="text-muted-foreground"> ({doc.requesterEmployeeCode})</span>}
          </Field>
          <Field label={t('stockOut.department')}>{doc.departmentName && `${doc.departmentCode} · ${doc.departmentName}`}</Field>
          <Field label={t('stockOut.purpose')}>{doc.purpose}</Field>
          <Field label={t('stockOut.issuedBy')}>{doc.issuedByName}</Field>
          <Field label={t('stock.referenceDocNo')}>{doc.referenceDocNo}</Field>
        </>
      )}
      <Field label={t('stock.postedAt')}>
        {formatDateTime(doc.postedAt, locale)} · {doc.postedByName}
      </Field>
      <Field label={t('stock.remarks')}>{doc.remarks}</Field>
      {doc.reversedById && (
        <Field label={t('reverse.reversedBy')}>
          <Link to={`/stock-transactions/${doc.reversedById}`} className="font-mono text-navy-700 hover:underline">
            {doc.reversedByNo}
          </Link>
        </Field>
      )}
    </dl>
  );
}

export function DocumentLinesTable({ doc }: { doc: StockDocumentDetail }) {
  const { t, pick, locale } = useI18n();
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="w-10">#</TableHead>
          <TableHead>{t('product.product')}</TableHead>
          <TableHead>{t('stock.slotMove')}</TableHead>
          <TableHead>{t('stock.serialOrAsset')}</TableHead>
          <TableHead className="text-right">{t('stock.quantity')}</TableHead>
          <TableHead className="text-right">{t('stock.unitCost')}</TableHead>
          <TableHead className="text-right">{t('stock.lineTotal')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {doc.items.map((i) => (
          <TableRow key={i.id}>
            <TableCell className="tabular-nums">{i.lineNo}</TableCell>
            <TableCell>
              <p>{pick(i.productName, i.productNameTh)}</p>
              <p className="font-mono text-xs text-muted-foreground">{i.sku}</p>
            </TableCell>
            <TableCell className="font-mono text-xs whitespace-nowrap">
              {i.fromLocationCode && i.toLocationCode ? (
                <>
                  {i.fromLocationCode} → {i.toLocationCode}
                </>
              ) : i.toLocationCode ? (
                <>+ {i.toLocationCode}</>
              ) : (
                <>− {i.fromLocationCode}</>
              )}
            </TableCell>
            <TableCell className="text-xs">
              {i.assetCode && i.assetId && (
                <Link to={`/assets/${i.assetId}`} className="font-mono text-navy-700 hover:underline print:text-black print:no-underline">
                  {i.assetCode}
                </Link>
              )}
              {i.serialNumber && <p className="font-mono text-muted-foreground">SN {i.serialNumber}</p>}
              {i.expectedReturnAt && <p className="text-muted-foreground">{t('stockOut.returnBy', { date: formatDate(i.expectedReturnAt, locale) })}</p>}
              {i.condition && <p className="text-muted-foreground">{t('asset.condition')}: {t(`condition.${i.condition}`)}</p>}
              {i.reasonCode && (
                <p className="text-muted-foreground">
                  {t(`adjustReason.${i.reasonCode}` as 'adjustReason.OTHER')}
                  {i.qtyBefore !== null && i.qtyAfter !== null && ` · ${formatQty(i.qtyBefore, locale)} → ${formatQty(i.qtyAfter, locale)}`}
                </p>
              )}
              {doc.type === 'STOCK_OUT' && i.returnedQuantity !== '0' && <p className="text-muted-foreground">{t('return.returnedQty', { qty: formatQty(i.returnedQuantity, locale) })}</p>}
            </TableCell>
            <TableCell className="text-right tabular-nums whitespace-nowrap">
              {formatQty(i.quantity, locale)} <span className="text-xs text-muted-foreground">{pick(i.unitName, null) || i.unitCode}</span>
            </TableCell>
            <TableCell className="text-right tabular-nums">{formatMoney(i.unitCost, locale)}</TableCell>
            <TableCell className="text-right tabular-nums">{formatMoney(i.totalCost, locale)}</TableCell>
          </TableRow>
        ))}
        <TableRow className="font-medium">
          <TableCell colSpan={4} className="text-right">
            {t('stock.total')}
          </TableCell>
          <TableCell className="text-right tabular-nums">{formatQty(doc.totalQuantity, locale)}</TableCell>
          <TableCell />
          <TableCell className="text-right tabular-nums">{formatMoney(doc.totalValue, locale)}</TableCell>
        </TableRow>
      </TableBody>
    </Table>
  );
}

function Attachments({ doc }: { doc: StockDocumentDetail }) {
  const { t, locale } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const upload = useUploadAttachment(doc.id);
  const remove = useRemoveAttachment(doc.id);

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    if (!ATTACHMENT_TYPES.includes(file.type as AttachmentMime)) return toast.error(t('attachments.badType'));
    if (file.size > ATTACHMENT_MAX_BYTES) return toast.error(t('attachments.tooLarge'));
    try {
      await upload.mutateAsync({ file });
      toast.success(t('attachments.uploaded'));
    } catch (err) {
      toastError(err, (id) => t('common.requestId', { id }));
    } finally {
      if (input.current) input.current.value = '';
    }
  };

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between">
        <CardTitle className="flex items-center gap-2">
          <Paperclip className="size-4" />
          {t('attachments.title')}
        </CardTitle>
        {doc.canManageAttachments && (
          <>
            <input ref={input} type="file" className="hidden" accept={ATTACHMENT_TYPES.join(',')} onChange={(e) => void onFile(e.target.files?.[0])} aria-label={t('attachments.add')} />
            <Button variant="outline" size="sm" onClick={() => input.current?.click()} disabled={upload.isPending}>
              <Upload />
              {upload.isPending ? t('common.saving') : t('attachments.add')}
            </Button>
          </>
        )}
      </CardHeader>
      <CardContent>
        {doc.attachments.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('attachments.empty')}</p>
        ) : (
          <ul className="divide-y">
            {doc.attachments.map((a) => (
              <li key={a.id} className="flex items-center gap-3 py-2">
                <FileText className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  {a.downloadUrl ? (
                    <a href={a.downloadUrl} target="_blank" rel="noreferrer" className="truncate text-sm text-navy-700 hover:underline">
                      {a.fileName}
                    </a>
                  ) : (
                    <span className="truncate text-sm">{a.fileName}</span>
                  )}
                  <p className="text-xs text-muted-foreground">
                    {(a.sizeBytes / 1024).toFixed(0)} KB · {a.uploadedByName} · {formatDateTime(a.uploadedAt, locale)}
                  </p>
                </div>
                {doc.canManageAttachments && (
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

function ReverseDialog({ doc, open, onOpenChange }: { doc: StockDocumentDetail; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const today = todayBangkok();
  const [key] = useState(newIdempotencyKey);
  const [reason, setReason] = useState('');
  const [date, setDate] = useState(today);
  const [error, setError] = useState<string | null>(null);
  const reverse = useReverseDocument(doc.id);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (reason.trim().length < 3) return setError(t('asset.minChars', { count: 3 }));
    try {
      const rev = await reverse.mutateAsync({ reason: reason.trim(), transactionDate: date || undefined, key });
      toast.success(t('reverse.posted', { no: rev.transactionNo }));
      onOpenChange(false);
      navigate(`/stock-transactions/${rev.id}`);
    } catch (err) {
      if (isApiError(err)) {
        const details = (err as { details?: { reason?: string } }).details;
        const why = details?.reason ? t(`reverse.why.${details.reason}` as 'reverse.why.OTHER') : '';
        setError([(err as Error).message, why].filter(Boolean).join(' — '));
      } else toastError(err, (id) => t('common.requestId', { id }));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('reverse.title', { no: doc.transactionNo })} description={t('reverse.hint')} closeLabel={t('common.close')} className="max-w-lg">
        <form onSubmit={(e) => void submit(e)} className="space-y-4" noValidate>
          {error && <Alert variant="error">{error}</Alert>}
          <FormField id="reverse-reason" label={t('reverse.reason')} required>
            <Textarea id="reverse-reason" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
          </FormField>
          <FormField id="reverse-date" label={t('stock.documentDate')}>
            <Input id="reverse-date" type="date" max={today} min={doc.transactionDate} value={date} onChange={(e) => setDate(e.target.value)} />
          </FormField>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="destructive" disabled={reverse.isPending}>
              {reverse.isPending ? t('common.saving') : t('reverse.submit')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function StockDocumentPage() {
  const { id = '' } = useParams();
  const { t } = useI18n();
  const doc = useStockDocument(id);
  const [reversing, setReversing] = useState(false);

  if (doc.isPending) return <Skeleton className="h-64" />;
  if (doc.error || !doc.data) return <Alert variant="error">{doc.error?.message ?? t('common.notFound')}</Alert>;
  const d = doc.data;
  const assetIds = d.items.map((i) => i.assetId).filter((x): x is string => !!x);

  return (
    <>
      <Link to="/stock-transactions" className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" />
        {t('stock.documents')}
      </Link>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-mono">{d.transactionNo}</span>
            <DocumentTypeBadge type={d.type} />
            <DocumentStatusBadge status={d.status} />
          </span>
        }
        description={t('stock.createdByOn', { name: d.createdByName })}
        actions={
          <>
            {d.type === 'STOCK_IN' && assetIds.length > 0 && (
              <Button variant="outline" asChild>
                <Link to={labelsHref(assetIds)} target="_blank">
                  <QrCode />
                  {t('asset.printLabels')}
                </Link>
              </Button>
            )}
            {d.canReverse && (
              <Button variant="outline" onClick={() => setReversing(true)}>
                <Undo2 />
                {t('reverse.button')}
              </Button>
            )}
            <Button variant="outline" asChild>
              <Link to={`/stock-transactions/${d.id}/print`} target="_blank">
                <Printer />
                {t('stock.print')}
              </Link>
            </Button>
          </>
        }
      />
      <div className="space-y-4">
        <Card>
          <CardContent className="pt-5">
            <DocumentHeaderFields doc={d} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t('stock.lines')}</CardTitle>
          </CardHeader>
          <div className="overflow-x-auto">
            <DocumentLinesTable doc={d} />
          </div>
        </Card>
        <Attachments doc={d} />
      </div>
      {reversing && <ReverseDialog doc={d} open={reversing} onOpenChange={setReversing} />}
    </>
  );
}
