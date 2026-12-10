// File: frontend/src/components/qr/ScanButton.tsx
// "Scan" button: a location label opens that location in its warehouse; any other code is looked up
// as a product SKU / barcode.
import { ScanLine } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { isApiError } from '@/api/client';
import { lookupLocation, lookupProduct } from '@/api/warehouses';
import { useAuth } from '@/auth/AuthProvider';
import { Button, type ButtonProps } from '@/components/ui/button';
import { useI18n } from '@/i18n/I18nProvider';
import { toastError } from '@/lib/errors';
import { parseScan } from '@/lib/qr';
import { QrScannerDialog } from './QrScanner';

export function ScanButton({ variant = 'outline', size }: Pick<ButtonProps, 'variant' | 'size'>) {
  const { t } = useI18n();
  const { can } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const handle = async (raw: string) => {
    const scan = parseScan(raw);
    if (!scan || busy) return;
    setBusy(true);
    try {
      if (scan.kind === 'location') {
        const location = await lookupLocation(scan.payload);
        setOpen(false);
        navigate(`/warehouses/${location.warehouseId}?location=${location.id}`);
      } else if (can('product.read')) {
        const product = await lookupProduct(scan.code);
        setOpen(false);
        navigate(`/products/${product.id}`);
      } else {
        toast.error(t('scan.notFound', { code: scan.code }));
      }
    } catch (err) {
      if (isApiError(err, 'NOT_FOUND')) toast.error(t('scan.notFound', { code: raw.trim() }));
      else toastError(err, (id) => t('common.requestId', { id }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button variant={variant} size={size} onClick={() => setOpen(true)}>
        <ScanLine />
        {t('scan.button')}
      </Button>
      <QrScannerDialog open={open} onOpenChange={setOpen} onResult={(text) => void handle(text)} busy={busy} />
    </>
  );
}
