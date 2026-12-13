// File: backend/src/modules/reports/report-kit.ts
// Report keys, filters, column / definition types and the SQL helpers shared by every report family.
// (Moved out of report-definitions.ts in V3-D so inventory, asset and repair reports live in separate files.)
//
// The standard reports (quantities only: the system holds no prices or values). Each definition declares its columns (th/en headers, type, relative width,
// totals) and the filters it understands, and builds one SQL statement (no ORDER BY / LIMIT) that the
// ReportsService wraps for paging, counting, totals and file export.
//
// Date semantics (docs/04 §2.11):
//   * document reports (stock-in, stock-out, employee-issues) filter on the document date (transaction_date);
//   * ledger reports (stock-movement, stock-balance / stock-summary as of a date) use the posting time
//     (posted_at, Bangkok day) and the ledger order (entry_no), so balances agree with the ledger.
// Only POSTED documents are reported; a reversed document is excluded together with its reversal.
import type { Locale } from '../../common/i18n/locale';
import { likePattern } from '../../common/pagination/sort';
import { categorySubtree, dayEnd, dayStart, SqlParams, warehouseCondition, type ReportScope } from './report-scope';

export const REPORT_KEYS = [
  // Inventory (V3 §17: 11 reports; stock-summary is the grouped view of the stock balance)
  'stock-balance',
  'stock-summary',
  'stock-movement',
  'stock-in',
  'stock-out',
  'stock-returns',
  'stock-transfers',
  'stock-adjustments',
  'stock-counts',
  'stock-by-lot',
  'low-stock',
  'warehouses',
  'slots',
  // Assets (7)
  'assets',
  'asset-status',
  'asset-assignments',
  'employee-issues',
  'asset-returns',
  'asset-locations',
  'asset-disposals',
  'assets-by-department',
  'warranty-expiring',
  // Repairs (9)
  'repair-requests',
  'repair-status',
  'repair-history',
  'repair-by-technician',
  'repair-by-department',
  'frequent-repairs',
  'repair-duration',
  'overdue-repairs',
  'repair-parts',
  // System (1)
  'audit-logs',
] as const;
export type ReportKey = (typeof REPORT_KEYS)[number];

export const FILTER_KEYS = [
  'warehouseId',
  'productId',
  'lotId',
  'categoryId',
  'itemType',
  'supplierId',
  'employeeId',
  'departmentId',
  'transactionType',
  'assetStatus',
  'warrantyState',
  'stockStatus',
  'slotState',
  'groupBy',
  'dateFrom',
  'dateTo',
  'asOfDate',
  'search',
  'outstandingOnly',
  'countStatus',
  'repairStatus',
  'priority',
  'problemType',
  'technicianId',
  'activeOnly',
] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];

export interface ReportFilters {
  warehouseId?: string;
  productId?: string;
  /** Lots (Phase 6): reports whose rows carry a lot. */
  lotId?: string;
  categoryId?: string;
  itemType?: string;
  supplierId?: string;
  employeeId?: string;
  departmentId?: string;
  transactionType?: string;
  assetStatus?: string;
  warrantyState?: 'NONE' | 'ACTIVE' | 'EXPIRING' | 'EXPIRED';
  stockStatus?: 'LOW_STOCK' | 'OUT_OF_STOCK';
  slotState?: 'EMPTY' | 'IN_USE' | 'FULL';
  groupBy?: GroupBy;
  dateFrom?: string;
  dateTo?: string;
  asOfDate?: string;
  search?: string;
  outstandingOnly?: boolean;
  countStatus?: string;
  repairStatus?: string;
  priority?: string;
  problemType?: string;
  technicianId?: string;
  activeOnly?: boolean;
  /** Column key to sort by ("-key" = descending); not a filter. */
  sort?: string;
}

export const GROUP_BYS = ['PRODUCT', 'WAREHOUSE', 'CATEGORY'] as const;
export type GroupBy = (typeof GROUP_BYS)[number];

export const REPORT_GROUPS = ['INVENTORY', 'ASSET', 'REPAIR', 'SYSTEM'] as const;
export type ReportGroup = (typeof REPORT_GROUPS)[number];

export type ColumnType = 'text' | 'code' | 'int' | 'qty' | 'percent' | 'date' | 'datetime';

export interface ReportColumn {
  key: string;
  th: string;
  en: string;
  type: ColumnType;
  /** Relative width (PDF) / characters (Excel). */
  width: number;
  /** Summed in the totals row. */
  total?: boolean;
}

