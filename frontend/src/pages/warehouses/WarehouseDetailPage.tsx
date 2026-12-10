// File: frontend/src/pages/warehouses/WarehouseDetailPage.tsx
// /warehouses/:id — the location tree (Zone > Rack > Shelf > Slot) and the selected location:
// QR label, stock totals, contents, and (with location.manage + operate access) changes to the layout.
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Grid3x3,
  Pencil,
  Plus,
  Power,
  PowerOff,
  Printer,
  Search,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { isApiError } from '@/api/client';
import {
  childLevel,
  useLocation,
  useLocationContents,
  useLocationTree,
  useSetLocationStatus,
  useWarehouse,
  type LocationDetail,
  type LocationNode,
  type Warehouse,
} from '@/api/warehouses';
import { useAuth } from '@/auth/AuthProvider';
import { DataTable, type Column } from '@/components/data-table/DataTable';
import { QrCode } from '@/components/qr/QrCode';
import { ScanButton } from '@/components/qr/ScanButton';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, PageHeader, Skeleton } from '@/components/ui/feedback';
import { Checkbox, Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useI18n } from '@/i18n/I18nProvider';
import { toastError } from '@/lib/errors';
import { formatMoney, formatQty } from '@/lib/number';
import { cn } from '@/lib/utils';
import { BulkLocationsDialog, LocationDialog, type ParentRef } from './LocationDialogs';
import { countByLevel, filterTree, pathTo } from './location-tree';

type DialogState =
  | { kind: 'none' }
  | { kind: 'create'; parent: ParentRef | null }
  | { kind: 'edit'; location: LocationDetail }
  | { kind: 'bulk'; parent: ParentRef | null };

