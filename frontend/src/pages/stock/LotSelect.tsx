// File: frontend/src/pages/stock/LotSelect.tsx
// Optional lot choice for a QUANTITY line taken from one slot. Empty = FIFO (the engine takes the oldest
// lots first and splits the line across lots when needed).
import { useLotBalances } from '@/api/lots';
import { Select } from '@/components/ui/input';
import { FormField } from '@/components/ui/label';
import { useI18n } from '@/i18n/I18nProvider';
import { formatQty } from '@/lib/number';

export function LotSelect({
  id,
  productId,
  warehouseId,
  locationId,
  value,
  onChange,
  error,
  className,
}: {
  id: string;
  productId: string;
  warehouseId: string;
  locationId: string;
  value: string;
  onChange: (lotId: string) => void;
  error?: string;
  className?: string;
}) {
  const { t, locale, date } = useI18n();
  const lots = useLotBalances(productId, warehouseId, locationId);
  return (
    <FormField id={id} label={t('lot.lot')} hint={t('lot.fifoHint')} error={error} className={className}>
      <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={!lots.data}>
        <option value="">{t('lot.fifo')}</option>
        {lots.data?.map((l) => (
          <option key={l.lotId} value={l.lotId}>
            {l.lotNo} — {t('stockOut.available', { qty: formatQty(l.quantity, locale) })}
            {l.kind === 'RECEIPT' ? ` · ${t('lot.receivedOn', { date: date(l.receivedAt) })}` : ''}
          </option>
        ))}
      </Select>
    </FormField>
  );
}