export interface ReportContext {
  scope: ReportScope;
  filters: ReportFilters;
  locale: Locale;
  /** asset.warranty_alert_days */
  alertDays: number;
}

export interface ReportSql {
  sql: string;
  params: unknown[];
  /** ORDER BY over the output columns of `sql` (aliased as r). Must be deterministic. */
  orderBy: string;
}

export interface ReportDefinition {
  key: ReportKey;
  group: ReportGroup;
  /** Extra permission needed besides report.read (repair reports need repair.read). */
  requires?: string;
  th: string;
  en: string;
  descriptionTh: string;
  descriptionEn: string;
  filters: readonly FilterKey[];
  /** PDF page orientation. */
  landscape: boolean;
  columns(filters: ReportFilters): ReportColumn[];
  build(ctx: ReportContext): ReportSql;
}

export const col = (key: string, th: string, en: string, type: ColumnType, width: number, total = false): ReportColumn => ({ key, th, en, type, width, total });

export const qtyText = (expr: string) => `trim_scale(${expr})::text`;

/** WHERE builder over a SqlParams collector. */
export class Conditions {
  readonly list: string[] = [];
  constructor(readonly params: SqlParams) {}
  push(sql: string | null): void {
    if (sql) this.list.push(sql);
  }
  add(value: unknown, sql: (p: string) => string): void {
    if (value === undefined || value === null || value === '') return;
    this.list.push(sql(this.params.add(value)));
  }
  get sql(): string {
    return this.list.length ? `WHERE ${this.list.join('\n  AND ')}` : '';
  }
  and(): string {
    return this.list.length ? ` AND ${this.list.join(' AND ')}` : '';
  }
}

/**
 * Lot of a document line (alias i = stock_transaction_items): the engine splits lines per lot, so a line
 * has at most one lot. Adds aliases il (lot_id) and lt (lots).
 */
export const ITEM_LOT_JOIN = `LEFT JOIN LATERAL (SELECT lg.lot_id FROM stock_ledger lg
                                    WHERE lg.transaction_item_id = i.id AND lg.lot_id IS NOT NULL LIMIT 1) il ON true
         LEFT JOIN lots lt ON lt.id = il.lot_id`;

/** Product filters shared by most reports (alias p = products). */
export function productConditions(where: Conditions, f: ReportFilters): void {
  where.add(f.productId, (p) => `p.id = ${p}`);
  where.add(f.categoryId, (p) => `p.category_id IN ${categorySubtree(p)}`);
  where.add(f.itemType, (p) => `p.item_type = ${p}::item_type`);
}

export function dateRange(where: Conditions, f: ReportFilters, column: string, mode: 'date' | 'timestamp'): void {
  if (mode === 'date') {
    where.add(f.dateFrom, (p) => `${column} >= ${p}::date`);
    where.add(f.dateTo, (p) => `${column} <= ${p}::date`);
  } else {
    where.add(f.dateFrom, (p) => `${column} >= ${dayStart(p)}`);
    where.add(f.dateTo, (p) => `${column} < ${dayEnd(p)}`);
  }
}

/**
 * Stock per (product, location): current balances, or — with asOfDate — the last ledger balance of every
 * (location, product) posted before the end of that Bangkok day. Rows with zero quantity are dropped.
 * Columns: product_id, warehouse_id, location_id, qty.
 */
export function balanceSource(scope: ReportScope, asOfDate: string | undefined, params: SqlParams): string {
  if (!asOfDate) {
    const wh = warehouseCondition(scope, 'sb.warehouse_id', params);
    return `SELECT sb.product_id, sb.warehouse_id, sb.location_id, sb.quantity AS qty
              FROM stock_balances sb WHERE sb.quantity > 0${wh ? ` AND ${wh}` : ''}`;
  }
  const bound = dayEnd(params.add(asOfDate));
  const wh = warehouseCondition(scope, 'l.warehouse_id', params);
  return `SELECT * FROM (
            SELECT DISTINCT ON (l.location_id, l.product_id)
                   l.product_id, l.warehouse_id, l.location_id, l.balance_qty_after AS qty
              FROM stock_ledger l
             WHERE l.posted_at < ${bound}${wh ? ` AND ${wh}` : ''}
             ORDER BY l.location_id, l.product_id, l.entry_no DESC) lb
           WHERE lb.qty > 0`;
}

