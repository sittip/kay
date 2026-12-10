// File: backend/src/modules/reports/report-definitions.ts
// The 10 standard reports. Each definition declares its columns (th/en headers, type, relative width,
// totals) and the filters it understands, and builds one SQL statement (no ORDER BY / LIMIT) that the
// ReportsService wraps for paging, counting, totals and file export.
//
// Date semantics (docs/04 §2.11):
//   * document reports (stock-in, stock-out, employee-issues) filter on the document date (transaction_date);
//   * ledger reports (stock-movement, stock-balance / stock-valuation as of a date) use the posting time
//     (posted_at, Bangkok day) and the ledger order (entry_no), so balances agree with the ledger.
// Only POSTED documents are reported; a reversed document is excluded together with its reversal.
import type { Locale } from '../../common/i18n/locale';
import { likePattern } from '../../common/pagination/sort';
import { categorySubtree, dayEnd, dayStart, localName, SqlParams, TODAY_BKK_SQL, warehouseCondition, type ReportScope } from './report-scope';

export const REPORT_KEYS = [
  'stock-balance',
  'stock-movement',
  'stock-in',
  'stock-out',
  'assets',
  'employee-issues',
  'warehouses',
  'slots',
  'low-stock',
  'stock-valuation',
] as const;
export type ReportKey = (typeof REPORT_KEYS)[number];

export const FILTER_KEYS = [
  'warehouseId',
  'productId',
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
] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];

export interface ReportFilters {
  warehouseId?: string;
  productId?: string;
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
  groupBy?: 'PRODUCT' | 'WAREHOUSE' | 'CATEGORY';
  dateFrom?: string;
  dateTo?: string;
  asOfDate?: string;
  search?: string;
  outstandingOnly?: boolean;
}

export type ColumnType = 'text' | 'code' | 'int' | 'qty' | 'money' | 'cost' | 'percent' | 'date' | 'datetime';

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

const col = (key: string, th: string, en: string, type: ColumnType, width: number, total = false): ReportColumn => ({ key, th, en, type, width, total });

const qtyText = (expr: string) => `trim_scale(${expr})::text`;
const money = (expr: string) => `round(${expr}, 2)::text`;
const cost = (expr: string) => `round(${expr}, 4)::text`;

