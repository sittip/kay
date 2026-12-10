// File: frontend/src/pages/stock/StockDocumentPage.tsx
// /stock-transactions/:id — a posted document: header, lines, attachments, print.
import { ArrowLeft, FileText, Paperclip, Printer, QrCode, Trash2, Upload } from 'lucide-react';
import { useRef } from 'react';
import { Link, useParams } from 'react-router';
import { toast } from 'sonner';
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_TYPES, useRemoveAttachment, useStockDocument, useUploadAttachment, type AttachmentMime, type StockDocumentDetail } from '@/api/stock';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, PageHeader, Skeleton } from '@/components/ui/feedback';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useI18n } from '@/i18n/I18nProvider';
import { formatDate, formatDateTime } from '@/lib/date';
import { toastError } from '@/lib/errors';
import { formatMoney, formatQty } from '@/lib/number';
import { labelsHref } from '../assets/asset-ui';
import { DocumentStatusBadge, DocumentTypeBadge } from './StockComponents';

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
          <TableHead>{doc.type === 'STOCK_IN' ? t('stockIn.toSlot') : t('stockOut.fromSlot')}</TableHead>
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
            <TableCell className="font-mono text-xs">{i.toLocationCode ?? i.fromLocationCode}</TableCell>
            <TableCell className="text-xs">
              {i.assetCode && i.assetId && (
                <Link to={`/assets/${i.assetId}`} className="font-mono text-navy-700 hover:underline print:text-black print:no-underline">
                  {i.assetCode}
                </Link>
              )}
              {i.serialNumber && <p className="font-mono text-muted-foreground">SN {i.serialNumber}</p>}
              {i.expectedReturnAt && <p className="text-muted-foreground">{t('stockOut.returnBy', { date: formatDate(i.expectedReturnAt, locale) })}</p>}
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

export function StockDocumentPage() {
  const { id = '' } = useParams();
  const { t } = useI18n();
  const doc = useStockDocument(id);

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
    </>
  );
}
