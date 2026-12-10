// File: frontend/src/components/data-table/DataTable.tsx
// Shared table for list pages: sortable headers, loading / empty / error states and paging.
// Works with server paging (pass `pagination`) or with a full array (sort/paginate client-side
// with `useClientTable`).
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Alert, Skeleton } from '@/components/ui/feedback';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useI18n } from '@/i18n/I18nProvider';
import { cn } from '@/lib/utils';

export type SortDir = 'asc' | 'desc';
export interface SortState {
  field: string;
  dir: SortDir;
}

export interface Column<T> {
  key: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  /** Enables sorting on this column, by this API / accessor field. */
  sortField?: string;
  className?: string;
  headerClassName?: string;
}

export interface PaginationProps {
  page: number;
  totalPages: number;
  total: number;
  onPageChange: (page: number) => void;
}

export interface DataTableProps<T> {
  columns: Column<T>[];
  rows: T[] | undefined;
  rowKey: (row: T) => string;
  loading?: boolean;
  error?: unknown;
  empty?: ReactNode;
  sort?: SortState;
  onSortChange?: (sort: SortState) => void;
  pagination?: PaginationProps;
  rowClassName?: (row: T) => string | undefined;
  /** Accessible table name. */
  label?: string;
}

/** "field:dir" <-> SortState (the API's sort syntax). */
export function parseSort(value: string | null | undefined, fallback: SortState): SortState {
  const [field, dir] = (value ?? '').split(':');
  return field && (dir === 'asc' || dir === 'desc') ? { field, dir } : fallback;
}
export const formatSort = (s: SortState) => `${s.field}:${s.dir}`;

export function nextSort(current: SortState | undefined, field: string): SortState {
  if (current?.field !== field) return { field, dir: 'asc' };
  return { field, dir: current.dir === 'asc' ? 'desc' : 'asc' };
}

export function DataTable<T>({ columns, rows, rowKey, loading, error, empty, sort, onSortChange, pagination, rowClassName, label }: DataTableProps<T>) {
  const { t } = useI18n();
  return (
    <div>
      {error ? (
        <div className="p-4">
          <Alert variant="error">{error instanceof Error ? error.message : String(error)}</Alert>
        </div>
      ) : (
        <Table aria-label={label} aria-busy={loading || undefined}>
          <TableHeader>
            <TableRow>
              {columns.map((col) => {
                const active = sort && col.sortField === sort.field;
                return (
                  <TableHead
                    key={col.key}
                    className={col.headerClassName}
                    aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                  >
                    {col.sortField && onSortChange ? (
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 uppercase hover:text-foreground"
                        onClick={() => onSortChange(nextSort(sort, col.sortField!))}
                        title={active && sort.dir === 'asc' ? t('common.sortDesc') : t('common.sortAsc')}
                      >
                        {col.header}
                        {active ? sort.dir === 'asc' ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" /> : <ArrowUpDown className="size-3 opacity-40" />}
                      </button>
                    ) : (
                      col.header
                    )}
                  </TableHead>
                );
              })}
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading && !rows?.length
              ? Array.from({ length: 5 }, (_, i) => (
                  <TableRow key={`skeleton-${i}`}>
                    <TableCell colSpan={columns.length}>
                      <Skeleton className="h-6" />
                    </TableCell>
                  </TableRow>
                ))
              : null}
            {!loading && rows?.length === 0 && (
              <TableRow>
                <TableCell colSpan={columns.length} className="py-10 text-center text-muted-foreground">
                  {empty ?? t('common.empty')}
                </TableCell>
              </TableRow>
            )}
            {rows?.map((row) => (
              <TableRow key={rowKey(row)} className={cn('hover:bg-muted/50', rowClassName?.(row))}>
                {columns.map((col) => (
                  <TableCell key={col.key} className={col.className}>
                    {col.cell(row)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {pagination && <Pager {...pagination} />}
    </div>
  );
}

export function Pager({ page, totalPages, total, onPageChange }: PaginationProps) {
  const { t } = useI18n();
  const pages = Math.max(1, totalPages);
  return (
    <div className="flex items-center justify-between border-t p-3 text-sm text-muted-foreground">
      <span>{t('common.results', { count: total })}</span>
      <div className="flex items-center gap-2">
        <span>{t('common.page', { page, total: pages })}</span>
        <Button variant="outline" size="icon" aria-label={t('common.previous')} disabled={page <= 1} onClick={() => onPageChange(page - 1)}>
          <ChevronLeft />
        </Button>
        <Button variant="outline" size="icon" aria-label={t('common.next')} disabled={page >= pages} onClick={() => onPageChange(page + 1)}>
          <ChevronRight />
        </Button>
      </div>
    </div>
  );
}

type Accessor<T> = (row: T) => string | number | boolean | null | undefined;

/** Client-side search, sort and paging for small, fully loaded lists (units, categories, departments). */
export function useClientTable<T>(
  rows: T[] | undefined,
  options: { search: string; searchText: (row: T) => string; accessors: Record<string, Accessor<T>>; initialSort: SortState; pageSize?: number },
) {
  const [sort, setSort] = useState<SortState>(options.initialSort);
  const [page, setPage] = useState(1);
  const pageSize = options.pageSize ?? 25;
  const { search, searchText, accessors } = options;

  const filtered = useMemo(() => {
    const q = search.trim().toLocaleLowerCase();
    const list = (rows ?? []).filter((r) => !q || searchText(r).toLocaleLowerCase().includes(q));
    const get = accessors[sort.field];
    if (!get) return list;
    const dir = sort.dir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      const x = get(a);
      const y = get(b);
      if (x === y) return 0;
      if (x === null || x === undefined) return 1;
      if (y === null || y === undefined) return -1;
      return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'th')) * dir;
    });
  }, [rows, search, searchText, accessors, sort]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const current = Math.min(page, totalPages);
  return {
    rows: filtered.slice((current - 1) * pageSize, current * pageSize),
    sort,
    setSort: (s: SortState) => {
      setSort(s);
      setPage(1);
    },
    pagination: { page: current, totalPages, total: filtered.length, onPageChange: setPage },
  };
}