export function WarehouseDetailPage() {
  const { id = '' } = useParams();
  const { t, pick } = useI18n();
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const selectedId = params.get('location') ?? undefined;
  const [showInactive, setShowInactive] = useState(false);
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<DialogState>({ kind: 'none' });

  const warehouse = useWarehouse(id);
  const tree = useLocationTree(id, showInactive);
  const nodes = useMemo(() => tree.data ?? [], [tree.data]);

  // Opening a location from the URL (e.g. a scanned label) reveals it in the tree.
  useEffect(() => {
    if (!selectedId || nodes.length === 0) return;
    const path = pathTo(nodes, selectedId).slice(0, -1);
    if (path.length === 0) return;
    setExpanded((prev) => (path.every((p) => prev.has(p)) ? prev : new Set([...prev, ...path])));
  }, [selectedId, nodes]);

  const filtered = useMemo(() => filterTree(nodes, search), [nodes, search]);
  const counts = useMemo(() => countByLevel(nodes), [nodes]);
  const visibleExpanded = search.trim() ? new Set([...expanded, ...filtered.expand]) : expanded;

  const select = (locationId: string | undefined) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (locationId) next.set('location', locationId);
        else next.delete('location');
        return next;
      },
      { replace: true },
    );
  const toggle = (nodeId: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });

  if (warehouse.isPending) return <Skeleton className="h-96" />;
  if (warehouse.error || !warehouse.data) return <Alert variant="error">{(warehouse.error as Error | null)?.message}</Alert>;
  const w = warehouse.data;
  const canManage = can('location.manage') && w.canOperate && w.isActive;

  return (
    <>
      <Link to="/warehouses" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" />
        {t('warehouses.title')}
      </Link>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            {pick(w.name, w.nameTh)}
            {!w.isActive && <Badge variant="muted">{t('common.inactive')}</Badge>}
          </span>
        }
        description={
          <span>
            <span className="font-mono">{w.code}</span> · {t('warehouse.summary', { zones: counts.ZONE, racks: counts.RACK, shelves: counts.SHELF, slots: counts.SLOT })}
          </span>
        }
        actions={
          <>
            <ScanButton />
            <Button asChild variant="outline">
              <Link to={`/warehouses/${w.id}/labels`}>
                <Printer />
                {t('labels.print')}
              </Link>
            </Button>
            {canManage && (
              <>
                <Button variant="outline" onClick={() => setDialog({ kind: 'bulk', parent: null })}>
                  <Grid3x3 />
                  {t('bulk.title')}
                </Button>
                <Button onClick={() => setDialog({ kind: 'create', parent: null })}>
                  <Plus />
                  {t('location.addZone')}
                </Button>
              </>
            )}
          </>
        }
      />
      {!w.isActive && <Alert variant="warning" className="mb-4">{t('warehouse.inactiveNotice')}</Alert>}

      <div className="grid gap-6 lg:grid-cols-[minmax(280px,380px)_1fr]">
        <Card className="self-start">
          <CardHeader className="gap-3">
            <CardTitle>{t('location.tree')}</CardTitle>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                aria-label={t('location.searchTree')}
                placeholder={t('location.searchTree')}
                className="pl-9"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <div className="flex items-center gap-2">
              <Checkbox id="loc-inactive" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
              <Label htmlFor="loc-inactive" className="font-normal">
                {t('common.showInactive')}
              </Label>
            </div>
          </CardHeader>
          <CardContent className="max-h-[65vh] overflow-y-auto">
            {tree.isPending ? (
              <Skeleton className="h-64" />
            ) : tree.error ? (
              <Alert variant="error">{(tree.error as Error).message}</Alert>
            ) : filtered.nodes.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">{search ? t('location.noMatch') : t('location.empty')}</p>
            ) : (
              <ul role="tree" aria-label={t('location.tree')} className="space-y-0.5 text-sm">
                {filtered.nodes.map((n) => (
                  <TreeItem key={n.id} node={n} depth={0} expanded={visibleExpanded} selectedId={selectedId} onToggle={toggle} onSelect={select} />
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        {selectedId ? (
          <LocationPanel
            key={selectedId}
            id={selectedId}
            warehouse={w}
            canManage={canManage}
            onSelect={select}
            onDialog={setDialog}
          />
        ) : (
          <Card className="self-start">
            <CardContent className="py-12 text-center text-sm text-muted-foreground">{t('location.selectHint')}</CardContent>
          </Card>
        )}
      </div>

      <LocationDialog
        open={dialog.kind === 'create' || dialog.kind === 'edit'}
        onOpenChange={(open) => !open && setDialog({ kind: 'none' })}
        warehouseId={w.id}
        parent={dialog.kind === 'create' ? dialog.parent : null}
        editing={dialog.kind === 'edit' ? dialog.location : undefined}
        onSaved={(loc) => {
          select(loc.id);
          if (loc.parentId) setExpanded((prev) => new Set([...prev, ...loc.ancestors.map((a) => a.id)]));
        }}
      />
      <BulkLocationsDialog
        open={dialog.kind === 'bulk'}
        onOpenChange={(open) => !open && setDialog({ kind: 'none' })}
        warehouseId={w.id}
        parent={dialog.kind === 'bulk' ? dialog.parent : null}
      />
    </>
  );
}

const LEVEL_STYLE: Record<LocationNode['level'], string> = {
  ZONE: 'bg-navy-700 text-white',
  RACK: 'bg-navy-200 text-navy-900',
  SHELF: 'bg-navy-100 text-navy-800',
  SLOT: 'bg-muted text-muted-foreground',
};

function TreeItem({
  node,
  depth,
  expanded,
  selectedId,
  onToggle,
  onSelect,
}: {
  node: LocationNode;
  depth: number;
  expanded: Set<string>;
  selectedId?: string;
  onToggle: (id: string) => void;
  onSelect: (id: string) => void;
}) {
  const { t, locale } = useI18n();
  const open = expanded.has(node.id);
  const hasChildren = node.children.length > 0;
  const selected = node.id === selectedId;
  return (
    <li role="treeitem" aria-expanded={hasChildren ? open : undefined} aria-selected={selected} aria-level={depth + 1}>
      <div
        className={cn('flex items-center gap-1 rounded-md pr-2', selected ? 'bg-navy-100' : 'hover:bg-muted', !node.isActive && 'opacity-60')}
        style={{ paddingLeft: depth * 16 }}
      >
        <button
          type="button"
          className={cn('rounded p-1 text-muted-foreground hover:bg-navy-50', !hasChildren && 'invisible')}
          aria-label={`${open ? t('location.collapse') : t('location.expand')} ${node.fullCode}`}
          onClick={() => onToggle(node.id)}
          tabIndex={hasChildren ? 0 : -1}
        >
          {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
        </button>
        <button type="button" className="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left" onClick={() => onSelect(node.id)}>
          <span className={cn('w-12 shrink-0 rounded px-1 text-center text-[10px] font-semibold uppercase', LEVEL_STYLE[node.level])}>{t(`levelShort.${node.level}`)}</span>
          <span className="shrink-0 whitespace-nowrap font-mono font-medium">{node.fullCode}</span>
          {node.name && <span className="truncate text-muted-foreground">{node.name}</span>}
          {!node.isActive && <Badge variant="muted">{t('common.inactive')}</Badge>}
          {node.quantity !== '0' && <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">{formatQty(node.quantity, locale)}</span>}
        </button>
      </div>
      {hasChildren && open && (
        <ul role="group" className="space-y-0.5">
          {node.children.map((c) => (
            <TreeItem key={c.id} node={c} depth={depth + 1} expanded={expanded} selectedId={selectedId} onToggle={onToggle} onSelect={onSelect} />
          ))}
        </ul>
      )}
    </li>
  );
}

function LocationPanel({
  id,
  warehouse,
  canManage,
  onSelect,
  onDialog,
}: {
  id: string;
  warehouse: Warehouse;
  canManage: boolean;
  onSelect: (id: string | undefined) => void;
  onDialog: (d: DialogState) => void;
}) {
  const { t, locale } = useI18n();
  const { can } = useAuth();
  const location = useLocation(id);
  const status = useSetLocationStatus();

  if (location.isPending) return <Skeleton className="h-96" />;
  if (location.error || !location.data) {
    return (
      <Alert variant="error" title={t('location.notFound')}>
        <Button variant="link" onClick={() => onSelect(undefined)}>
          {t('common.back')}
        </Button>
      </Alert>
    );
  }
  const l = location.data;
  const ref: ParentRef = { id: l.id, fullCode: l.fullCode, level: l.level };
  const canHaveChildren = childLevel(l.level) !== null;
  const occupied = l.quantity !== '0' || l.assetCount > 0;
  const parentInactive = l.ancestors.some((a) => !a.isActive);

  const toggleStatus = async () => {
    if (l.isActive && l.childCount > 0 && !window.confirm(t('location.deactivateConfirm', { code: l.fullCode }))) return;
    try {
      await status.mutateAsync({ id: l.id, version: l.version, isActive: !l.isActive });
      toast.success(t('common.statusChanged'));
    } catch (err) {
      if (isApiError(err, 'PRECONDITION_FAILED')) {
        toast.warning(t('common.conflict'));
        void location.refetch();
      } else toastError(err, (rid) => t('common.requestId', { id: rid }));
    }
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <nav aria-label={t('location.breadcrumb')} className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
            <span>{warehouse.code}</span>
            {l.ancestors.map((a) => (
              <span key={a.id} className="flex items-center gap-1">
                <ChevronRight className="size-3" />
                <button type="button" className="font-mono hover:text-foreground hover:underline" onClick={() => onSelect(a.id)}>
                  {a.code}
                </button>
              </span>
            ))}
          </nav>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <CardTitle className="font-mono text-xl" data-testid="location-title">
                {l.fullCode}
              </CardTitle>
              <Badge variant="outline">{t(`level.${l.level}`)}</Badge>
              {l.isActive ? <Badge variant="success">{t('common.active')}</Badge> : <Badge variant="muted">{t('common.inactive')}</Badge>}
            </div>
            {canManage && (
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={() => onDialog({ kind: 'edit', location: l })}>
                  <Pencil />
                  {t('common.edit')}
                </Button>
                {canHaveChildren && l.isActive && (
                  <>
                    <Button variant="outline" size="sm" onClick={() => onDialog({ kind: 'create', parent: ref })}>
                      <Plus />
                      {t('location.addChild', { level: t(`level.${childLevel(l.level)!}`) })}
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => onDialog({ kind: 'bulk', parent: ref })}>
                      <Grid3x3 />
                      {t('bulk.title')}
                    </Button>
                  </>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  disabled={status.isPending || (l.isActive ? occupied : parentInactive)}
                  title={l.isActive && occupied ? t('location.deactivateHint') : !l.isActive && parentInactive ? t('location.parentInactiveHint') : undefined}
                  onClick={() => void toggleStatus()}
                >
                  {l.isActive ? <PowerOff /> : <Power />}
                  {l.isActive ? t('common.deactivate') : t('common.activate')}
                </Button>
              </div>
            )}
          </div>
          {l.name && <CardDescription>{l.name}</CardDescription>}
        </CardHeader>
        <CardContent className="grid gap-6 sm:grid-cols-[160px_1fr]">
          <div className="space-y-2">
            <QrCode value={l.qrCode} className="w-40 rounded border" title={t('location.qrFor', { code: l.fullCode })} />
            <p className="break-all font-mono text-[11px] text-muted-foreground">{l.qrCode}</p>
            <Button asChild variant="link" size="sm">
              <Link to={`/warehouses/${warehouse.id}/labels?root=${l.id}`}>
                <Printer />
                {l.childCount > 0 ? t('labels.printSubtree') : t('labels.printOne')}
              </Link>
            </Button>
          </div>
          <dl className="grid grid-cols-2 content-start gap-4 text-sm md:grid-cols-3">
            <Info label={t('location.quantity')} value={formatQty(l.quantity, locale)} />
            <Info label={t('warehouse.products')} value={String(l.productCount)} />
            <Info label={t('location.assets')} value={String(l.assetCount)} />
            <Info label={t('location.children')} value={String(l.childCount)} />
            <Info
              label={t('location.capacity')}
              value={l.capacity ? `${formatQty(l.capacity, locale)}${l.capacityUnit ? ` ${l.capacityUnit.code}` : ''}` : t('common.none')}
            />
            <Info label={t('location.maxWeight')} value={l.maxWeightKg ? formatQty(l.maxWeightKg, locale) : t('common.none')} />
          </dl>
        </CardContent>
      </Card>
      {can('inventory.read') && <ContentsCard location={l} />}
    </div>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-medium text-navy-900">{value}</dd>
    </div>
  );
}

type StockLine = NonNullable<ReturnType<typeof useLocationContents>['data']>['stock'][number];
type AssetLine = NonNullable<ReturnType<typeof useLocationContents>['data']>['assets'][number];

function ContentsCard({ location }: { location: LocationDetail }) {
  const { t, pick, locale } = useI18n();
  const isLeaf = location.childCount === 0;
  const [includeChildren, setIncludeChildren] = useState(true);
  const contents = useLocationContents(location.id, includeChildren || isLeaf, true);

  const stockColumns: Column<StockLine>[] = [
    {
      key: 'product',
      header: t('products.title'),
      cell: (s) => (
        <Link to={`/products/${s.productId}`} className="hover:underline">
          <span className="block font-medium">{pick(s.name, s.nameTh)}</span>
          <span className="font-mono text-xs text-muted-foreground">{s.sku}</span>
        </Link>
      ),
    },
    { key: 'location', header: t('location.slot'), cell: (s) => <span className="font-mono">{s.locationCode}</span> },
    { key: 'qty', header: t('location.quantity'), className: 'text-right tabular-nums', headerClassName: 'text-right', cell: (s) => `${formatQty(s.quantity, locale)} ${s.unit.code}` },
    { key: 'value', header: t('warehouse.value'), className: 'text-right tabular-nums', headerClassName: 'text-right', cell: (s) => formatMoney(s.totalValue, locale) },
  ];
  const assetColumns: Column<AssetLine>[] = [
    { key: 'code', header: t('location.assetCode'), cell: (a) => <span className="font-mono">{a.assetCode}</span> },
    { key: 'serial', header: t('location.serial'), cell: (a) => <span className="font-mono">{a.serialNumber}</span> },
    { key: 'product', header: t('products.title'), cell: (a) => pick(a.productName, a.productNameTh) },
    { key: 'location', header: t('location.slot'), cell: (a) => <span className="font-mono">{a.locationCode}</span> },
    { key: 'status', header: t('common.status'), cell: (a) => <Badge variant="outline">{a.status}</Badge> },
  ];

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle>{t('location.contents')}</CardTitle>
        {!isLeaf && (
          <div className="flex items-center gap-2">
            <Checkbox id="contents-children" checked={includeChildren} onChange={(e) => setIncludeChildren(e.target.checked)} />
            <Label htmlFor="contents-children" className="font-normal">
              {t('location.includeChildren')}
            </Label>
          </div>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {contents.data?.truncated && <Alert variant="warning">{t('location.truncated')}</Alert>}
        <DataTable
          label={t('location.contents')}
          columns={stockColumns}
          rows={contents.data?.stock}
          rowKey={(s) => `${s.locationId}:${s.productId}`}
          loading={contents.isPending}
          error={contents.error}
          empty={t('location.noStock')}
        />
        {(contents.data?.assets.length ?? 0) > 0 && (
          <DataTable label={t('location.assets')} columns={assetColumns} rows={contents.data?.assets} rowKey={(a) => a.id} />
        )}
      </CardContent>
    </Card>
  );
}
