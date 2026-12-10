// File: frontend/src/pages/stock/StockCountsPage.tsx
// /stock-counts — counts by warehouse and status, plus "new count" (whole warehouse or one zone /
// rack / shelf / slot; blind counts hide the book quantities from the counters).
import { ClipboardCheck, Plus, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { isApiError } from '@/api/client';
import { COUNT_STATUSES, useCreateStockCount, useStockCounts, type CountListParams, type StockCount, type StockCountStatus } from '@/api/movements';
import { useLocationTree } from '@/api/warehouses';
import { useAuth } from '@/auth/AuthProvider';
import { DataTable, formatSort, parseSort, type Column } from '@/components/data-table/DataTable';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Alert, PageHeader } from '@/components/ui/feedback';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/input';
import { FormField } from '@/components/ui/label';
import { useI18n } from '@/i18n/I18nProvider';
import { formatDateTime } from '@/lib/date';
import { toastError } from '@/lib/errors';
import { formatMoney } from '@/lib/number';
import { useListParams } from '@/lib/use-list-params';
import { useOperableWarehouses, WarehouseSelect } from './StockComponents';

const PAGE_SIZE = 20;

export function CountStatusBadge({ status }: { status: StockCountStatus }) {
  const { t } = useI18n();
  const variant = status === 'POSTED' ? 'success' : status === 'CANCELLED' ? 'muted' : status === 'COMPLETED' ? 'warning' : 'default';
  return <Badge variant={variant}>{t(`countStatus.${status}`)}</Badge>;
}

function NewCountDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const operable = useOperableWarehouses();
  const [form, setForm] = useState({ warehouseId: operable.length === 1 ? operable[0].id : '', scopeLocationId: '', isBlind: true, remarks: '' });
  const [error, setError] = useState<string | null>(null);
  const tree = useLocationTree(form.warehouseId, false);
  // The tree comes nested (zone > rack > shelf > slot): list it depth-first, indented by level.
  const scopes = useMemo(() => {
    type Node = NonNullable<typeof tree.data>[number];
    const out: { node: Node; depth: number }[] = [];
    const visit = (nodes: Node[], depth: number) => {
      for (const node of [...nodes].sort((a, b) => a.fullCode.localeCompare(b.fullCode))) {
        if (!node.isActive) continue;
        out.push({ node, depth });
        visit(node.children, depth + 1);
      }
    };
    visit(tree.data ?? [], 0);
    return out;
  }, [tree.data]);
  const create = useCreateStockCount();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!form.warehouseId) return setError(t('count.selectWarehouse'));
    try {
      const count = await create.mutateAsync({ warehouseId: form.warehouseId, scopeLocationId: form.scopeLocationId || null, isBlind: form.isBlind, remarks: form.remarks.trim() || null });
      toast.success(t('count.created', { no: count.countNo }));
      onOpenChange(false);
      navigate(`/stock-counts/${count.id}`);
    } catch (err) {
      if (isApiError(err)) setError((err as Error).message);
      else toastError(err, (id) => t('common.requestId', { id }));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('count.new')} description={t('count.newHint')} closeLabel={t('common.close')} className="max-w-lg">
        <form onSubmit={(e) => void submit(e)} className="space-y-4" noValidate>
          {error && <Alert variant="error">{error}</Alert>}
          <FormField id="count-warehouse" label={t('stock.warehouse')} required>
            <WarehouseSelect id="count-warehouse" operate value={form.warehouseId} onChange={(warehouseId) => setForm((f) => ({ ...f, warehouseId, scopeLocationId: '' }))} />
          </FormField>
          <FormField id="count-scope" label={t('count.scope')}>
            <Select id="count-scope" value={form.scopeLocationId} onChange={(e) => setForm((f) => ({ ...f, scopeLocationId: e.target.value }))} disabled={!form.warehouseId}>
              <option value="">{t('count.wholeWarehouse')}</option>
              {scopes.map(({ node: l, depth }) => (
                <option key={l.id} value={l.id}>
                  {'\u00a0\u00a0'.repeat(depth)}
                  {l.fullCode}
                  {l.name ? ` · ${l.name}` : ''} ({t(`level.${l.level}`)})
                </option>
              ))}
            </Select>
          </FormField>
          <label className="flex items-start gap-2 text-sm">
            <Checkbox checked={form.isBlind} onChange={(e) => setForm((f) => ({ ...f, isBlind: e.target.checked }))} />
            <span>
              {t('count.blind')}
              <span className="block text-xs text-muted-foreground">{t('count.blindHint')}</span>
            </span>
          </label>
          <FormField id="count-remarks" label={t('stock.remarks')}>
            <Textarea id="count-remarks" rows={2} maxLength={1000} value={form.remarks} onChange={(e) => setForm((f) => ({ ...f, remarks: e.target.value }))} />
          </FormField>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={create.isPending}>
              {create.isPending ? t('common.saving') : t('count.create')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function StockCountsPage() {
  const { t, locale } = useI18n();
  const { can } = useAuth();
  const list = useListParams();
  const [creating, setCreating] = useState(false);
  const sort = parseSort(list.get('sort'), { field: 'createdAt', dir: 'desc' });
  const params: CountListParams = {
    page: list.page,
    pageSize: PAGE_SIZE,
    search: list.search || undefined,
    status: (list.get('status') || undefined) as StockCountStatus | undefined,
    warehouseId: list.get('warehouseId') || undefined,
    sort: formatSort(sort),
  };
  const counts = useStockCounts(params);

  const columns: Column<StockCount>[] = [
    {
      key: 'no',
      header: t('count.no'),
      sortField: 'countNo',
      cell: (c) => (
        <Link to={`/stock-counts/${c.id}`} className="font-mono text-xs font-medium text-navy-700 hover:underline">
          {c.countNo}
        </Link>
      ),
    },
    {
      key: 'scope',
      header: t('count.scope'),
      cell: (c) => (
        <>
          <p className="font-mono text-xs">{c.warehouseCode}</p>
          <p className="text-xs text-muted-foreground">{c.scopeLocationCode ?? t('count.wholeWarehouse')}</p>
        </>
      ),
    },
    { key: 'blind', header: t('count.mode'), cell: (c) => <span className="text-xs">{c.isBlind ? t('count.blindShort') : t('count.openShort')}</span> },
    {
      key: 'progress',
      header: t('count.progress'),
      className: 'tabular-nums',
      cell: (c) => (
        <span className="text-xs">
          {c.summary.countedLines}/{c.summary.totalLines}
          {c.summary.varianceLines !== null && c.summary.varianceLines > 0 && <span className="text-warning"> · {t('count.varianceLines', { count: c.summary.varianceLines })}</span>}
        </span>
      ),
    },
    {
      key: 'value',
      header: t('count.varianceValue'),
      className: 'text-right tabular-nums',
      headerClassName: 'text-right',
      cell: (c) => (c.summary.varianceValue === null ? '—' : formatMoney(c.summary.varianceValue, locale)),
    },
    { key: 'status', header: t('common.status'), cell: (c) => <CountStatusBadge status={c.status} /> },
    {
      key: 'created',
      header: t('stock.createdBy'),
      sortField: 'createdAt',
      cell: (c) => (
        <span className="text-xs">
          {c.createdByName}
          <span className="block text-muted-foreground">{formatDateTime(c.createdAt, locale)}</span>
        </span>
      ),
    },
    {
      key: 'adj',
      header: t('count.adjustment'),
      cell: (c) =>
        c.adjustmentTransactionId ? (
          <Link to={`/stock-transactions/${c.adjustmentTransactionId}`} className="font-mono text-xs text-navy-700 hover:underline">
            {c.adjustmentTransactionNo}
          </Link>
        ) : (
          '—'
        ),
    },
  ];

  return (
    <>
      <PageHeader
        title={t('count.title')}
        description={t('count.subtitle')}
        actions={
          can('stock.count.manage') && (
            <Button onClick={() => setCreating(true)}>
              <Plus />
              {t('count.new')}
            </Button>
          )
        }
      />
      <Card>
        <div className="grid gap-3 border-b p-4 md:grid-cols-[2fr_1fr_1.4fr]">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input aria-label={t('common.search')} placeholder={t('count.search')} className="pl-9" value={list.searchInput} onChange={(e) => list.setSearchInput(e.target.value)} />
          </div>
          <Select aria-label={t('common.status')} value={params.status ?? ''} onChange={(e) => list.update({ status: e.target.value })}>
            <option value="">{t('count.allStatuses')}</option>
            {COUNT_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`countStatus.${s}`)}
              </option>
            ))}
          </Select>
          <WarehouseSelect allowAll value={params.warehouseId ?? ''} onChange={(id) => list.update({ warehouseId: id })} />
        </div>
        <DataTable
          label={t('count.title')}
          columns={columns}
          rows={counts.data?.data}
          rowKey={(c) => c.id}
          loading={counts.isPending || (counts.isFetching && counts.isPlaceholderData)}
          error={counts.error}
          empty={
            <span className="inline-flex items-center gap-2">
              <ClipboardCheck className="size-4" />
              {t('count.empty')}
            </span>
          }
          sort={sort}
          onSortChange={(s) => list.update({ sort: formatSort(s) })}
          pagination={{ page: list.page, totalPages: counts.data?.meta.totalPages ?? 1, total: counts.data?.meta.total ?? 0, onPageChange: list.setPage }}
        />
      </Card>
      {creating && <NewCountDialog open={creating} onOpenChange={setCreating} />}
    </>
  );
}
