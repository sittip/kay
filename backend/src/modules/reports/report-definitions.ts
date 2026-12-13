// File: backend/src/modules/reports/report-definitions.ts
// Inventory reports and the registry of every report (inventory, asset-reports.ts, repair-reports.ts).
// Quantities only: the system holds no prices or values.
//
// Date semantics (docs/04 §2.11):
//   * document reports (stock-in, stock-out, stock-returns, stock-transfers, stock-adjustments, employee-issues)
//     filter on the document date (transaction_date);
//   * ledger reports (stock-movement, stock-balance / stock-summary as of a date) use the posting time
//     (posted_at, Bangkok day) and the ledger order (entry_no), so balances agree with the ledger.
// Only POSTED documents are reported; a reversed document is excluded together with its reversal.
import { likePattern } from '../../common/pagination/sort';
import { ASSET_REPORTS } from './asset-reports';
import { REPAIR_REPORTS } from './repair-reports';
import { SYSTEM_REPORTS } from './system-reports';
import {
  balanceSource,
  col,
  Conditions,
  dateRange,
  ITEM_LOT_JOIN,
  productConditions,
  qtyText,
  REPORT_KEYS,
  type ReportColumn,
  type ReportContext,
  type ReportDefinition,
  type ReportFilters,
  type ReportKey,
  type ReportSql,
} from './report-kit';
import { localName, SqlParams, TODAY_BKK_SQL, warehouseCondition } from './report-scope';

export * from './report-kit';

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
  group: 'INVENTORY',
  th: 'รายงานสินค้าคงเหลือ',
  en: 'Stock balance',
  descriptionTh: 'ยอดคงเหลือรายสินค้า × ตำแหน่ง ณ ปัจจุบันหรือ ณ วันที่เลือก (คำนวณจาก ledger)',
  descriptionEn: 'On-hand quantity per product and location, now or as of a date (from the ledger)',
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
                   ${qtyText('b.qty')} AS quantity,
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
  group: 'INVENTORY',
  th: 'รายงานความเคลื่อนไหวสินค้า',
  en: 'Stock movement',
  descriptionTh: 'ทุกรายการใน ledger (รับ/จ่าย/โอน/คืน/ปรับปรุง/กลับรายการ) พร้อมยอดคงเหลือหลังรายการของตำแหน่งนั้น',
  descriptionEn: 'Every ledger movement with the balance of its location after the movement',
  filters: ['dateFrom', 'dateTo', 'warehouseId', 'transactionType', 'categoryId', 'itemType', 'productId', 'lotId', 'search'],
  landscape: true,
  columns: () => [
    col('posted_at', 'วันเวลาบันทึก', 'Posted at', 'datetime', 14),
    col('transaction_no', 'เลขที่เอกสาร', 'Document', 'code', 15),
    col('transaction_type', 'ประเภท', 'Type', 'code', 11),
    col('warehouse_code', 'คลัง', 'Warehouse', 'code', 10),
    col('location_code', 'ตำแหน่ง', 'Location', 'code', 12),
    col('sku', 'รหัสสินค้า', 'SKU', 'code', 12),
    col('product_name', 'ชื่อสินค้า', 'Product', 'text', 20),
    col('lot_no', 'Lot', 'Lot', 'code', 12),
    col('qty_in', 'รับเข้า', 'In', 'qty', 8, true),
    col('qty_out', 'จ่ายออก', 'Out', 'qty', 8, true),
    col('balance_after', 'คงเหลือ ณ ตำแหน่ง', 'Location balance', 'qty', 10),
  ],
  build(ctx) {
    const f = ctx.filters;
    const params = new SqlParams();
    const where = new Conditions(params);
    where.push(warehouseCondition(ctx.scope, 'l.warehouse_id', params));
    dateRange(where, f, 'l.posted_at', 'timestamp');
    where.add(f.transactionType, (p) => `l.transaction_type = ${p}::transaction_type`);
    where.add(f.lotId, (p) => `l.lot_id = ${p}`);
    productConditions(where, f);
    if (f.search?.trim()) {
      where.add(
        likePattern(f.search),
        (p) => `(t.transaction_no ILIKE ${p} OR p.sku ILIKE ${p} OR p.name ILIKE ${p} OR p.name_th ILIKE ${p} OR lt.lot_no ILIKE ${p})`,
      );
    }
    return {
      sql: `SELECT l.entry_no, l.posted_at, t.transaction_no::text AS transaction_no, l.transaction_type::text AS transaction_type,
                   w.code::text AS warehouse_code, loc.full_code::text AS location_code, p.sku::text AS sku,
                   ${localName('p', ctx.locale)} AS product_name, lt.lot_no::text AS lot_no,
                   CASE WHEN l.direction = 'IN' THEN ${qtyText('l.quantity')} END AS qty_in,
                   CASE WHEN l.direction = 'OUT' THEN ${qtyText('l.quantity')} END AS qty_out,
                   ${qtyText('l.balance_qty_after')} AS balance_after, l.transaction_id
              FROM stock_ledger l
              JOIN stock_transactions t ON t.id = l.transaction_id
              JOIN products p ON p.id = l.product_id
              JOIN warehouses w ON w.id = l.warehouse_id
              JOIN warehouse_locations loc ON loc.id = l.location_id
              LEFT JOIN lots lt ON lt.id = l.lot_id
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
  where.add(f.lotId, (p) => `il.lot_id = ${p}`);
  if (type === 'STOCK_IN') where.add(f.supplierId, (p) => `t.supplier_id = ${p}`);
  if (type === 'STOCK_OUT') {
    where.add(f.employeeId, (p) => `t.requester_id = ${p}`);
    where.add(f.departmentId, (p) => `t.requester_department_id = ${p}`);
  }
  if (f.search?.trim()) {
    where.add(
      likePattern(f.search),
      (p) => `(t.transaction_no ILIKE ${p} OR t.reference_doc_no ILIKE ${p} OR p.sku ILIKE ${p} OR p.name ILIKE ${p}
               OR p.name_th ILIKE ${p} OR i.serial_number ILIKE ${p} OR lt.lot_no ILIKE ${p})`,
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
                 p.sku::text AS sku, ${localName('p', ctx.locale)} AS product_name, i.serial_number, lt.lot_no::text AS lot_no, u.code::text AS unit,
                 ${qtyText('i.quantity')} AS quantity,
                 t.id AS transaction_id
            FROM stock_transaction_items i
            JOIN stock_transactions t ON t.id = i.transaction_id
            JOIN warehouses w ON w.id = t.warehouse_id
            JOIN products p ON p.id = i.product_id
            JOIN units u ON u.id = p.unit_id
            ${ITEM_LOT_JOIN}
            ${joins}
            ${where.sql}`,
    params: params.values,
    orderBy: 'r.doc_date, r.transaction_no, r.line_no',
  };
}

