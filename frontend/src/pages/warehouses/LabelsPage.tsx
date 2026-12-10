// File: frontend/src/pages/warehouses/LabelsPage.tsx
// /warehouses/:id/labels[?root=<location>] — sheet of QR labels to print (A4, 3 columns), rendered
// outside the app shell so only the labels go to the printer.
import { ArrowLeft, Printer } from 'lucide-react';
import { useMemo } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { LOCATION_LEVELS, useLocationsForLabels, useWarehouse, type LocationLevel } from '@/api/warehouses';
import { QrCode } from '@/components/qr/QrCode';
import { Button } from '@/components/ui/button';
import { Alert, Skeleton } from '@/components/ui/feedback';
import { Select } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useI18n } from '@/i18n/I18nProvider';

export function LabelsPage() {
  const { id = '' } = useParams();
  const { t, pick } = useI18n();
  const [params, setParams] = useSearchParams();
  const rootId = params.get('root') ?? undefined;
  const level = (params.get('level') ?? 'ALL') as LocationLevel | 'ALL';
  const warehouse = useWarehouse(id);
  const locations = useLocationsForLabels(id, rootId);

  const labels = useMemo(() => (locations.data ?? []).filter((l) => level === 'ALL' || l.level === level), [locations.data, level]);
  const back = rootId ? `/warehouses/${id}?location=${rootId}` : `/warehouses/${id}`;

  return (
    <div className="min-h-screen bg-background print:bg-white">
      <div className="sticky top-0 z-10 flex flex-wrap items-end gap-4 border-b bg-card p-4 print:hidden">
        <Link to={back} className="inline-flex items-center gap-1 self-center text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" />
          {t('common.back')}
        </Link>
        <div>
          <h1 className="text-lg font-semibold text-navy-900">{t('labels.title')}</h1>
          <p className="text-sm text-muted-foreground">
            {warehouse.data ? `${warehouse.data.code} · ${pick(warehouse.data.name, warehouse.data.nameTh)}` : ''} · {t('common.results', { count: labels.length })}
          </p>
        </div>
        <div className="space-y-1">
          <Label htmlFor="labels-level">{t('labels.level')}</Label>
          <Select
            id="labels-level"
            className="w-44"
            value={level}
            onChange={(e) =>
              setParams(
                (prev) => {
                  const next = new URLSearchParams(prev);
                  next.set('level', e.target.value);
                  return next;
                },
                { replace: true },
              )
            }
          >
            <option value="ALL">{t('common.all')}</option>
            {LOCATION_LEVELS.map((l) => (
              <option key={l} value={l}>
                {t(`level.${l}`)}
              </option>
            ))}
          </Select>
        </div>
        <Button className="ml-auto" disabled={labels.length === 0} onClick={() => window.print()}>
          <Printer />
          {t('labels.printNow')}
        </Button>
      </div>

      <main className="mx-auto max-w-[210mm] p-4 print:max-w-none print:p-0">
        {locations.isPending ? (
          <Skeleton className="h-96" />
        ) : locations.error ? (
          <Alert variant="error">{(locations.error as Error).message}</Alert>
        ) : labels.length === 0 ? (
          <Alert>{t('labels.empty')}</Alert>
        ) : (
          <ul className="grid grid-cols-3 gap-[4mm] print:gap-[3mm]" aria-label={t('labels.title')}>
            {labels.map((l) => (
              <li
                key={l.id}
                className="flex break-inside-avoid items-center gap-[3mm] rounded border border-navy-200 bg-white p-[3mm] print:border-black"
                data-testid="qr-label"
              >
                <QrCode value={l.qrCode} className="size-[22mm] shrink-0" />
                <div className="min-w-0">
                  <p className="font-mono text-[11pt] font-bold leading-tight text-black">{l.fullCode}</p>
                  <p className="text-[8pt] uppercase text-neutral-600">{t(`level.${l.level}`)}</p>
                  {l.name && <p className="truncate text-[8pt] text-neutral-700">{l.name}</p>}
                  <p className="text-[7pt] text-neutral-500">{l.warehouseCode}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  );
}
