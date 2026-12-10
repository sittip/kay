// File: frontend/src/pages/assets/AssetLabelsPage.tsx
// /assets/labels?ids=a,b,c — sheet of asset QR labels (A4, 3 columns), outside the app shell so only
// the labels are printed. Each label: QR "AST:<code>", asset code, product, serial number.
import { ArrowLeft, Printer } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { useAssetsByIds } from '@/api/assets';
import { QrCode } from '@/components/qr/QrCode';
import { Button } from '@/components/ui/button';
import { Alert, Skeleton } from '@/components/ui/feedback';
import { useI18n } from '@/i18n/I18nProvider';
import { parseLabelIds } from './asset-ui';

export function AssetLabelsPage() {
  const { t, pick } = useI18n();
  const [params] = useSearchParams();
  const ids = parseLabelIds(params.get('ids'));
  const assets = useAssetsByIds(ids);
  const labels = assets.data ?? [];

  return (
    <div className="min-h-screen bg-background print:bg-white">
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-4 border-b bg-card p-4 print:hidden">
        <Link to="/assets" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" />
          {t('asset.title')}
        </Link>
        <div>
          <h1 className="text-lg font-semibold text-navy-900">{t('asset.labelsTitle')}</h1>
          <p className="text-sm text-muted-foreground">{t('common.results', { count: labels.length })}</p>
        </div>
        <Button className="ml-auto" disabled={labels.length === 0} onClick={() => window.print()}>
          <Printer />
          {t('labels.printNow')}
        </Button>
      </div>

      <main className="mx-auto max-w-[210mm] p-4 print:max-w-none print:p-0">
        {ids.length === 0 ? (
          <Alert>{t('asset.labelsEmpty')}</Alert>
        ) : assets.isPending ? (
          <Skeleton className="h-96" />
        ) : assets.error ? (
          <Alert variant="error">{assets.error.message}</Alert>
        ) : (
          <ul className="grid grid-cols-3 gap-[4mm] print:gap-[3mm]" aria-label={t('asset.labelsTitle')}>
            {labels.map((a) => (
              <li
                key={a.id}
                className="flex break-inside-avoid items-center gap-[3mm] rounded border border-navy-200 bg-white p-[3mm] print:border-black"
                data-testid="asset-label"
              >
                <QrCode value={a.qrCode} className="size-[22mm] shrink-0" />
                <div className="min-w-0">
                  <p className="font-mono text-[11pt] font-bold leading-tight text-black">{a.assetCode}</p>
                  <p className="truncate text-[8pt] text-neutral-700">{pick(a.productName, a.productNameTh)}</p>
                  <p className="truncate font-mono text-[7.5pt] text-neutral-600">SN {a.serialNumber}</p>
                  <p className="text-[7pt] text-neutral-500">{a.sku}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  );
}