const stockIn: ReportDefinition = {
  key: 'stock-in',
  group: 'INVENTORY',
  th: 'รายงานการรับสินค้า',
  en: 'Goods received',
  descriptionTh: 'รายการรับสินค้าเข้าคลังตามวันที่เอกสาร (เฉพาะเอกสารที่บันทึกแล้วและไม่ถูกกลับรายการ)',
  descriptionEn: 'Received lines by document date (posted documents that were not reversed)',
  filters: ['dateFrom', 'dateTo', 'warehouseId', 'supplierId', 'categoryId', 'itemType', 'productId', 'lotId', 'search'],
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
    col('lot_no', 'Lot', 'Lot', 'code', 12),
    col('location_code', 'เข้าตำแหน่ง', 'To location', 'code', 11),
    col('quantity', 'จำนวน', 'Quantity', 'qty', 8, true),
    col('unit', 'หน่วย', 'Unit', 'code', 6),
  ],
  build: (ctx) => documentLines('STOCK_IN', ctx),
};

const stockOut: ReportDefinition = {
  key: 'stock-out',
  group: 'INVENTORY',
  th: 'รายงานการเบิกสินค้า',
  en: 'Goods issued',
  descriptionTh: 'รายการเบิกสินค้าตามวันที่เอกสาร พร้อมจำนวนที่คืนแล้ว (เฉพาะเอกสารที่บันทึกแล้วและไม่ถูกกลับรายการ)',
  descriptionEn: 'Issued lines by document date with the quantity already returned (posted, not reversed)',
  filters: ['dateFrom', 'dateTo', 'warehouseId', 'employeeId', 'departmentId', 'categoryId', 'itemType', 'productId', 'lotId', 'search'],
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
    col('lot_no', 'Lot', 'Lot', 'code', 11),
    col('quantity', 'จำนวน', 'Quantity', 'qty', 7, true),
    col('returned_quantity', 'คืนแล้ว', 'Returned', 'qty', 7, true),
    col('unit', 'หน่วย', 'Unit', 'code', 6),
  ],
  build: (ctx) => documentLines('STOCK_OUT', ctx),
};

