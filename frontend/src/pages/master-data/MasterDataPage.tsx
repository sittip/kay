// /master-data: categories (tree), units, suppliers and departments, one tab each.
import { ChevronDown, ChevronRight, FolderPlus, Pencil, Plus, Power, PowerOff, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  useAllDepartments,
  useCategories,
  useCategoryTree,
  useSetMasterStatus,
  useSuppliers,
  useUnits,
} from '@/api/catalog';
import type { Schemas } from '@/api/client';
import { useAuth } from '@/auth/AuthProvider';
import { DataTable, formatSort, parseSort, useClientTable, type Column } from '@/components/data-table/DataTable';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Alert, PageHeader, Skeleton } from '@/components/ui/feedback';
import { Checkbox, Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useI18n } from '@/i18n/I18nProvider';
import type { MessageKey } from '@/i18n/messages';
import { toastError } from '@/lib/errors';
import { useListParams } from '@/lib/use-list-params';
import { cn } from '@/lib/utils';
import { CategoryDialog, DepartmentDialog, SupplierDialog, UnitDialog } from './MasterDialogs';
import { flattenTree } from './tree';

const TABS = ['categories', 'units', 'suppliers', 'departments'] as const;
type Tab = (typeof TABS)[number];

const CREATE_LABEL: Record<Tab, MessageKey> = {
  categories: 'category.create',
  units: 'unit.create',
  suppliers: 'supplier.create',
  departments: 'department.create',
};

