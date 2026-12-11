// File: frontend/src/pages/repairs/NewRepairPage.tsx
// /repairs/new[?assetId=] — report an asset for repair: find it by code / serial number / QR scan
// (or arrive from the asset page), pick the problem type and priority, describe the problem. Photos are
// attached on the request page right after saving (tagged "before repair").
import { ArrowLeft, ScanLine, Search } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { lookupAsset, useAsset, type Asset } from '@/api/assets';
import { isApiError } from '@/api/client';
import { REPAIR_PRIORITIES, REPAIR_PROBLEM_TYPES, useCreateRepair, type RepairPriority, type RepairProblemType } from '@/api/repairs';
import { QrScannerDialog } from '@/components/qr/QrScanner';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Alert, PageHeader } from '@/components/ui/feedback';
import { Input, Select, Textarea } from '@/components/ui/input';
import { FormField } from '@/components/ui/label';
import { useI18n } from '@/i18n/I18nProvider';
import { toastError } from '@/lib/errors';
import { parseScan } from '@/lib/qr';
import { AssetStatusBadge, ConditionBadge } from '../assets/AssetComponents';
import { canReport } from './repair-ui';

type Errors = Partial<Record<'asset' | 'problemDetail', string>>;

export function NewRepairPage() {
  const { t, pick } = useI18n();
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const preset = useAsset(search.get('assetId') ?? '');
  const create = useCreateRepair();

  const [picked, setPicked] = useState<Asset | null>(null);
  const [code, setCode] = useState('');
  const [finding, setFinding] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [problemType, setProblemType] = useState<RepairProblemType>('HARDWARE_FAILURE');
  const [priority, setPriority] = useState<RepairPriority>('NORMAL');
  const [problemDetail, setProblemDetail] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);

  const asset: Asset | null = picked ?? preset.data ?? null;

  const find = async (raw: string) => {
    const scan = parseScan(raw);
    if (!scan || scan.kind === 'location' || finding) return;
    setFinding(true);
    setErrors((e) => ({ ...e, asset: undefined }));
    try {
      const found = await lookupAsset(scan.code);
      if (found.length === 1) {
        setPicked(found[0]);
        setScanOpen(false);
      } else setErrors((e) => ({ ...e, asset: t('repair.assetNotFound') }));
    } catch (err) {
      if (isApiError(err, 'NOT_FOUND')) setErrors((e) => ({ ...e, asset: t('repair.assetNotFound') }));
      else toastError(err, (id) => t('common.requestId', { id }));
    } finally {
      setFinding(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const next: Errors = {};
    if (!asset) next.asset = t('repair.assetNotFound');
    else if (!canReport(asset.status)) next.asset = t('repair.assetNotRepairable', { status: t(`assetStatus.${asset.status}`) });
    if (problemDetail.trim().length < 3) next.problemDetail = t('asset.minChars', { count: 3 });
    setErrors(next);
    setFormError(null);
    if (Object.keys(next).length || !asset) return;
    create.mutate(
      { assetId: asset.id, problemType, priority, problemDetail: problemDetail.trim() },
      {
        onSuccess: (repair) => {
          toast.success(t('repair.created', { no: repair.repairNo }));
          navigate(`/repairs/${repair.id}`);
        },
        onError: (err) => {
          if (isApiError(err, 'NOT_FOUND')) setErrors({ asset: t('repair.assetNotFound') });
          else if (isApiError(err)) setFormError((err as Error).message);
          else toastError(err, (id) => t('common.requestId', { id }));
        },
      },
    );
  };

  return (
    <>
      <Link to="/repairs" className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" />
        {t('repair.title')}
      </Link>
      <PageHeader title={t('repair.newTitle')} description={t('repair.newSubtitle')} />
      <Card className="max-w-3xl">
        <CardContent className="pt-5">
          <form onSubmit={submit} className="space-y-5" noValidate>
            {formError && <Alert variant="error">{formError}</Alert>}

            <FormField id="repair-asset" label={t('repair.findAsset')} error={errors.asset} required>
              <div className="flex gap-2">
                <Input
                  id="repair-asset"
                  placeholder={t('repair.findAssetPlaceholder')}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void find(code);
                    }
                  }}
                  aria-invalid={!!errors.asset}
                  autoComplete="off"
                />
                <Button type="button" variant="outline" onClick={() => void find(code)} disabled={finding || !code.trim()}>
                  <Search />
                  {t('repair.find')}
                </Button>
                <Button type="button" variant="outline" onClick={() => setScanOpen(true)} aria-label={t('scan.button')}>
                  <ScanLine />
                </Button>
              </div>
            </FormField>

            {asset && (
              <div className="rounded-lg border bg-muted/30 p-3" data-testid="repair-asset-card">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm font-semibold">{asset.assetCode}</span>
                  <AssetStatusBadge status={asset.status} />
                  <ConditionBadge condition={asset.condition} />
                </div>
                <p className="text-sm">{pick(asset.productName, asset.productNameTh)}</p>
                <p className="text-xs text-muted-foreground">
                  SN {asset.serialNumber}
                  {asset.holderName ? ` · ${asset.holderName}` : asset.warehouseCode ? ` · ${asset.warehouseCode}${asset.locationCode ? ` · ${asset.locationCode}` : ''}` : ''}
                </p>
                {!canReport(asset.status) && (
                  <p className="mt-1 text-sm text-destructive">{t('repair.assetNotRepairable', { status: t(`assetStatus.${asset.status}`) })}</p>
                )}
              </div>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="repair-type" label={t('repair.problemType')} required>
                <Select id="repair-type" value={problemType} onChange={(e) => setProblemType(e.target.value as RepairProblemType)}>
                  {REPAIR_PROBLEM_TYPES.map((p) => (
                    <option key={p} value={p}>
                      {t(`problemType.${p}`)}
                    </option>
                  ))}
                </Select>
              </FormField>
              <FormField id="repair-priority" label={t('repair.priority')} required>
                <Select id="repair-priority" value={priority} onChange={(e) => setPriority(e.target.value as RepairPriority)}>
                  {REPAIR_PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {t(`repairPriority.${p}`)}
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>

            <FormField id="repair-detail" label={t('repair.problemDetail')} error={errors.problemDetail} required hint={t('repair.photosHint')}>
              <Textarea
                id="repair-detail"
                rows={4}
                value={problemDetail}
                onChange={(e) => setProblemDetail(e.target.value)}
                aria-invalid={!!errors.problemDetail}
                maxLength={2000}
              />
            </FormField>

            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => navigate(-1)}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" disabled={create.isPending}>
                {create.isPending ? t('common.saving') : t('repair.submit')}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
      <QrScannerDialog open={scanOpen} onOpenChange={setScanOpen} onResult={(text) => void find(text)} busy={finding} />
    </>
  );
}