const warehouses: ReportDefinition = {
  key: 'warehouses',
  group: 'INVENTORY',
  th: 'รายงานสรุปคลังสินค้า',
  en: 'Warehouse summary',
  descriptionTh: 'สรุปต่อคลัง: จำนวนช่องจัดเก็บที่ใช้/ว่าง สินค้า จำนวนคงเหลือ และทรัพย์สิน',
  descriptionEn: 'Per warehouse: used / empty slots, products, quantity and assets',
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
    col('assets_in_stock', 'ทรัพย์สินพร้อมใช้งาน', 'Assets available', 'int', 9, true),
    col('assets_assigned', 'ทรัพย์สินที่เบิก', 'Assets issued', 'int', 9, true),
    col('assets_damaged', 'ทรัพย์สินชำรุด', 'Assets damaged', 'int', 9, true),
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
                   st.products, ${qtyText('st.qty')} AS quantity,
                   ast.in_stock AS assets_in_stock, ast.assigned AS assets_assigned, ast.damaged AS assets_damaged, w.id AS warehouse_id
              FROM warehouses w
              LEFT JOIN users m ON m.id = w.manager_id
              CROSS JOIN LATERAL (
                SELECT count(*)::int AS slots,
                       count(*) FILTER (WHERE EXISTS (SELECT 1 FROM stock_balances b WHERE b.location_id = l.id AND b.quantity > 0))::int AS used_slots
                  FROM warehouse_locations l WHERE l.warehouse_id = w.id AND l.level = 'SLOT' AND l.is_active) sl
              CROSS JOIN LATERAL (
                SELECT count(DISTINCT b.product_id)::int AS products, COALESCE(sum(b.quantity), 0) AS qty
                  FROM stock_balances b WHERE b.warehouse_id = w.id AND b.quantity > 0) st
              CROSS JOIN LATERAL (
                SELECT count(*) FILTER (WHERE a.status = 'IN_STOCK')::int AS in_stock, count(*) FILTER (WHERE a.status = 'ASSIGNED')::int AS assigned,
                       count(*) FILTER (WHERE a.status = 'DAMAGED')::int AS damaged
                  FROM assets a WHERE a.warehouse_id = w.id AND a.voided_at IS NULL) ast
              ${where.sql}`,
      params: params.values,
      orderBy: 'r.warehouse_code',
    };
  },
};

const slots: ReportDefinition = {
  key: 'slots',
  group: 'INVENTORY',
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
  group: 'INVENTORY',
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

const SUMMARY_COLUMNS: Record<NonNullable<ReportFilters['groupBy']>, ReportColumn[]> = {
  PRODUCT: [
    col('group_code', 'รหัสสินค้า', 'SKU', 'code', 14),
    col('group_name', 'ชื่อสินค้า', 'Product', 'text', 30),
    col('category_code', 'หมวดหมู่', 'Category', 'code', 11),
    col('unit', 'หน่วย', 'Unit', 'code', 7),
    col('warehouses', 'จำนวนคลัง', 'Warehouses', 'int', 9),
    col('locations', 'จำนวนตำแหน่ง', 'Locations', 'int', 9),
    col('quantity', 'คงเหลือ', 'Quantity', 'qty', 10, true),
  ],
  WAREHOUSE: [
    col('group_code', 'รหัสคลัง', 'Code', 'code', 12),
    col('group_name', 'ชื่อคลัง', 'Warehouse', 'text', 28),
    col('branch_name', 'สาขา', 'Branch', 'text', 16),
    col('products', 'จำนวนสินค้า', 'Products', 'int', 10, true),
    col('locations', 'จำนวนตำแหน่ง', 'Locations', 'int', 10, true),
    col('quantity', 'คงเหลือ', 'Quantity', 'qty', 12, true),
  ],
  CATEGORY: [
    col('group_code', 'รหัสหมวด', 'Code', 'code', 12),
    col('group_name', 'ชื่อหมวดหมู่', 'Category', 'text', 28),
    col('item_type', 'ประเภท', 'Item type', 'code', 14),
    col('products', 'จำนวนสินค้า', 'Products', 'int', 10, true),
    col('quantity', 'คงเหลือ', 'Quantity', 'qty', 12, true),
  ],
};

const stockSummary: ReportDefinition = {
  key: 'stock-summary',
  group: 'INVENTORY',
  th: 'รายงานสรุปสินค้าคงคลัง',
  en: 'Stock summary',
  descriptionTh: 'สรุปจำนวนคงเหลือ ณ ปัจจุบันหรือ ณ วันที่เลือก จัดกลุ่มตามสินค้า คลัง หรือหมวดหมู่',
  descriptionEn: 'On-hand quantity now or as of a date, grouped by product, warehouse or category',
  filters: ['asOfDate', 'groupBy', 'warehouseId', 'categoryId', 'itemType'],
  landscape: false,
  columns: (f) => SUMMARY_COLUMNS[f.groupBy ?? 'PRODUCT'],
  build(ctx) {
    const f = ctx.filters;
    const params = new SqlParams();
    const source = balanceSource(ctx.scope, f.asOfDate, params);
    const where = new Conditions(params);
    productConditions(where, f);
    const groupBy = f.groupBy ?? 'PRODUCT';
    let select: string;
    if (groupBy === 'PRODUCT') {
      select = `SELECT p.sku::text AS group_code, ${localName('p', ctx.locale)} AS group_name, c.code::text AS category_code,
                       u.code::text AS unit, count(DISTINCT b.warehouse_id)::int AS warehouses, count(DISTINCT b.location_id)::int AS locations,
                       ${qtyText('sum(b.qty)')} AS quantity, p.id AS group_id
                  FROM b JOIN products p ON p.id = b.product_id JOIN categories c ON c.id = p.category_id JOIN units u ON u.id = p.unit_id
                  ${where.sql}
                 GROUP BY p.id, c.id, u.id`;
    } else if (groupBy === 'WAREHOUSE') {
      select = `SELECT w.code::text AS group_code, ${localName('w', ctx.locale)} AS group_name, w.branch_name,
                       count(DISTINCT b.product_id)::int AS products, count(DISTINCT b.location_id)::int AS locations,
                       ${qtyText('sum(b.qty)')} AS quantity, w.id AS group_id
                  FROM b JOIN products p ON p.id = b.product_id JOIN warehouses w ON w.id = b.warehouse_id
                  ${where.sql}
                 GROUP BY w.id`;
    } else {
      select = `SELECT c.code::text AS group_code, ${localName('c', ctx.locale)} AS group_name, c.item_type::text AS item_type,
                       count(DISTINCT b.product_id)::int AS products, ${qtyText('sum(b.qty)')} AS quantity, c.id AS group_id
                  FROM b JOIN products p ON p.id = b.product_id JOIN categories c ON c.id = p.category_id
                  ${where.sql}
                 GROUP BY c.id`;
    }
    return { sql: `WITH b AS (${source}) ${select}`, params: params.values, orderBy: 'r.group_code, r.group_id' };
  },
};

/** Warehouse scope of a document seen from either side (transfers: source or destination). */
function eitherWarehouse(ctx: ReportContext, a: string, b: string, params: SqlParams): string | null {
  if (ctx.scope.warehouses === 'ALL') return null;
  const ids = params.add(ctx.scope.warehouses);
  return `(${a} = ANY(${ids}::uuid[]) OR ${b} = ANY(${ids}::uuid[]))`;
}

const docSearch = (p: string) =>
  `(t.transaction_no ILIKE ${p} OR t.reference_doc_no ILIKE ${p} OR p.sku ILIKE ${p} OR p.name ILIKE ${p} OR p.name_th ILIKE ${p} OR i.serial_number ILIKE ${p})`;

const stockReturns: ReportDefinition = {
  key: 'stock-returns',
  group: 'INVENTORY',
  th: 'รายงานการรับคืนสินค้า',
  en: 'Stock returns',
  descriptionTh: 'รายการรับคืนตามวันที่เอกสาร พร้อมเอกสารเบิกต้นทาง ผู้คืน สภาพที่คืน และตำแหน่งที่เก็บ',
  descriptionEn: 'Returned lines by document date with the original issue, the returner, condition and location',
  filters: ['dateFrom', 'dateTo', 'warehouseId', 'employeeId', 'departmentId', 'categoryId', 'itemType', 'productId', 'search'],
  landscape: true,
  columns: () => [
    col('doc_date', 'วันที่', 'Date', 'date', 9),
    col('transaction_no', 'เลขที่เอกสาร', 'Document', 'code', 14),
    col('warehouse_code', 'คลัง', 'Warehouse', 'code', 9),
    col('employee_name', 'ผู้คืน', 'Returned by', 'text', 15),
    col('department_name', 'แผนก', 'Department', 'text', 12),
    col('issue_no', 'เอกสารเบิก', 'Issue document', 'code', 14),
    col('sku', 'รหัสสินค้า', 'SKU', 'code', 12),
    col('product_name', 'ชื่อสินค้า', 'Product', 'text', 20),
    col('serial_number', 'Serial', 'Serial', 'code', 10),
    col('location_code', 'เข้าตำแหน่ง', 'To location', 'code', 11),
    col('condition', 'สภาพ', 'Condition', 'code', 8),
    col('quantity', 'จำนวน', 'Quantity', 'qty', 7, true),
    col('unit', 'หน่วย', 'Unit', 'code', 6),
  ],
  build(ctx) {
    const f = ctx.filters;
    const params = new SqlParams();
    const where = new Conditions(params);
    where.push(`t.transaction_type = 'RETURN'`);
    where.push(`t.status = 'POSTED'`);
    where.push(warehouseCondition(ctx.scope, 't.warehouse_id', params));
    dateRange(where, f, 't.transaction_date', 'date');
    productConditions(where, f);
    where.add(f.employeeId, (p) => `t.requester_id = ${p}`);
    where.add(f.departmentId, (p) => `t.requester_department_id = ${p}`);
    if (f.search?.trim()) where.add(likePattern(f.search), (p) => `(${docSearch(p)} OR it.transaction_no ILIKE ${p})`);
    return {
      sql: `SELECT t.transaction_date::text AS doc_date, t.transaction_no::text AS transaction_no, i.line_no, w.code::text AS warehouse_code,
                   ${localName('rq', ctx.locale, 'full_name_th', 'full_name')} AS employee_name, ${localName('d', ctx.locale)} AS department_name,
                   it.transaction_no::text AS issue_no, p.sku::text AS sku, ${localName('p', ctx.locale)} AS product_name, i.serial_number,
                   tl.full_code::text AS location_code, i.condition::text AS condition, ${qtyText('i.quantity')} AS quantity, u.code::text AS unit,
                   t.id AS transaction_id
              FROM stock_transaction_items i
              JOIN stock_transactions t ON t.id = i.transaction_id
              JOIN warehouses w ON w.id = t.warehouse_id
              JOIN products p ON p.id = i.product_id
              JOIN units u ON u.id = p.unit_id
              LEFT JOIN stock_transaction_items ii ON ii.id = i.reference_item_id
              LEFT JOIN stock_transactions it ON it.id = ii.transaction_id
              LEFT JOIN users rq ON rq.id = t.requester_id
              LEFT JOIN departments d ON d.id = t.requester_department_id
              LEFT JOIN warehouse_locations tl ON tl.id = i.to_location_id
              ${where.sql}`,
      params: params.values,
      orderBy: 'r.doc_date, r.transaction_no, r.line_no',
    };
  },
};

const stockTransfers: ReportDefinition = {
  key: 'stock-transfers',
  group: 'INVENTORY',
  th: 'รายงานการโอนย้ายสินค้า',
  en: 'Stock transfers',
  descriptionTh: 'รายการโอนย้ายระหว่างคลังและระหว่างตำแหน่ง ตามวันที่เอกสาร (เห็นได้ทั้งคลังต้นทางและปลายทาง)',
  descriptionEn: 'Transfers between warehouses and locations by document date (visible to the source and the destination)',
  filters: ['dateFrom', 'dateTo', 'warehouseId', 'categoryId', 'itemType', 'productId', 'search'],
  landscape: true,
  columns: () => [
    col('doc_date', 'วันที่', 'Date', 'date', 9),
    col('transaction_no', 'เลขที่เอกสาร', 'Document', 'code', 14),
    col('from_warehouse', 'จากคลัง', 'From warehouse', 'code', 9),
    col('from_location', 'จากตำแหน่ง', 'From location', 'code', 11),
    col('to_warehouse', 'ไปคลัง', 'To warehouse', 'code', 9),
    col('to_location', 'ไปตำแหน่ง', 'To location', 'code', 11),
    col('sku', 'รหัสสินค้า', 'SKU', 'code', 12),
    col('product_name', 'ชื่อสินค้า', 'Product', 'text', 22),
    col('serial_number', 'Serial', 'Serial', 'code', 10),
    col('quantity', 'จำนวน', 'Quantity', 'qty', 8, true),
    col('unit', 'หน่วย', 'Unit', 'code', 6),
    col('posted_by', 'ผู้บันทึก', 'Posted by', 'text', 13),
  ],
  build(ctx) {
    const f = ctx.filters;
    const params = new SqlParams();
    const where = new Conditions(params);
    where.push(`t.transaction_type = 'TRANSFER'`);
    where.push(`t.status = 'POSTED'`);
    where.push(eitherWarehouse(ctx, 't.warehouse_id', 'COALESCE(t.to_warehouse_id, t.warehouse_id)', params));
    dateRange(where, f, 't.transaction_date', 'date');
    productConditions(where, f);
    if (f.search?.trim()) where.add(likePattern(f.search), docSearch);
    return {
      sql: `SELECT t.transaction_date::text AS doc_date, t.transaction_no::text AS transaction_no, i.line_no,
                   w.code::text AS from_warehouse, fl.full_code::text AS from_location, COALESCE(tw.code, w.code)::text AS to_warehouse,
                   tl.full_code::text AS to_location, p.sku::text AS sku, ${localName('p', ctx.locale)} AS product_name, i.serial_number,
                   ${qtyText('i.quantity')} AS quantity, u.code::text AS unit,
                   ${localName('pb', ctx.locale, 'full_name_th', 'full_name')} AS posted_by, t.id AS transaction_id
              FROM stock_transaction_items i
              JOIN stock_transactions t ON t.id = i.transaction_id
              JOIN warehouses w ON w.id = t.warehouse_id
              LEFT JOIN warehouses tw ON tw.id = t.to_warehouse_id
              JOIN products p ON p.id = i.product_id
              JOIN units u ON u.id = p.unit_id
              LEFT JOIN warehouse_locations fl ON fl.id = i.from_location_id
              LEFT JOIN warehouse_locations tl ON tl.id = i.to_location_id
              LEFT JOIN users pb ON pb.id = t.posted_by
              ${where.sql}`,
      params: params.values,
      orderBy: 'r.doc_date, r.transaction_no, r.line_no',
    };
  },
};

const stockAdjustments: ReportDefinition = {
  key: 'stock-adjustments',
  group: 'INVENTORY',
  th: 'รายงานการปรับปรุงยอด',
  en: 'Stock adjustments',
  descriptionTh: 'การปรับยอดและการปรับจากผลตรวจนับ: ยอดก่อน ยอดหลัง ผลต่าง และเหตุผล ตามวันที่เอกสาร',
  descriptionEn: 'Adjustments and count adjustments: quantity before, after, difference and reason, by document date',
  filters: ['dateFrom', 'dateTo', 'warehouseId', 'categoryId', 'itemType', 'productId', 'search'],
  landscape: true,
  columns: () => [
    col('doc_date', 'วันที่', 'Date', 'date', 9),
    col('transaction_no', 'เลขที่เอกสาร', 'Document', 'code', 14),
    col('transaction_type', 'ประเภท', 'Type', 'code', 12),
    col('warehouse_code', 'คลัง', 'Warehouse', 'code', 9),
    col('location_code', 'ตำแหน่ง', 'Location', 'code', 11),
    col('sku', 'รหัสสินค้า', 'SKU', 'code', 12),
    col('product_name', 'ชื่อสินค้า', 'Product', 'text', 20),
    col('asset_code', 'รหัสครุภัณฑ์', 'Asset', 'code', 11),
    col('qty_before', 'ก่อนปรับ', 'Before', 'qty', 8),
    col('qty_after', 'หลังปรับ', 'After', 'qty', 8),
    col('qty_difference', 'ผลต่าง', 'Difference', 'qty', 8, true),
    col('reason_code', 'เหตุผล', 'Reason', 'code', 9),
    col('reason', 'รายละเอียด', 'Detail', 'text', 16),
  ],
  build(ctx) {
    const f = ctx.filters;
    const params = new SqlParams();
    const where = new Conditions(params);
    where.push(`t.transaction_type IN ('ADJUSTMENT', 'COUNT_ADJUSTMENT')`);
    where.push(`t.status = 'POSTED'`);
    where.push(warehouseCondition(ctx.scope, 't.warehouse_id', params));
    dateRange(where, f, 't.transaction_date', 'date');
    productConditions(where, f);
    if (f.search?.trim()) {
      where.add(likePattern(f.search), (p) => `(t.transaction_no ILIKE ${p} OR p.sku ILIKE ${p} OR p.name ILIKE ${p} OR p.name_th ILIKE ${p}
                                                 OR a.asset_code ILIKE ${p} OR sa.reason ILIKE ${p})`);
    }
    return {
      sql: `SELECT t.transaction_date::text AS doc_date, t.transaction_no::text AS transaction_no, t.transaction_type::text AS transaction_type,
                   w.code::text AS warehouse_code, loc.full_code::text AS location_code, p.sku::text AS sku,
                   ${localName('p', ctx.locale)} AS product_name, a.asset_code::text AS asset_code, ${qtyText('sa.qty_before')} AS qty_before,
                   ${qtyText('sa.qty_after')} AS qty_after, ${qtyText('sa.qty_after - sa.qty_before')} AS qty_difference,
                   sa.reason_code, sa.reason, sa.id AS adjustment_id
              FROM stock_adjustments sa
              JOIN stock_transactions t ON t.id = sa.transaction_id
              JOIN warehouses w ON w.id = t.warehouse_id
              JOIN products p ON p.id = sa.product_id
              JOIN warehouse_locations loc ON loc.id = sa.location_id
              LEFT JOIN assets a ON a.id = sa.asset_id
              ${where.sql}`,
      params: params.values,
      orderBy: 'r.doc_date, r.transaction_no, r.adjustment_id',
    };
  },
};

const stockCounts: ReportDefinition = {
  key: 'stock-counts',
  group: 'INVENTORY',
  th: 'รายงานการตรวจนับสต็อก',
  en: 'Stock counts',
  descriptionTh: 'ใบตรวจนับตามวันที่สร้าง: ขอบเขต สถานะ จำนวนรายการ ที่นับแล้ว รายการที่มีผลต่าง และเอกสารปรับยอด',
  descriptionEn: 'Counts by creation date: scope, status, lines, counted lines, lines with a variance and the adjustment document',
  filters: ['dateFrom', 'dateTo', 'warehouseId', 'countStatus', 'search'],
  landscape: true,
  columns: () => [
    col('created_date', 'วันที่สร้าง', 'Created', 'date', 9),
    col('count_no', 'เลขที่ใบนับ', 'Count', 'code', 14),
    col('warehouse_code', 'คลัง', 'Warehouse', 'code', 9),
    col('scope_code', 'ขอบเขต', 'Scope', 'code', 11),
    col('status', 'สถานะ', 'Status', 'code', 10),
    col('lines', 'รายการ', 'Lines', 'int', 7, true),
    col('counted', 'นับแล้ว', 'Counted', 'int', 7, true),
    col('variance_lines', 'มีผลต่าง', 'With variance', 'int', 8, true),
    col('qty_over', 'เกิน', 'Over', 'qty', 8, true),
    col('qty_short', 'ขาด', 'Short', 'qty', 8, true),
    col('posted_at', 'บันทึกผล', 'Posted', 'datetime', 13),
    col('adjustment_no', 'เอกสารปรับยอด', 'Adjustment', 'code', 14),
  ],
  build(ctx) {
    const f = ctx.filters;
    const params = new SqlParams();
    const where = new Conditions(params);
    where.push(warehouseCondition(ctx.scope, 'sc.warehouse_id', params));
    dateRange(where, f, 'sc.created_at', 'timestamp');
    where.add(f.countStatus, (p) => `sc.status = ${p}::stock_count_status`);
    if (f.search?.trim()) where.add(likePattern(f.search), (p) => `(sc.count_no ILIKE ${p} OR sl.full_code ILIKE ${p})`);
    return {
      sql: `SELECT (sc.created_at AT TIME ZONE 'Asia/Bangkok')::date::text AS created_date, sc.count_no::text AS count_no,
                   w.code::text AS warehouse_code, sl.full_code::text AS scope_code, sc.status::text AS status,
                   x.lines, x.counted, x.variance_lines, ${qtyText('x.qty_over')} AS qty_over, ${qtyText('x.qty_short')} AS qty_short,
                   sc.posted_at, at.transaction_no::text AS adjustment_no, sc.id AS count_id
              FROM stock_counts sc
              JOIN warehouses w ON w.id = sc.warehouse_id
              LEFT JOIN warehouse_locations sl ON sl.id = sc.scope_location_id
              LEFT JOIN stock_transactions at ON at.id = sc.adjustment_transaction_id
              CROSS JOIN LATERAL (
                SELECT count(*)::int AS lines, count(ci.counted_qty)::int AS counted,
                       count(*) FILTER (WHERE ci.variance_qty <> 0)::int AS variance_lines,
                       COALESCE(sum(ci.variance_qty) FILTER (WHERE ci.variance_qty > 0), 0) AS qty_over,
                       COALESCE(-sum(ci.variance_qty) FILTER (WHERE ci.variance_qty < 0), 0) AS qty_short
                  FROM stock_count_items ci WHERE ci.stock_count_id = sc.id) x
              ${where.sql}`,
      params: params.values,
      orderBy: 'r.created_date DESC, r.count_no DESC',
    };
  },
};

/** Spec report 2: on-hand quantity per lot and slot (Phase 6). */
const stockByLot: ReportDefinition = {
  key: 'stock-by-lot',
  group: 'INVENTORY',
  th: 'รายงานสินค้าแยกตาม Lot',
  en: 'Stock by lot',
  descriptionTh: 'คงเหลือปัจจุบันแยกตาม Lot และตำแหน่ง พร้อมวันที่รับ ผู้จำหน่าย และวันหมดประกันของ Lot',
  descriptionEn: 'Current on-hand quantity per lot and slot with the receipt date, supplier and lot warranty',
  filters: ['warehouseId', 'categoryId', 'itemType', 'productId', 'lotId', 'supplierId', 'search'],
  landscape: true,
  columns: () => [
    col('lot_no', 'Lot', 'Lot', 'code', 14),
    col('sku', 'รหัสสินค้า', 'SKU', 'code', 12),
    col('product_name', 'ชื่อสินค้า', 'Product', 'text', 20),
    col('warehouse_code', 'คลัง', 'Warehouse', 'code', 10),
    col('location_code', 'ตำแหน่ง', 'Location', 'code', 12),
    col('quantity', 'คงเหลือ', 'On hand', 'qty', 9, true),
    col('unit', 'หน่วย', 'Unit', 'code', 6),
    col('received_at', 'วันที่รับ', 'Received', 'date', 9),
    col('receipt_no', 'ใบรับ', 'Receipt', 'code', 13),
    col('supplier_name', 'ผู้จำหน่าย', 'Supplier', 'text', 14),
    col('warranty_end', 'หมดประกัน', 'Warranty end', 'date', 9),
  ],
  build(ctx) {
    const f = ctx.filters;
    const params = new SqlParams();
    const where = new Conditions(params);
    where.push('lb.quantity > 0');
    where.push(warehouseCondition(ctx.scope, 'lb.warehouse_id', params));
    productConditions(where, f);
    where.add(f.lotId, (p) => `lt.id = ${p}`);
    where.add(f.supplierId, (p) => `lt.supplier_id = ${p}`);
    if (f.search?.trim()) {
      where.add(likePattern(f.search), (p) => `(lt.lot_no ILIKE ${p} OR p.sku ILIKE ${p} OR p.name ILIKE ${p} OR p.name_th ILIKE ${p})`);
    }
    return {
      sql: `SELECT lt.lot_no::text AS lot_no, p.sku::text AS sku, ${localName('p', ctx.locale)} AS product_name,
                   w.code::text AS warehouse_code, loc.full_code::text AS location_code, ${qtyText('lb.quantity')} AS quantity,
                   u.code::text AS unit, lt.received_at, rt.transaction_no::text AS receipt_no, s.name AS supplier_name,
                   lt.warranty_end::text AS warranty_end, lt.id AS lot_id, lb.location_id
              FROM lot_balances lb
              JOIN lots lt ON lt.id = lb.lot_id
              JOIN products p ON p.id = lb.product_id
              JOIN units u ON u.id = p.unit_id
              JOIN warehouses w ON w.id = lb.warehouse_id
              JOIN warehouse_locations loc ON loc.id = lb.location_id
              LEFT JOIN stock_transactions rt ON rt.id = lt.receipt_transaction_id
              LEFT JOIN suppliers s ON s.id = lt.supplier_id
              ${where.sql}`,
      params: params.values,
      orderBy: 'r.sku, r.received_at NULLS FIRST, r.lot_no, r.location_code, r.lot_id, r.location_id',
    };
  },
};

const INVENTORY_REPORTS = {
  'stock-balance': stockBalance,
  'stock-summary': stockSummary,
  'stock-movement': stockMovement,
  'stock-in': stockIn,
  'stock-out': stockOut,
  'stock-returns': stockReturns,
  'stock-transfers': stockTransfers,
  'stock-adjustments': stockAdjustments,
  'stock-counts': stockCounts,
  'stock-by-lot': stockByLot,
  'low-stock': lowStock,
  warehouses,
  slots,
} as const;

export const REPORTS: Readonly<Record<ReportKey, ReportDefinition>> = { ...INVENTORY_REPORTS, ...ASSET_REPORTS, ...REPAIR_REPORTS, ...SYSTEM_REPORTS };

// Every key has exactly one definition (checked at load time).
for (const key of REPORT_KEYS) {
  if (REPORTS[key]?.key !== key) throw new Error(`report definition missing or misnamed: ${key}`);
}

export function isReportKey(value: string): value is ReportKey {
  return (REPORT_KEYS as readonly string[]).includes(value);
}

/** Low-stock rows for the dashboard widget (same rule as the low-stock report). */
export function lowStockQuery(ctx: ReportContext): ReportSql {
  return lowStock.build(ctx);
}