export function MasterDataPage() {
  const { t } = useI18n();
  const { can } = useAuth();
  const list = useListParams();
  const tab: Tab = (TABS as readonly string[]).includes(list.get('tab')) ? (list.get('tab') as Tab) : 'categories';
  // Local state mirrors the URL: router updates run in a transition, and a controlled checkbox
  // bound straight to the URL would flick back until that transition commits.
  const [showInactive, setShowInactive] = useState(list.get('inactive') === '1');
  const canManage = can('master.manage');
  const [creating, setCreating] = useState(false);

  return (
    <>
      <PageHeader
        title={t('master.title')}
        description={t('master.subtitle')}
        actions={
          canManage && (
            <Button onClick={() => setCreating(true)}>
              <Plus />
              {t(CREATE_LABEL[tab])}
            </Button>
          )
        }
      />
      {!canManage && (
        <Alert className="mb-4" variant="info">
          {t('master.readOnlyNote')}
        </Alert>
      )}
      <div role="tablist" aria-label={t('master.title')} className="mb-4 flex gap-1 overflow-x-auto border-b">
        {TABS.map((id) => (
          <button
            key={id}
            role="tab"
            type="button"
            id={`tab-${id}`}
            aria-selected={tab === id}
            aria-controls={`panel-${id}`}
            onClick={() => {
              list.setSearchInput('');
              list.update({ tab: id === 'categories' ? undefined : id, search: undefined, sort: undefined });
            }}
            className={cn(
              '-mb-px whitespace-nowrap border-b-2 px-4 py-2 text-sm font-medium transition-colors',
              tab === id ? 'border-navy-700 text-navy-900' : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {t(`master.tab.${id}`)}
          </button>
        ))}
      </div>
      <Card role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        <div className="flex flex-col gap-3 border-b p-4 md:flex-row md:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label={t('common.search')}
              placeholder={tab === 'suppliers' ? t('supplier.searchPlaceholder') : t('common.search')}
              className="pl-9"
              value={list.searchInput}
              onChange={(e) => list.setSearchInput(e.target.value)}
            />
          </div>
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            <Checkbox checked={showInactive} onChange={(e) => {
                setShowInactive(e.target.checked);
                list.update({ inactive: e.target.checked ? '1' : undefined });
              }} />
            {t('common.showInactive')}
          </label>
        </div>
        {tab === 'categories' && <CategoriesTab search={list.search} showInactive={showInactive} canManage={canManage} creating={creating} setCreating={setCreating} />}
        {tab === 'units' && <UnitsTab search={list.search} showInactive={showInactive} canManage={canManage} creating={creating} setCreating={setCreating} />}
        {tab === 'suppliers' && <SuppliersTab list={list} showInactive={showInactive} canManage={canManage} creating={creating} setCreating={setCreating} />}
        {tab === 'departments' && <DepartmentsTab search={list.search} showInactive={showInactive} canManage={canManage} creating={creating} setCreating={setCreating} />}
      </Card>
    </>
  );
}

interface TabProps {
  showInactive: boolean;
  canManage: boolean;
  creating: boolean;
  setCreating: (open: boolean) => void;
}

function StatusBadge({ active }: { active: boolean }) {
  const { t } = useI18n();
  return active ? <Badge variant="success">{t('common.active')}</Badge> : <Badge variant="muted">{t('common.inactive')}</Badge>;
}

/** Activate / deactivate button; the API explains refusals (IN_USE etc.) in its message. */
function StatusButton({ resource, row, label }: { resource: 'categories' | 'units' | 'suppliers' | 'departments'; row: { id: string; version: string; isActive: boolean }; label: string }) {
  const { t } = useI18n();
  const mutation = useSetMasterStatus(resource);
  const action = row.isActive ? t('common.deactivate') : t('common.activate');
  return (
    <Button
      variant="ghost"
      size="icon"
      title={action}
      aria-label={`${action} ${label}`}
      disabled={mutation.isPending}
      onClick={async () => {
        try {
          await mutation.mutateAsync({ id: row.id, version: row.version, isActive: !row.isActive });
          toast.success(t('common.statusChanged'));
        } catch (err) {
          toastError(err, (id) => t('common.requestId', { id }));
        }
      }}
    >
      {row.isActive ? <PowerOff className="text-destructive" /> : <Power className="text-emerald-600" />}
    </Button>
  );
}

function EditButton({ label, onClick }: { label: string; onClick: () => void }) {
  const { t } = useI18n();
  return (
    <Button variant="ghost" size="icon" title={t('common.edit')} aria-label={`${t('common.edit')} ${label}`} onClick={onClick}>
      <Pencil />
    </Button>
  );
}

// --- categories --------------------------------------------------------------------------------

type CategoryNode = Schemas['CategoryTreeNodeDto'];
type Category = Schemas['CategoryDto'];

function CategoriesTab({ search, showInactive, canManage, creating, setCreating }: TabProps & { search: string }) {
  const { t, pick } = useI18n();
  const tree = useCategoryTree(showInactive);
  const all = useCategories(true, canManage);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Category | undefined>();
  const [parent, setParent] = useState<Category | undefined>();

  // Roots start expanded so the first level of sub-categories is visible.
  const effectiveExpanded = useMemo(() => {
    const set = new Set(expanded);
    if (!expanded.has('__init')) tree.data?.forEach((r) => set.add(r.id));
    return set;
  }, [expanded, tree.data]);

  const rows = useMemo(
    () =>
      flattenTree<CategoryNode>(tree.data ?? [], {
        expanded: effectiveExpanded,
        search,
        text: (n) => `${n.code} ${n.name} ${n.nameTh ?? ''}`,
      }),
    [tree.data, effectiveExpanded, search],
  );

  const toggle = (id: string) =>
    setExpanded(() => {
      const next = new Set(effectiveExpanded);
      next.add('__init');
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const dialogOpen = creating || !!editing || !!parent;
  const closeDialog = (open: boolean) => {
    if (open) return;
    setCreating(false);
    setEditing(undefined);
    setParent(undefined);
  };

  if (tree.error) return <Alert className="m-4" variant="error">{(tree.error as Error).message}</Alert>;
  return (
    <>
      <Table aria-label={t('master.tab.categories')}>
        <TableHeader>
          <TableRow>
            <TableHead>{t('common.code')} / {t('user.name')}</TableHead>
            <TableHead>{t('category.itemType')}</TableHead>
            <TableHead className="text-right">{t('master.productCount')}</TableHead>
            <TableHead>{t('common.status')}</TableHead>
            {canManage && <TableHead className="text-right">{t('common.actions')}</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {tree.isPending &&
            Array.from({ length: 5 }, (_, i) => (
              <TableRow key={i}>
                <TableCell colSpan={5}>
                  <Skeleton className="h-6" />
                </TableCell>
              </TableRow>
            ))}
          {!tree.isPending && rows.length === 0 && (
            <TableRow>
              <TableCell colSpan={5} className="py-10 text-center text-muted-foreground">
                {t('common.empty')}
              </TableCell>
            </TableRow>
          )}
          {rows.map(({ node, depth, hasChildren, expanded: open }) => {
            const label = pick(node.name, node.nameTh);
            return (
              <TableRow key={node.id} className={cn('hover:bg-muted/50', !node.isActive && 'text-muted-foreground')}>
                <TableCell>
                  <div className="flex items-center gap-1" style={{ paddingLeft: depth * 20 }}>
                    {hasChildren ? (
                      <button
                        type="button"
                        className="rounded p-0.5 hover:bg-muted"
                        aria-expanded={open}
                        aria-label={label}
                        onClick={() => toggle(node.id)}
                        disabled={!!search}
                      >
                        {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                      </button>
                    ) : (
                      <span className="inline-block w-5" />
                    )}
                    <span className="font-mono text-xs text-muted-foreground">{node.code}</span>
                    <span className="font-medium text-foreground">{label}</span>
                  </div>
                </TableCell>
                <TableCell>
                  <Badge variant="outline">{t(`itemType.${node.itemType}`)}</Badge>
                </TableCell>
                <TableCell className="text-right tabular-nums">{node.productCount}</TableCell>
                <TableCell>
                  <StatusBadge active={node.isActive} />
                </TableCell>
                {canManage && (
                  <TableCell className="whitespace-nowrap text-right">
                    <Button
                      variant="ghost"
                      size="icon"
                      title={t('category.addChild')}
                      aria-label={`${t('category.addChild')} ${label}`}
                      disabled={!node.isActive}
                      onClick={() => setParent(node)}
                    >
                      <FolderPlus />
                    </Button>
                    <EditButton label={label} onClick={() => setEditing(node)} />
                    <StatusButton resource="categories" row={node} label={label} />
                  </TableCell>
                )}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {canManage && (
        <CategoryDialog open={dialogOpen} onOpenChange={closeDialog} editing={editing} parent={parent} categories={all.data ?? []} />
      )}
    </>
  );
}

// --- units -------------------------------------------------------------------------------------

type Unit = Schemas['UnitDto'];

function UnitsTab({ search, showInactive, canManage, creating, setCreating }: TabProps & { search: string }) {
  const { t, pick } = useI18n();
  const units = useUnits(showInactive);
  const [editing, setEditing] = useState<Unit | undefined>();
  const table = useClientTable(units.data, {
    search,
    searchText: searchUnit,
    accessors: UNIT_ACCESSORS,
    initialSort: { field: 'code', dir: 'asc' },
  });

  const columns: Column<Unit>[] = [
    { key: 'code', header: t('common.code'), sortField: 'code', cell: (u) => <span className="font-mono text-xs">{u.code}</span> },
    { key: 'name', header: t('user.name'), sortField: 'name', cell: (u) => pick(u.name, u.nameTh) },
    { key: 'decimal', header: t('unit.allowDecimal'), cell: (u) => (u.allowDecimal ? t('common.yes') : t('common.no')) },
    { key: 'products', header: t('master.productCount'), sortField: 'productCount', className: 'text-right tabular-nums', headerClassName: 'text-right', cell: (u) => u.productCount },
    { key: 'status', header: t('common.status'), cell: (u) => <StatusBadge active={u.isActive} /> },
  ];
  if (canManage) {
    columns.push({
      key: 'actions',
      header: t('common.actions'),
      className: 'whitespace-nowrap text-right',
      headerClassName: 'text-right',
      cell: (u) => (
        <>
          <EditButton label={u.code} onClick={() => setEditing(u)} />
          <StatusButton resource="units" row={u} label={u.code} />
        </>
      ),
    });
  }

  return (
    <>
      <DataTable
        label={t('master.tab.units')}
        columns={columns}
        rows={table.rows}
        rowKey={(u) => u.id}
        loading={units.isPending}
        error={units.error}
        sort={table.sort}
        onSortChange={table.setSort}
        pagination={table.pagination}
        rowClassName={(u) => (u.isActive ? undefined : 'text-muted-foreground')}
      />
      {canManage && (
        <UnitDialog
          open={creating || !!editing}
          onOpenChange={(open) => {
            if (!open) {
              setCreating(false);
              setEditing(undefined);
            }
          }}
          editing={editing}
        />
      )}
    </>
  );
}

const searchUnit = (u: Unit) => `${u.code} ${u.name} ${u.nameTh ?? ''}`;
const UNIT_ACCESSORS = { code: (u: Unit) => u.code, name: (u: Unit) => u.nameTh ?? u.name, productCount: (u: Unit) => u.productCount };

// --- suppliers (server-side paging) ------------------------------------------------------------

type Supplier = Schemas['SupplierDto'];

function SuppliersTab({ list, showInactive, canManage, creating, setCreating }: TabProps & { list: ReturnType<typeof useListParams> }) {
  const { t } = useI18n();
  const sort = parseSort(list.get('sort'), { field: 'code', dir: 'asc' });
  const suppliers = useSuppliers({
    page: list.page,
    pageSize: 20,
    search: list.search || undefined,
    isActive: showInactive ? undefined : true,
    sort: formatSort(sort),
  });
  const [editing, setEditing] = useState<Supplier | undefined>();

  const columns: Column<Supplier>[] = [
    { key: 'code', header: t('common.code'), sortField: 'code', cell: (s) => <span className="font-mono text-xs">{s.code}</span> },
    {
      key: 'name',
      header: t('user.name'),
      sortField: 'name',
      cell: (s) => (
        <>
          <p className="font-medium">{s.name}</p>
          {s.taxId && <p className="text-xs text-muted-foreground">{t('supplier.taxId')}: {s.taxId}</p>}
        </>
      ),
    },
    {
      key: 'contact',
      header: t('supplier.contactName'),
      cell: (s) => (
        <>
          <p>{s.contactName ?? '—'}</p>
          <p className="text-xs text-muted-foreground">{[s.phone, s.email].filter(Boolean).join(' · ')}</p>
        </>
      ),
    },
    { key: 'terms', header: t('supplier.paymentTerms'), cell: (s) => s.paymentTerms ?? '—' },
    { key: 'products', header: t('master.productCount'), className: 'text-right tabular-nums', headerClassName: 'text-right', cell: (s) => s.productCount },
    { key: 'status', header: t('common.status'), cell: (s) => <StatusBadge active={s.isActive} /> },
  ];
  if (canManage) {
    columns.push({
      key: 'actions',
      header: t('common.actions'),
      className: 'whitespace-nowrap text-right',
      headerClassName: 'text-right',
      cell: (s) => (
        <>
          <EditButton label={s.code} onClick={() => setEditing(s)} />
          <StatusButton resource="suppliers" row={s} label={s.code} />
        </>
      ),
    });
  }

  return (
    <>
      <DataTable
        label={t('master.tab.suppliers')}
        columns={columns}
        rows={suppliers.data?.data}
        rowKey={(s) => s.id}
        loading={suppliers.isPending}
        error={suppliers.error}
        sort={sort}
        onSortChange={(s) => list.update({ sort: formatSort(s) })}
        pagination={{
          page: list.page,
          totalPages: suppliers.data?.meta.totalPages ?? 1,
          total: suppliers.data?.meta.total ?? 0,
          onPageChange: list.setPage,
        }}
        rowClassName={(s) => (s.isActive ? undefined : 'text-muted-foreground')}
      />
      {canManage && (
        <SupplierDialog
          open={creating || !!editing}
          onOpenChange={(open) => {
            if (!open) {
              setCreating(false);
              setEditing(undefined);
            }
          }}
          editing={editing}
        />
      )}
    </>
  );
}

// --- departments -------------------------------------------------------------------------------

type Department = Schemas['DepartmentDto'];

function DepartmentsTab({ search, showInactive, canManage, creating, setCreating }: TabProps & { search: string }) {
  const { t, pick } = useI18n();
  const departments = useAllDepartments(showInactive);
  const all = useAllDepartments(true);
  const [editing, setEditing] = useState<Department | undefined>();
  const byId = useMemo(() => new Map((all.data ?? []).map((d) => [d.id, d])), [all.data]);
  const table = useClientTable(departments.data, {
    search,
    searchText: searchDepartment,
    accessors: DEPARTMENT_ACCESSORS,
    initialSort: { field: 'code', dir: 'asc' },
  });

  const columns: Column<Department>[] = [
    { key: 'code', header: t('common.code'), sortField: 'code', cell: (d) => <span className="font-mono text-xs">{d.code}</span> },
    { key: 'name', header: t('user.name'), sortField: 'name', cell: (d) => pick(d.name, d.nameTh) },
    {
      key: 'parent',
      header: t('common.parent'),
      cell: (d) => {
        const p = d.parentId ? byId.get(d.parentId) : undefined;
        return p ? pick(p.name, p.nameTh) : (d.parentCode ?? '—');
      },
    },
    { key: 'cost', header: t('department.costCenter'), cell: (d) => d.costCenter ?? '—' },
    { key: 'users', header: t('department.users'), sortField: 'userCount', className: 'text-right tabular-nums', headerClassName: 'text-right', cell: (d) => d.userCount },
    { key: 'status', header: t('common.status'), cell: (d) => <StatusBadge active={d.isActive} /> },
  ];
  if (canManage) {
    columns.push({
      key: 'actions',
      header: t('common.actions'),
      className: 'whitespace-nowrap text-right',
      headerClassName: 'text-right',
      cell: (d) => (
        <>
          <EditButton label={d.code} onClick={() => setEditing(d)} />
          <StatusButton resource="departments" row={d} label={d.code} />
        </>
      ),
    });
  }

  return (
    <>
      <DataTable
        label={t('master.tab.departments')}
        columns={columns}
        rows={table.rows}
        rowKey={(d) => d.id}
        loading={departments.isPending}
        error={departments.error}
        sort={table.sort}
        onSortChange={table.setSort}
        pagination={table.pagination}
        rowClassName={(d) => (d.isActive ? undefined : 'text-muted-foreground')}
      />
      {canManage && (
        <DepartmentDialog
          open={creating || !!editing}
          onOpenChange={(open) => {
            if (!open) {
              setCreating(false);
              setEditing(undefined);
            }
          }}
          editing={editing}
          departments={all.data ?? []}
        />
      )}
    </>
  );
}

const searchDepartment = (d: Department) => `${d.code} ${d.name} ${d.nameTh ?? ''} ${d.costCenter ?? ''}`;
const DEPARTMENT_ACCESSORS = { code: (d: Department) => d.code, name: (d: Department) => d.nameTh ?? d.name, userCount: (d: Department) => d.userCount };
