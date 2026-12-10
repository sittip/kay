// File: frontend/src/pages/stock/StockDocumentPrintPage.tsx
// /stock-transactions/:id/print — A4 receipt / issue note with signature boxes, rendered outside the
// app shell so only the document goes to the printer.
import { ArrowLeft, Printer } from 'lucide-react';
import { Link, useParams } from 'react-router';
import { useStockDocument, type DocumentType } from '@/api/stock';
import { QrCode } from '@/components/qr/QrCode';
import { Button } from '@/components/ui/button';
import { Alert, Skeleton } from '@/components/ui/feedback';
import { useI18n } from '@/i18n/I18nProvider';
import type { MessageKey } from '@/i18n/messages';
import { formatDateTime } from '@/lib/date';
import { DocumentHeaderFields, DocumentLinesTable } from './StockDocumentPage';

const PRINT_TITLE: Record<DocumentType, MessageKey> = {
  STOCK_IN: 'print.receiptTitle',
  STOCK_OUT: 'print.issueTitle',
  TRANSFER: 'print.transferTitle',
  RETURN: 'print.returnTitle',
  ADJUSTMENT: 'print.adjustmentTitle',
  COUNT_ADJUSTMENT: 'print.countAdjustmentTitle',
  REVERSAL: 'print.reversalTitle',
};

export function StockDocumentPrintPage() {
  const { id = '' } = useParams();
  const { t, locale } = useI18n();
  const doc = useStockDocument(id);

  if (doc.isPending) return <Skeleton className="m-8 h-64" />;
  if (doc.error || !doc.data) return <Alert variant="error" className="m-8">{doc.error?.message ?? t('common.notFound')}</Alert>;
  const d = doc.data;
  const signatures =
    d.type === 'STOCK_IN'
      ? [t('print.deliveredBy'), t('print.receivedBy'), t('print.approvedBy')]
      : d.type === 'STOCK_OUT'
        ? [t('print.requester'), t('print.issuedBy'), t('print.approvedBy')]
        : d.type === 'TRANSFER'
          ? [t('print.preparedBy'), t('print.receivedBy'), t('print.approvedBy')]
          : d.type === 'RETURN'
            ? [t('print.returnedBy'), t('print.receivedBy'), t('print.approvedBy')]
            : [t('print.preparedBy'), t('print.approvedBy')];

  return (
    <div className="min-h-screen bg-background print:bg-white">
      <div className="sticky top-0 z-10 flex items-center gap-4 border-b bg-card p-4 print:hidden">
        <Link to={`/stock-transactions/${d.id}`} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" />
          {t('common.back')}
        </Link>
        <Button onClick={() => window.print()}>
          <Printer />
          {t('labels.printNow')}
        </Button>
      </div>
      <article className="mx-auto my-6 max-w-[210mm] bg-white p-8 shadow print:my-0 print:p-0 print:shadow-none">
        <header className="mb-6 flex items-start justify-between gap-4 border-b pb-4">
          <div>
            <p className="text-sm text-muted-foreground">{t('app.fullName')}</p>
            <h1 className="text-xl font-semibold text-navy-900">{t(PRINT_TITLE[d.type])}</h1>
            <p className="font-mono text-lg">{d.transactionNo}</p>
          </div>
          <QrCode value={`DOC:${d.transactionNo}`} className="size-22 shrink-0" title={d.transactionNo} />
        </header>
        <DocumentHeaderFields doc={d} />
        <div className="mt-6">
          <DocumentLinesTable doc={d} />
        </div>
        <section className="mt-16 grid grid-cols-3 gap-8 text-center text-sm">
          {signatures.map((label) => (
            <div key={label}>
              <div className="mb-1 h-12 border-b border-dashed" />
              <p>{label}</p>
              <p className="text-xs text-muted-foreground">{t('print.dateLine')}</p>
            </div>
          ))}
        </section>
        <footer className="mt-8 text-right text-xs text-muted-foreground">{t('print.printedAt', { at: formatDateTime(new Date(), locale) })}</footer>
      </article>
    </div>
  );
}