/** WHERE builder over a SqlParams collector. */
class Conditions {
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

/** Product filters shared by most reports (alias p = products). */
function productConditions(where: Conditions, f: ReportFilters): void {
  where.add(f.productId, (p) => `p.id = ${p}`);
  where.add(f.categoryId, (p) => `p.category_id IN ${categorySubtree(p)}`);
  where.add(f.itemType, (p) => `p.item_type = ${p}::item_type`);
}

function dateRange(where: Conditions, f: ReportFilters, column: string, mode: 'date' | 'timestamp'): void {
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
 * Columns: product_id, warehouse_id, location_id, qty, value.
 */
export function balanceSource(scope: ReportScope, asOfDate: string | undefined, params: SqlParams): string {
  if (!asOfDate) {
    const wh = warehouseCondition(scope, 'sb.warehouse_id', params);
    return `SELECT sb.product_id, sb.warehouse_id, sb.location_id, sb.quantity AS qty, sb.total_value AS value
              FROM stock_balances sb WHERE sb.quantity > 0${wh ? ` AND ${wh}` : ''}`;
  }
  const bound = dayEnd(params.add(asOfDate));
  const wh = warehouseCondition(scope, 'l.warehouse_id', params);
  return `SELECT * FROM (
            SELECT DISTINCT ON (l.location_id, l.product_id)
                   l.product_id, l.warehouse_id, l.location_id, l.balance_qty_after AS qty, l.balance_value_after AS value
              FROM stock_ledger l
             WHERE l.posted_at < ${bound}${wh ? ` AND ${wh}` : ''}
             ORDER BY l.location_id, l.product_id, l.entry_no DESC) lb
           WHERE lb.qty > 0`;
}

/** On-hand quantity per product within the scope, and whether the product is stocked in it. */
function lowStockSql(ctx: ReportContext, params: SqlParams): { sql: string; orderBy: string } {
  const f = ctx.filters;
  const wh = warehouseCondition(ctx.scope, 'sb.warehouse_id', params);
  const where = new Conditions(params);
  where.push('p.is_active');
  // A restricted scope only lists products that have (or had) stock in its warehouses.
  if (ctx.scope.warehouses !== 'ALL') where.push('st.product_id IS NOT NULL');
  productConditions(where, f);
  if (f.search?.trim()) where.add(likePattern(f.search), (p) => `(p.sku ILIKE ${p} OR p.name ILIKE ${p} OR p.name_th ILIKE ${p})`);
  const status = `CASE WHEN COALESCE(st.qty, 0) = 0 THEN 'OUT_OF_STOCK' WHEN COALESCE(st.qty, 0) <= p.min_stock THEN 'LOW_STOCK' ELSE 'NORMAL' END`;
  const sql = `
    WITH st AS (SELECT sb.product_id, sum(sb.quantity) AS qty FROM stock_balances sb ${wh ? `WHERE ${wh}` : ''} GROUP BY sb.product_id)
    SELECT * FROM (
      SELECT p.id AS product_id, p.sku::text AS sku, ${localName('p', ctx.locale)} AS product_name, c.code::text AS category_code,
             u.code::text AS unit, ${qtyText('COALESCE(st.qty, 0)')} AS on_hand, ${qtyText('p.min_stock')} AS min_stock,
             ${qtyText('p.reorder_point')} AS reorder_point, ${qtyText('p.max_stock')} AS max_stock,
             ${qtyText(`GREATEST(COALESCE(NULLIF(p.max_stock, 0), NULLIF(p.reorder_point, 0), p.min_stock) - COALESCE(st.qty, 0), 0)`)} AS suggested_qty,
             ${status} AS stock_status,
             CASE WHEN p.min_stock > 0 THEN COALESCE(st.qty, 0) / p.min_stock ELSE 0 END AS cover_ratio
        FROM products p
        JOIN categories c ON c.id = p.category_id
        JOIN units u ON u.id = p.unit_id
        LEFT JOIN st ON st.product_id = p.id
        ${where.sql}) x
     WHERE x.stock_status <> 'NORMAL'${f.stockStatus ? ` AND x.stock_status = ${params.add(f.stockStatus)}` : ''}`;
  return { sql, orderBy: `r.stock_status = 'LOW_STOCK', r.cover_ratio, r.sku, r.product_id` };
}

const stockBalance: ReportDefinition = {
  key: 'stock-balance',
  th: 'รายงานสินค้าคงเหลือ',
  en: 'Stock balance',
  descriptionTh: 'ยอดคงเหลือรายสินค้า × ตำแหน่ง ณ ปัจจุบันหรือ ณ วันที่เลือก (คำนวณจาก ledger)',
  descriptionEn: 'On-hand quantity and value per product and location, now or as of a date (from the ledger)',
  filters: ['warehouseId', 'categoryId', 'itemType', 'productId', 'asOfDate', 'search'],
  landscape: true,
  columns: () => [
    col('warehouse_code', 'คลัง', 'Warehouse', 'code', 11),
    col('location_code', 'ตำแหน่ง', 'Location', 'code', 13),
    col('sku', 'รหัสสินค้า', 'SKU', 'code', 13),
    col('product_name', 'ชื่อสินค้า', 'Product', 'text', 30),
    col('category_code', 'หมวดหมู่', 'Category', 'code', 11),
    col('unit', 'หน่วย', 'Unit', 'code', 7),
    col('quantity', 'คงเหลือ', 'Quantity', 'qty', 10, true),
    col('avg_cost', 'ต้นทุนเฉลี่ย', 'Avg cost', 'cost', 11),
    col('value', 'มูลค่า', 'Value', 'money', 13, true),
  ],
  build(ctx) {
    const params = new SqlParams();
    const source = balanceSource(ctx.scope, ctx.filters.asOfDate, params);
    const where = new Conditions(params);
    productConditions(where, ctx.filters);
    if (ctx.filters.search?.trim()) {
      where.add(likePattern(ctx.filters.search), (p) => `(p.sku ILIKE ${p} OR p.name ILIKE ${p} OR p.name_th ILIKE ${p} OR loc.full_code ILIKE ${p})`);
    }
    return {
      sql: `WITH b AS (${source})
            SELECT w.code::text AS warehouse_code, loc.full_code::text AS location_code, p.sku::text AS sku,
                   ${localName('p', ctx.locale)} AS product_name, c.code::text AS category_code, u.code::text AS unit,
                   ${qtyText('b.qty')} AS quantity, ${cost('b.value / b.qty')} AS avg_cost, ${money('b.value')} AS value,
                   b.product_id, b.location_id
              FROM b
              JOIN products p ON p.id = b.product_id
              JOIN categories c ON c.id = p.category_id
              JOIN units u ON u.id = p.unit_id
              JOIN warehouses w ON w.id = b.warehouse_id
              JOIN warehouse_locations loc ON loc.id = b.location_id
              ${where.sql}`,
      params: params.values,
      orderBy: 'r.warehouse_code, r.location_code, r.sku, r.product_id',
    };
  },
};

const stockMovement: ReportDefinition = {
  key: 'stock-movement',
  th: 'รายงานความเคลื่อนไหวสินค้า',
  en: 'Stock movement',
  descriptionTh: 'ทุกรายการใน ledger (รับ/จ่าย/โอน/คืน/ปรับปรุง/กลับรายการ) พร้อมยอดคงเหลือหลังรายการของตำแหน่งนั้น',
  descriptionEn: 'Every ledger movement with the balance of its location after the movement',
  filters: ['dateFrom', 'dateTo', 'warehouseId', 'transactionType', 'categoryId', 'itemType', 'productId', 'search'],
  landscape: true,
  columns: () => [
    col('posted_at', 'วันเวลาบันทึก', 'Posted at', 'datetime', 14),
    col('transaction_no', 'เลขที่เอกสาร', 'Document', 'code', 15),
    col('transaction_type', 'ประเภท', 'Type', 'code', 11),
    col('warehouse_code', 'คลัง', 'Warehouse', 'code', 10),
    col('location_code', 'ตำแหน่ง', 'Location', 'code', 12),
    col('sku', 'รหัสสินค้า', 'SKU', 'code', 12),
    col('product_name', 'ชื่อสินค้า', 'Product', 'text', 22),
    col('qty_in', 'รับเข้า', 'In', 'qty', 8, true),
    col('qty_out', 'จ่ายออก', 'Out', 'qty', 8, true),
    col('unit_cost', 'ต้นทุน/หน่วย', 'Unit cost', 'cost', 10),
    col('value_change', 'มูลค่าเปลี่ยนแปลง', 'Value change', 'money', 12, true),
    col('balance_after', 'คงเหลือ ณ ตำแหน่ง', 'Location balance', 'qty', 10),
  ],
  build(ctx) {
    const f = ctx.filters;
    const params = new SqlParams();
    const where = new Conditions(params);
    where.push(warehouseCondition(ctx.scope, 'l.warehouse_id', params));
    dateRange(where, f, 'l.posted_at', 'timestamp');
    where.add(f.transactionType, (p) => `l.transaction_type = ${p}::transaction_type`);
    productConditions(where, f);
    if (f.search?.trim()) {
      where.add(likePattern(f.search), (p) => `(t.transaction_no ILIKE ${p} OR p.sku ILIKE ${p} OR p.name ILIKE ${p} OR p.name_th ILIKE ${p})`);
    }
    return {
      sql: `SELECT l.entry_no, l.posted_at, t.transaction_no::text AS transaction_no, l.transaction_type::text AS transaction_type,
                   w.code::text AS warehouse_code, loc.full_code::text AS location_code, p.sku::text AS sku,
                   ${localName('p', ctx.locale)} AS product_name,
                   CASE WHEN l.direction = 'IN' THEN ${qtyText('l.quantity')} END AS qty_in,
                   CASE WHEN l.direction = 'OUT' THEN ${qtyText('l.quantity')} END AS qty_out,
                   ${cost('l.unit_cost')} AS unit_cost, ${money('l.value_change')} AS value_change,
                   ${qtyText('l.balance_qty_after')} AS balance_after, l.transaction_id
              FROM stock_ledger l
              JOIN stock_transactions t ON t.id = l.transaction_id
              JOIN products p ON p.id = l.product_id
              JOIN warehouses w ON w.id = l.warehouse_id
              JOIN warehouse_locations loc ON loc.id = l.location_id
              ${where.sql}`,
      params: params.values,
      orderBy: 'r.entry_no',
    };
  },
};

function documentLines(type: 'STOCK_IN' | 'STOCK_OUT', ctx: ReportContext): ReportSql {
  const f = ctx.filters;
  const params = new SqlParams();
  const where = new Conditions(params);
  where.push(`t.transaction_type = '${type}'`);
  where.push(`t.status = 'POSTED'`);
  where.push(warehouseCondition(ctx.scope, 't.warehouse_id', params));
  dateRange(where, f, 't.transaction_date', 'date');
  productConditions(where, f);
  if (type === 'STOCK_IN') where.add(f.supplierId, (p) => `t.supplier_id = ${p}`);
  if (type === 'STOCK_OUT') {
    where.add(f.employeeId, (p) => `t.requester_id = ${p}`);
    where.add(f.departmentId, (p) => `t.requester_department_id = ${p}`);
  }
  if (f.search?.trim()) {
    where.add(
      likePattern(f.search),
      (p) => `(t.transaction_no ILIKE ${p} OR t.reference_doc_no ILIKE ${p} OR p.sku ILIKE ${p} OR p.name ILIKE ${p}
               OR p.name_th ILIKE ${p} OR i.serial_number ILIKE ${p})`,
    );
  }
  const specific =
    type === 'STOCK_IN'
      ? `s.name AS supplier_name, t.reference_doc_no, tl.full_code::text AS location_code,`
      : `rq.employee_code::text AS employee_code, ${localName('rq', ctx.locale, 'full_name_th', 'full_name')} AS employee_name,
         ${localName('d', ctx.locale)} AS department_name, t.purpose, fl.full_code::text AS location_code,
         ${qtyText('i.returned_quantity')} AS returned_quantity,`;
  const joins =
    type === 'STOCK_IN'
      ? `LEFT JOIN suppliers s ON s.id = t.supplier_id
         LEFT JOIN warehouse_locations tl ON tl.id = i.to_location_id`
      : `LEFT JOIN users rq ON rq.id = t.requester_id
         LEFT JOIN departments d ON d.id = t.requester_department_id
         LEFT JOIN warehouse_locations fl ON fl.id = i.from_location_id`;
  return {
    sql: `SELECT t.transaction_date::text AS doc_date, t.transaction_no::text AS transaction_no, i.line_no,
                 w.code::text AS warehouse_code, ${specific}
                 p.sku::text AS sku, ${localName('p', ctx.locale)} AS product_name, i.serial_number, u.code::text AS unit,
                 ${qtyText('i.quantity')} AS quantity, ${cost('i.unit_cost')} AS unit_cost, ${money('i.total_cost')} AS total_cost,
                 t.id AS transaction_id
            FROM stock_transaction_items i
            JOIN stock_transactions t ON t.id = i.transaction_id
            JOIN warehouses w ON w.id = t.warehouse_id
            JOIN products p ON p.id = i.product_id
            JOIN units u ON u.id = p.unit_id
            ${joins}
            ${where.sql}`,
    params: params.values,
    orderBy: 'r.doc_date, r.transaction_no, r.line_no',
  };
}

const stockIn: ReportDefinition = {
  key: 'stock-in',
  th: 'รายงานการรับสินค้า',
  en: 'Goods received',
  descriptionTh: 'รายการรับสินค้าเข้าคลังตามวันที่เอกสาร (เฉพาะเอกสารที่บันทึกแล้วและไม่ถูกกลับรายการ)',
  descriptionEn: 'Received lines by document date (posted documents that were not reversed)',
  filters: ['dateFrom', 'dateTo', 'warehouseId', 'supplierId', 'categoryId', 'itemType', 'productId', 'search'],
  landscape: true,
  columns: () => [
    col('doc_date', 'วันที่', 'Date', 'date', 9),
    col('transaction_no', 'เลขที่เอกสาร', 'Document', 'code', 14),
    col('warehouse_code', 'คลัง', 'Warehouse', 'code', 10),
    col('supplier_name', 'ผู้จำหน่าย', 'Supplier', 'text', 16),
    col('reference_doc_no', 'เอกสารอ้างอิง', 'Reference', 'code', 11),
    col('sku', 'รหัสสินค้า', 'SKU', 'code', 12),
    col('product_name', 'ชื่อสินค้า', 'Product', 'text', 22),
    col('serial_number', 'Serial', 'Serial', 'code', 11),
    col('location_code', 'เข้าตำแหน่ง', 'To location', 'code', 11),
    col('quantity', 'จำนวน', 'Quantity', 'qty', 8, true),
    col('unit', 'หน่วย', 'Unit', 'code', 6),
    col('unit_cost', 'ราคา/หน่วย', 'Unit cost', 'cost', 10),
    col('total_cost', 'มูลค่า', 'Amount', 'money', 11, true),
  ],
  build: (ctx) => documentLines('STOCK_IN', ctx),
};

const stockOut: ReportDefinition = {
  key: 'stock-out',
  th: 'รายงานการเบิกสินค้า',
  en: 'Goods issued',
  descriptionTh: 'รายการเบิกสินค้าตามวันที่เอกสาร พร้อมจำนวนที่คืนแล้ว (เฉพาะเอกสารที่บันทึกแล้วและไม่ถูกกลับรายการ)',
  descriptionEn: 'Issued lines by document date with the quantity already returned (posted, not reversed)',
  filters: ['dateFrom', 'dateTo', 'warehouseId', 'employeeId', 'departmentId', 'categoryId', 'itemType', 'productId', 'search'],
  landscape: true,
  columns: () => [
    col('doc_date', 'วันที่', 'Date', 'date', 9),
    col('transaction_no', 'เลขที่เอกสาร', 'Document', 'code', 14),
    col('warehouse_code', 'คลัง', 'Warehouse', 'code', 10),
    col('employee_name', 'ผู้เบิก', 'Requester', 'text', 15),
    col('department_name', 'แผนก', 'Department', 'text', 12),
    col('purpose', 'วัตถุประสงค์', 'Purpose', 'text', 13),
    col('sku', 'รหัสสินค้า', 'SKU', 'code', 12),
    col('product_name', 'ชื่อสินค้า', 'Product', 'text', 20),
    col('serial_number', 'Serial', 'Serial', 'code', 10),
    col('quantity', 'จำนวน', 'Quantity', 'qty', 7, true),
    col('returned_quantity', 'คืนแล้ว', 'Returned', 'qty', 7, true),
    col('unit', 'หน่วย', 'Unit', 'code', 6),
    col('total_cost', 'มูลค่า', 'Amount', 'money', 10, true),
  ],
  build: (ctx) => documentLines('STOCK_OUT', ctx),
};

const WARRANTY_STATE_SQL = (alertParam: string) => `CASE WHEN a.warranty_end IS NULL THEN 'NONE'
         WHEN a.warranty_end < ${TODAY_BKK_SQL} THEN 'EXPIRED'
         WHEN a.warranty_end <= ${TODAY_BKK_SQL} + ${alertParam}::int THEN 'EXPIRING'
         ELSE 'ACTIVE' END`;

const assets: ReportDefinition = {
  key: 'assets',
  th: 'รายงานทรัพย์สิน',
  en: 'Assets',
  descriptionTh: 'ทะเบียนทรัพย์สินพร้อมสถานะ ผู้ถือครอง ตำแหน่ง และสถานะประกัน',
  descriptionEn: 'Asset register with status, holder, location and warranty state',
  filters: ['warehouseId', 'assetStatus', 'warrantyState', 'employeeId', 'departmentId', 'categoryId', 'productId', 'search'],
  landscape: true,
  columns: () => [
    col('asset_code', 'รหัสทรัพย์สิน', 'Asset code', 'code', 13),
    col('serial_number', 'Serial', 'Serial', 'code', 12),
    col('product_name', 'สินค้า', 'Product', 'text', 20),
    col('status', 'สถานะ', 'Status', 'code', 9),
    col('condition', 'สภาพ', 'Condition', 'code', 8),
    col('warehouse_code', 'คลัง', 'Warehouse', 'code', 10),
    col('location_code', 'ตำแหน่ง', 'Location', 'code', 11),
    col('holder_name', 'ผู้ถือครอง', 'Holder', 'text', 14),
    col('department_name', 'แผนก', 'Department', 'text', 12),
    col('purchase_date', 'วันที่ซื้อ', 'Purchased', 'date', 9),
    col('purchase_cost', 'ราคาทุน', 'Cost', 'money', 10, true),
    col('warranty_end', 'หมดประกัน', 'Warranty end', 'date', 9),
    col('warranty_state', 'ประกัน', 'Warranty', 'code', 9),
  ],
  build(ctx) {
    const f = ctx.filters;
    const params = new SqlParams();
    const where = new Conditions(params);
    where.push('a.voided_at IS NULL');
    where.push(warehouseCondition(ctx.scope, 'a.warehouse_id', params));
    where.add(f.assetStatus, (p) => `a.status = ${p}::asset_status`);
    where.add(f.employeeId, (p) => `a.current_holder_id = ${p}`);
    where.add(f.departmentId, (p) => `a.current_department_id = ${p}`);
    productConditions(where, f);
    if (f.search?.trim()) {
      where.add(
        likePattern(f.search),
        (p) => `(a.asset_code ILIKE ${p} OR a.serial_number ILIKE ${p} OR p.sku ILIKE ${p} OR p.name ILIKE ${p} OR p.name_th ILIKE ${p}
                 OR h.full_name ILIKE ${p} OR h.employee_code ILIKE ${p})`,
      );
    }
    const alert = params.add(ctx.alertDays);
    const state = WARRANTY_STATE_SQL(alert);
    if (f.warrantyState) where.push(`${state} = ${params.add(f.warrantyState)}`);
    return {
      sql: `SELECT a.asset_code::text AS asset_code, a.serial_number, ${localName('p', ctx.locale)} AS product_name,
                   a.status::text AS status, a.condition::text AS condition, w.code::text AS warehouse_code,
                   loc.full_code::text AS location_code, ${localName('h', ctx.locale, 'full_name_th', 'full_name')} AS holder_name,
                   ${localName('d', ctx.locale)} AS department_name, a.purchase_date::text AS purchase_date,
                   ${money('a.purchase_cost')} AS purchase_cost, a.warranty_end::text AS warranty_end, ${state} AS warranty_state, a.id AS asset_id
              FROM assets a
              JOIN products p ON p.id = a.product_id
              JOIN warehouses w ON w.id = a.warehouse_id
              LEFT JOIN warehouse_locations loc ON loc.id = a.location_id
              LEFT JOIN users h ON h.id = a.current_holder_id
              LEFT JOIN departments d ON d.id = a.current_department_id
              ${where.sql}`,
      params: params.values,
      orderBy: 'r.asset_code, r.asset_id',
    };
  },
};

const employeeIssues: ReportDefinition = {
  key: 'employee-issues',
  th: 'รายงานการเบิกรายพนักงาน',
  en: 'Issues by employee',
  descriptionTh: 'สรุปจำนวนที่เบิก คืน และยังค้างอยู่กับพนักงานแต่ละคน แยกตามสินค้า',
  descriptionEn: 'Issued, returned and outstanding quantity per employee and product',
  filters: ['dateFrom', 'dateTo', 'warehouseId', 'employeeId', 'departmentId', 'categoryId', 'productId', 'outstandingOnly', 'search'],
  landscape: true,
  columns: () => [
    col('employee_code', 'รหัสพนักงาน', 'Employee no.', 'code', 10),
    col('employee_name', 'ชื่อพนักงาน', 'Employee', 'text', 18),
    col('department_name', 'แผนก', 'Department', 'text', 14),
    col('sku', 'รหัสสินค้า', 'SKU', 'code', 12),
    col('product_name', 'ชื่อสินค้า', 'Product', 'text', 22),
    col('unit', 'หน่วย', 'Unit', 'code', 6),
    col('documents', 'จำนวนเอกสาร', 'Documents', 'int', 8, true),
    col('issued', 'เบิก', 'Issued', 'qty', 8, true),
    col('returned', 'คืน', 'Returned', 'qty', 8, true),
    col('outstanding', 'คงค้าง', 'Outstanding', 'qty', 8, true),
    col('issued_value', 'มูลค่าเบิก', 'Issued value', 'money', 11, true),
    col('last_issued', 'เบิกล่าสุด', 'Last issue', 'date', 9),
  ],
  build(ctx) {
    const f = ctx.filters;
    const params = new SqlParams();
    const where = new Conditions(params);
    where.push(`t.transaction_type = 'STOCK_OUT'`);
    where.push(`t.status = 'POSTED'`);
    where.push('t.requester_id IS NOT NULL');
    where.push(warehouseCondition(ctx.scope, 't.warehouse_id', params));
    if (ctx.scope.selfOnly) where.add(ctx.scope.userId, (p) => `t.requester_id = ${p}`);
    dateRange(where, f, 't.transaction_date', 'date');
    where.add(f.employeeId, (p) => `t.requester_id = ${p}`);
    where.add(f.departmentId, (p) => `rq.department_id = ${p}`);
    productConditions(where, f);
    if (f.search?.trim()) {
      where.add(
        likePattern(f.search),
        (p) => `(rq.employee_code ILIKE ${p} OR rq.full_name ILIKE ${p} OR rq.full_name_th ILIKE ${p} OR p.sku ILIKE ${p}
                 OR p.name ILIKE ${p} OR p.name_th ILIKE ${p})`,
      );
    }
    return {
      sql: `SELECT rq.employee_code::text AS employee_code, ${localName('rq', ctx.locale, 'full_name_th', 'full_name')} AS employee_name,
                   ${localName('d', ctx.locale)} AS department_name, p.sku::text AS sku, ${localName('p', ctx.locale)} AS product_name,
                   u.code::text AS unit, count(DISTINCT t.id)::int AS documents, ${qtyText('sum(i.quantity)')} AS issued,
                   ${qtyText('sum(i.returned_quantity)')} AS returned, ${qtyText('sum(i.quantity - i.returned_quantity)')} AS outstanding,
                   ${money('sum(i.total_cost)')} AS issued_value, max(t.transaction_date)::text AS last_issued,
                   rq.id AS employee_id, p.id AS product_id
              FROM stock_transaction_items i
              JOIN stock_transactions t ON t.id = i.transaction_id
              JOIN users rq ON rq.id = t.requester_id
              LEFT JOIN departments d ON d.id = rq.department_id
              JOIN products p ON p.id = i.product_id
              JOIN units u ON u.id = p.unit_id
              ${where.sql}
             GROUP BY rq.id, d.id, p.id, u.id
             ${f.outstandingOnly ? 'HAVING sum(i.quantity - i.returned_quantity) > 0' : ''}`,
      params: params.values,
      orderBy: 'r.employee_code NULLS LAST, r.employee_name, r.employee_id, r.sku, r.product_id',
    };
  },
};

const warehouses: ReportDefinition = {
  key: 'warehouses',
  th: 'รายงานสรุปคลังสินค้า',
  en: 'Warehouse summary',
  descriptionTh: 'สรุปต่อคลัง: จำนวนช่องจัดเก็บที่ใช้/ว่าง สินค้า จำนวนคงเหลือ มูลค่า และทรัพย์สิน',
  descriptionEn: 'Per warehouse: used / empty slots, products, quantity, value and assets',
  filters: ['warehouseId', 'search'],
  landscape: true,
  columns: () => [
    col('warehouse_code', 'รหัสคลัง', 'Code', 'code', 11),
    col('warehouse_name', 'ชื่อคลัง', 'Warehouse', 'text', 20),
    col('branch_name', 'สาขา', 'Branch', 'text', 14),
    col('manager_name', 'ผู้ดูแล', 'Manager', 'text', 14),
    col('slots', 'ช่องทั้งหมด', 'Slots', 'int', 8, true),
    col('used_slots', 'ช่องที่ใช้', 'Used', 'int', 8, true),
    col('empty_slots', 'ช่องว่าง', 'Empty', 'int', 8, true),
    col('utilisation', '% ใช้งาน', 'Used %', 'percent', 8),
    col('products', 'จำนวนสินค้า', 'Products', 'int', 8),
    col('quantity', 'จำนวนคงเหลือ', 'Quantity', 'qty', 10, true),
    col('value', 'มูลค่า', 'Value', 'money', 13, true),
    col('assets_in_stock', 'ทรัพย์สินในคลัง', 'Assets in stock', 'int', 9, true),
    col('assets_assigned', 'ทรัพย์สินที่เบิก', 'Assets issued', 'int', 9, true),
  ],
  build(ctx) {
    const params = new SqlParams();
    const where = new Conditions(params);
    where.push(warehouseCondition(ctx.scope, 'w.id', params));
    if (ctx.filters.search?.trim()) {
      where.add(likePattern(ctx.filters.search), (p) => `(w.code ILIKE ${p} OR w.name ILIKE ${p} OR w.name_th ILIKE ${p} OR w.branch_name ILIKE ${p})`);
    }
    return {
      sql: `SELECT w.code::text AS warehouse_code, ${localName('w', ctx.locale)} AS warehouse_name, w.branch_name,
                   ${localName('m', ctx.locale, 'full_name_th', 'full_name')} AS manager_name,
                   sl.slots, sl.used_slots, sl.slots - sl.used_slots AS empty_slots,
                   CASE WHEN sl.slots > 0 THEN round(sl.used_slots * 100.0 / sl.slots, 1)::text END AS utilisation,
                   st.products, ${qtyText('st.qty')} AS quantity, ${money('st.value')} AS value,
                   ast.in_stock AS assets_in_stock, ast.assigned AS assets_assigned, w.id AS warehouse_id
              FROM warehouses w
              LEFT JOIN users m ON m.id = w.manager_id
              CROSS JOIN LATERAL (
                SELECT count(*)::int AS slots,
                       count(*) FILTER (WHERE EXISTS (SELECT 1 FROM stock_balances b WHERE b.location_id = l.id AND b.quantity > 0))::int AS used_slots
                  FROM warehouse_locations l WHERE l.warehouse_id = w.id AND l.level = 'SLOT' AND l.is_active) sl
              CROSS JOIN LATERAL (
                SELECT count(DISTINCT b.product_id)::int AS products, COALESCE(sum(b.quantity), 0) AS qty, COALESCE(sum(b.total_value), 0) AS value
                  FROM stock_balances b WHERE b.warehouse_id = w.id AND b.quantity > 0) st
              CROSS JOIN LATERAL (
                SELECT count(*) FILTER (WHERE a.status = 'IN_STOCK')::int AS in_stock, count(*) FILTER (WHERE a.status = 'ASSIGNED')::int AS assigned
                  FROM assets a WHERE a.warehouse_id = w.id AND a.voided_at IS NULL) ast
              ${where.sql}`,
      params: params.values,
      orderBy: 'r.warehouse_code',
    };
  },
};

const slots: ReportDefinition = {
  key: 'slots',
  th: 'รายงานตำแหน่งจัดเก็บและพื้นที่ว่าง',
  en: 'Storage slots & free space',
  descriptionTh: 'ทุกช่องจัดเก็บ (SLOT) พร้อมความจุ ปริมาณที่ใช้ % การใช้งาน และสถานะว่าง/ใช้งาน/เต็ม',
  descriptionEn: 'Every storage slot with capacity, used quantity, utilisation and empty / in use / full state',
  filters: ['warehouseId', 'slotState', 'search'],
  landscape: false,
  columns: () => [
    col('warehouse_code', 'คลัง', 'Warehouse', 'code', 11),
    col('location_code', 'ตำแหน่ง', 'Slot', 'code', 14),
    col('location_name', 'ชื่อ', 'Name', 'text', 14),
    col('capacity', 'ความจุ', 'Capacity', 'qty', 8),
    col('capacity_unit', 'หน่วย', 'Unit', 'code', 6),
    col('used', 'ใช้ไป', 'Used', 'qty', 8),
    col('utilisation', '% ใช้งาน', 'Used %', 'percent', 8),
    col('products', 'สินค้า', 'Products', 'int', 7),
    col('state', 'สถานะ', 'State', 'code', 8),
  ],
  build(ctx) {
    const params = new SqlParams();
    const where = new Conditions(params);
    where.push(`l.level = 'SLOT'`);
    where.push('l.is_active');
    where.push(warehouseCondition(ctx.scope, 'l.warehouse_id', params));
    if (ctx.filters.search?.trim()) {
      where.add(likePattern(ctx.filters.search), (p) => `(l.full_code ILIKE ${p} OR l.name ILIKE ${p})`);
    }
    const state = ctx.filters.slotState ? `WHERE s.state = ${params.add(ctx.filters.slotState)}` : '';
    return {
      sql: `SELECT * FROM (
              SELECT w.code::text AS warehouse_code, l.full_code::text AS location_code, l.name AS location_name,
                     ${qtyText('l.capacity')} AS capacity, cu.code::text AS capacity_unit, ${qtyText('COALESCE(x.used, 0)')} AS used,
                     CASE WHEN l.capacity > 0 THEN round(COALESCE(x.used, 0) * 100 / l.capacity, 1)::text END AS utilisation,
                     COALESCE(x.products, 0)::int AS products,
                     CASE WHEN COALESCE(x.products, 0) = 0 THEN 'EMPTY'
                          WHEN l.capacity IS NOT NULL AND COALESCE(x.used, 0) >= l.capacity THEN 'FULL'
                          ELSE 'IN_USE' END AS state,
                     l.id AS location_id
                FROM warehouse_locations l
                JOIN warehouses w ON w.id = l.warehouse_id
                LEFT JOIN units cu ON cu.id = l.capacity_unit_id
                LEFT JOIN LATERAL (
                  SELECT sum(b.quantity) FILTER (WHERE l.capacity_unit_id IS NULL OR p.unit_id = l.capacity_unit_id) AS used,
                         count(DISTINCT b.product_id) AS products
                    FROM stock_balances b JOIN products p ON p.id = b.product_id
                   WHERE b.location_id = l.id AND b.quantity > 0) x ON true
                ${where.sql}) s
            ${state}`,
      params: params.values,
      orderBy: 'r.warehouse_code, r.location_code',
    };
  },
};

const lowStock: ReportDefinition = {
  key: 'low-stock',
  th: 'รายงานสินค้าใกล้หมด / หมดสต็อก',
  en: 'Low & out of stock',
  descriptionTh: 'สินค้าที่คงเหลือไม่เกินจุดต่ำสุด (min stock) หรือหมดสต็อก พร้อมจำนวนแนะนำให้สั่งซื้อ',
  descriptionEn: 'Products at or below their minimum stock, or out of stock, with a suggested order quantity',
  filters: ['warehouseId', 'stockStatus', 'categoryId', 'itemType', 'search'],
  landscape: false,
  columns: () => [
    col('sku', 'รหัสสินค้า', 'SKU', 'code', 13),
    col('product_name', 'ชื่อสินค้า', 'Product', 'text', 26),
    col('category_code', 'หมวดหมู่', 'Category', 'code', 10),
    col('unit', 'หน่วย', 'Unit', 'code', 6),
    col('on_hand', 'คงเหลือ', 'On hand', 'qty', 8),
    col('min_stock', 'ขั้นต่ำ', 'Min', 'qty', 8),
    col('reorder_point', 'จุดสั่งซื้อ', 'Reorder pt', 'qty', 8),
    col('max_stock', 'สูงสุด', 'Max', 'qty', 8),
    col('suggested_qty', 'แนะนำสั่ง', 'Suggested', 'qty', 8),
    col('stock_status', 'สถานะ', 'Status', 'code', 11),
  ],
  build(ctx) {
    const params = new SqlParams();
    const { sql, orderBy } = lowStockSql(ctx, params);
    return { sql, params: params.values, orderBy };
  },
};

const VALUATION_COLUMNS: Record<NonNullable<ReportFilters['groupBy']>, ReportColumn[]> = {
  PRODUCT: [
    col('group_code', 'รหัสสินค้า', 'SKU', 'code', 14),
    col('group_name', 'ชื่อสินค้า', 'Product', 'text', 30),
    col('category_code', 'หมวดหมู่', 'Category', 'code', 11),
    col('unit', 'หน่วย', 'Unit', 'code', 7),
    col('quantity', 'คงเหลือ', 'Quantity', 'qty', 10, true),
    col('avg_cost', 'ต้นทุนเฉลี่ย', 'Avg cost', 'cost', 11),
    col('value', 'มูลค่า', 'Value', 'money', 14, true),
    col('share', '% ของมูลค่า', 'Share %', 'percent', 9, true),
  ],
  WAREHOUSE: [
    col('group_code', 'รหัสคลัง', 'Code', 'code', 12),
    col('group_name', 'ชื่อคลัง', 'Warehouse', 'text', 28),
    col('branch_name', 'สาขา', 'Branch', 'text', 16),
    col('products', 'จำนวนสินค้า', 'Products', 'int', 10),
    col('value', 'มูลค่า', 'Value', 'money', 14, true),
    col('share', '% ของมูลค่า', 'Share %', 'percent', 9, true),
  ],
  CATEGORY: [
    col('group_code', 'รหัสหมวด', 'Code', 'code', 12),
    col('group_name', 'ชื่อหมวดหมู่', 'Category', 'text', 28),
    col('item_type', 'ประเภท', 'Item type', 'code', 14),
    col('products', 'จำนวนสินค้า', 'Products', 'int', 10),
    col('value', 'มูลค่า', 'Value', 'money', 14, true),
    col('share', '% ของมูลค่า', 'Share %', 'percent', 9, true),
  ],
};

const stockValuation: ReportDefinition = {
  key: 'stock-valuation',
  th: 'รายงานมูลค่าสินค้าคงคลัง',
  en: 'Inventory valuation',
  descriptionTh: 'มูลค่าสินค้าคงคลัง (ต้นทุนถัวเฉลี่ยถ่วงน้ำหนัก) ณ วันที่เลือก จัดกลุ่มตามสินค้า คลัง หรือหมวดหมู่',
  descriptionEn: 'Inventory value (weighted average cost) as of a date, grouped by product, warehouse or category',
  filters: ['asOfDate', 'groupBy', 'warehouseId', 'categoryId', 'itemType'],
  landscape: false,
  columns: (f) => VALUATION_COLUMNS[f.groupBy ?? 'PRODUCT'],
  build(ctx) {
    const f = ctx.filters;
    const params = new SqlParams();
    const source = balanceSource(ctx.scope, f.asOfDate, params);
    const where = new Conditions(params);
    productConditions(where, f);
    const share = `round(sum(b.value) * 100 / NULLIF(sum(sum(b.value)) OVER (), 0), 2)::text AS share`;
    const groupBy = f.groupBy ?? 'PRODUCT';
    let select: string;
    if (groupBy === 'PRODUCT') {
      select = `SELECT p.sku::text AS group_code, ${localName('p', ctx.locale)} AS group_name, c.code::text AS category_code,
                       u.code::text AS unit, ${qtyText('sum(b.qty)')} AS quantity, ${cost('sum(b.value) / sum(b.qty)')} AS avg_cost,
                       ${money('sum(b.value)')} AS value, ${share}, p.id AS group_id
                  FROM b JOIN products p ON p.id = b.product_id JOIN categories c ON c.id = p.category_id JOIN units u ON u.id = p.unit_id
                  ${where.sql}
                 GROUP BY p.id, c.id, u.id`;
    } else if (groupBy === 'WAREHOUSE') {
      select = `SELECT w.code::text AS group_code, ${localName('w', ctx.locale)} AS group_name, w.branch_name,
                       count(DISTINCT b.product_id)::int AS products, ${money('sum(b.value)')} AS value, ${share}, w.id AS group_id
                  FROM b JOIN products p ON p.id = b.product_id JOIN warehouses w ON w.id = b.warehouse_id
                  ${where.sql}
                 GROUP BY w.id`;
    } else {
      select = `SELECT c.code::text AS group_code, ${localName('c', ctx.locale)} AS group_name, c.item_type::text AS item_type,
                       count(DISTINCT b.product_id)::int AS products, ${money('sum(b.value)')} AS value, ${share}, c.id AS group_id
                  FROM b JOIN products p ON p.id = b.product_id JOIN categories c ON c.id = p.category_id
                  ${where.sql}
                 GROUP BY c.id`;
    }
    return { sql: `WITH b AS (${source}) ${select}`, params: params.values, orderBy: 'r.value::numeric DESC, r.group_code, r.group_id' };
  },
};

export const REPORTS: Readonly<Record<ReportKey, ReportDefinition>> = {
  'stock-balance': stockBalance,
  'stock-movement': stockMovement,
  'stock-in': stockIn,
  'stock-out': stockOut,
  assets,
  'employee-issues': employeeIssues,
  warehouses,
  slots,
  'low-stock': lowStock,
  'stock-valuation': stockValuation,
};

export function isReportKey(value: string): value is ReportKey {
  return (REPORT_KEYS as readonly string[]).includes(value);
}

/** Low-stock rows for the dashboard widget (same rule as the low-stock report). */
export function lowStockQuery(ctx: ReportContext): ReportSql {
  return lowStock.build(ctx);
}

