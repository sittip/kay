// File: backend/src/modules/reports/asset-reports.ts
// Asset reports (V3 §17, 7 reports + ASSET HUB Phase 6: by department, warranty expiring): register, status,
// assignments, issue history by employee, returns, location history and retirement / disposal. Assets are counted once each; voided assets are excluded.
import { likePattern } from '../../common/pagination/sort';
import { col, Conditions, dateRange, productConditions, qtyText, type GroupBy, type ReportColumn, type ReportContext, type ReportDefinition } from './report-kit';
import { localName, SqlParams, TODAY_BKK_SQL, warehouseCondition } from './report-scope';

const WARRANTY_STATE_SQL = (alertParam: string) => `CASE WHEN a.warranty_end IS NULL THEN 'NONE'
         WHEN a.warranty_end < ${TODAY_BKK_SQL} THEN 'EXPIRED'
         WHEN a.warranty_end <= ${TODAY_BKK_SQL} + ${alertParam}::int THEN 'EXPIRING'
         ELSE 'ACTIVE' END`;

export const assetRegister: ReportDefinition = {
  key: 'assets',
  group: 'ASSET',
  th: 'รายงานทะเบียนครุภัณฑ์',
  en: 'Asset register',
  descriptionTh: 'ทะเบียนทรัพย์สินพร้อมสถานะ ผู้ถือครอง ตำแหน่ง และสถานะประกัน',
  descriptionEn: 'Asset register with status, holder, location and warranty state',
  filters: ['warehouseId', 'assetStatus', 'warrantyState', 'employeeId', 'departmentId', 'categoryId', 'productId', 'lotId', 'search'],
  landscape: true,
  columns: () => [
    col('asset_code', 'รหัสทรัพย์สิน', 'Asset code', 'code', 13),
    col('serial_number', 'Serial', 'Serial', 'code', 12),
    col('product_name', 'สินค้า', 'Product', 'text', 20),
    col('lot_no', 'Lot', 'Lot', 'code', 11),
    col('status', 'สถานะ', 'Status', 'code', 9),
    col('condition', 'สภาพ', 'Condition', 'code', 8),
    col('warehouse_code', 'คลัง', 'Warehouse', 'code', 10),
    col('location_code', 'ตำแหน่ง', 'Location', 'code', 11),
    col('holder_name', 'ผู้ถือครอง', 'Holder', 'text', 14),
    col('department_name', 'แผนก', 'Department', 'text', 12),
    col('purchase_date', 'วันที่ซื้อ', 'Purchased', 'date', 9),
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
    where.add(f.lotId, (p) => `a.lot_id = ${p}`);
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
                   lt.lot_no::text AS lot_no, a.status::text AS status, a.condition::text AS condition, w.code::text AS warehouse_code,
                   loc.full_code::text AS location_code, ${localName('h', ctx.locale, 'full_name_th', 'full_name')} AS holder_name,
                   ${localName('d', ctx.locale)} AS department_name, a.purchase_date::text AS purchase_date,
                   a.warranty_end::text AS warranty_end, ${state} AS warranty_state, a.id AS asset_id
              FROM assets a
              JOIN products p ON p.id = a.product_id
              JOIN warehouses w ON w.id = a.warehouse_id
              LEFT JOIN warehouse_locations loc ON loc.id = a.location_id
              LEFT JOIN users h ON h.id = a.current_holder_id
              LEFT JOIN departments d ON d.id = a.current_department_id
              LEFT JOIN lots lt ON lt.id = a.lot_id
              ${where.sql}`,
      params: params.values,
      orderBy: 'r.asset_code, r.asset_id',
    };
  },
};

export const employeeIssues: ReportDefinition = {
  key: 'employee-issues',
  group: 'ASSET',
  th: 'รายงานประวัติการเบิกรายพนักงาน',
  en: 'Employee issue history',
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
                   max(t.transaction_date)::text AS last_issued,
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


const STATUS_COLUMNS: ReportColumn[] = [
  col('in_stock', 'พร้อมใช้งาน', 'Available', 'int', 7, true),
  col('assigned', 'ใช้งานอยู่', 'In use', 'int', 7, true),
  col('damaged', 'ชำรุด', 'Damaged', 'int', 7, true),
  col('repair_requested', 'รอซ่อม', 'Waiting for repair', 'int', 7, true),
  col('under_repair', 'กำลังซ่อม', 'Under repair', 'int', 7, true),
  col('waiting_parts', 'รออะไหล่', 'Waiting parts', 'int', 7, true),
  col('repaired', 'ซ่อมเสร็จ รอส่งคืน', 'Repaired', 'int', 7, true),
  col('retired', 'ปลดระวาง', 'Retired', 'int', 7, true),
  col('disposed', 'จำหน่าย', 'Disposed', 'int', 7, true),
  col('total', 'รวม', 'Total', 'int', 7, true),
];

const STATUS_GROUP_COLUMNS: Record<GroupBy, ReportColumn[]> = {
  WAREHOUSE: [col('group_code', 'รหัสคลัง', 'Code', 'code', 10), col('group_name', 'ชื่อคลัง', 'Warehouse', 'text', 22)],
  CATEGORY: [col('group_code', 'รหัสหมวด', 'Code', 'code', 10), col('group_name', 'ชื่อหมวดหมู่', 'Category', 'text', 22)],
  PRODUCT: [col('group_code', 'รหัสสินค้า', 'SKU', 'code', 12), col('group_name', 'ชื่อสินค้า', 'Product', 'text', 22)],
};

const assetStatus: ReportDefinition = {
  key: 'asset-status',
  group: 'ASSET',
  th: 'รายงานสถานะครุภัณฑ์',
  en: 'Asset status',
  descriptionTh: 'จำนวนครุภัณฑ์แยกตาม 9 สถานะ จัดกลุ่มตามคลัง หมวดหมู่ หรือสินค้า',
  descriptionEn: 'Asset count per status (9 statuses), grouped by warehouse, category or product',
  filters: ['groupBy', 'warehouseId', 'categoryId', 'productId'],
  landscape: true,
  columns: (f) => [...STATUS_GROUP_COLUMNS[f.groupBy ?? 'WAREHOUSE'], ...STATUS_COLUMNS],
  build(ctx) {
    const f = ctx.filters;
    const params = new SqlParams();
    const where = new Conditions(params);
    where.push('a.voided_at IS NULL');
    where.push(warehouseCondition(ctx.scope, 'a.warehouse_id', params));
    productConditions(where, f);
    const groupBy = f.groupBy ?? 'WAREHOUSE';
    const [code, name, id, join] =
      groupBy === 'WAREHOUSE'
        ? ['w.code', localName('w', ctx.locale), 'w.id', 'JOIN warehouses w ON w.id = a.warehouse_id']
        : groupBy === 'CATEGORY'
          ? ['c.code', localName('c', ctx.locale), 'c.id', 'JOIN categories c ON c.id = p.category_id']
          : ['p.sku', localName('p', ctx.locale), 'p.id', ''];
    const n = (status: string) => `count(*) FILTER (WHERE a.status = '${status}')::int`;
    return {
      sql: `SELECT ${code}::text AS group_code, ${name} AS group_name,
                   ${n('IN_STOCK')} AS in_stock, ${n('ASSIGNED')} AS assigned, ${n('DAMAGED')} AS damaged,
                   ${n('REPAIR_REQUESTED')} AS repair_requested,
                   ${n('UNDER_REPAIR')} AS under_repair, ${n('WAITING_PARTS')} AS waiting_parts, ${n('REPAIRED')} AS repaired,
                   ${n('RETIRED')} AS retired, ${n('DISPOSED')} AS disposed, count(*)::int AS total, ${id} AS group_id
              FROM assets a
              JOIN products p ON p.id = a.product_id
              ${join}
              ${where.sql}
             GROUP BY ${id}, ${code}, ${name}`,
      params: params.values,
      orderBy: 'r.group_code, r.group_id',
    };
  },
};

/** Assignment rows (alias aa) with their asset, employee and documents; shared by assignments and returns. */
function assignmentSql(ctx: ReportContext, where: Conditions, extraSelect: string): string {
  return `SELECT aa.assigned_at, a.asset_code::text AS asset_code, a.serial_number, ${localName('p', ctx.locale)} AS product_name,
                 e.employee_code::text AS employee_code, ${localName('e', ctx.locale, 'full_name_th', 'full_name')} AS employee_name,
                 ${localName('d', ctx.locale)} AS department_name, it.transaction_no::text AS issue_no, aa.expected_return_at::text AS expected_return_at,
                 aa.returned_at, rt.transaction_no::text AS return_no, aa.condition_on_issue::text AS condition_on_issue,
                 aa.condition_on_return::text AS condition_on_return, ${extraSelect} aa.id AS assignment_id
            FROM asset_assignments aa
            JOIN assets a ON a.id = aa.asset_id
            JOIN products p ON p.id = a.product_id
            JOIN users e ON e.id = aa.assignee_id
            LEFT JOIN departments d ON d.id = aa.department_id
            JOIN stock_transactions it ON it.id = aa.issue_transaction_id
            LEFT JOIN stock_transactions rt ON rt.id = aa.return_transaction_id
            LEFT JOIN users rb ON rb.id = aa.received_by
            ${where.sql}`;
}

function assignmentWhere(ctx: ReportContext, params: SqlParams, dateColumn: string): Conditions {
  const f = ctx.filters;
  const where = new Conditions(params);
  where.push('a.voided_at IS NULL');
  where.push(warehouseCondition(ctx.scope, 'it.warehouse_id', params));
  dateRange(where, f, dateColumn, 'timestamp');
  where.add(f.employeeId, (p) => `aa.assignee_id = ${p}`);
  where.add(f.departmentId, (p) => `aa.department_id = ${p}`);
  productConditions(where, f);
  if (f.search?.trim()) {
    where.add(
      likePattern(f.search),
      (p) => `(a.asset_code ILIKE ${p} OR a.serial_number ILIKE ${p} OR p.sku ILIKE ${p} OR p.name ILIKE ${p} OR p.name_th ILIKE ${p}
               OR e.full_name ILIKE ${p} OR e.full_name_th ILIKE ${p} OR e.employee_code ILIKE ${p} OR it.transaction_no ILIKE ${p})`,
    );
  }
  return where;
}

const assetAssignments: ReportDefinition = {
  key: 'asset-assignments',
  group: 'ASSET',
  th: 'รายงานการส่งมอบครุภัณฑ์',
  en: 'Asset assignments',
  descriptionTh: 'ทุกครั้งที่ครุภัณฑ์ถูกเบิกให้พนักงาน ตามวันที่ส่งมอบ พร้อมสถานะคืน/ค้างคืน/เกินกำหนด',
  descriptionEn: 'Every time an asset was issued to an employee, by assignment date, with returned / open / overdue state',
  filters: ['dateFrom', 'dateTo', 'warehouseId', 'employeeId', 'departmentId', 'categoryId', 'productId', 'outstandingOnly', 'search'],
  landscape: true,
  columns: () => [
    col('assigned_at', 'วันที่ส่งมอบ', 'Assigned', 'datetime', 12),
    col('asset_code', 'รหัสครุภัณฑ์', 'Asset', 'code', 12),
    col('product_name', 'สินค้า', 'Product', 'text', 18),
    col('employee_name', 'ผู้รับ', 'Employee', 'text', 15),
    col('department_name', 'แผนก', 'Department', 'text', 12),
    col('issue_no', 'เอกสารเบิก', 'Issue document', 'code', 13),
    col('expected_return_at', 'กำหนดคืน', 'Due back', 'date', 9),
    col('returned_at', 'วันที่คืน', 'Returned', 'datetime', 12),
    col('return_no', 'เอกสารคืน', 'Return document', 'code', 13),
    col('state', 'สถานะ', 'State', 'code', 9),
  ],
  build(ctx) {
    const params = new SqlParams();
    const where = assignmentWhere(ctx, params, 'aa.assigned_at');
    if (ctx.filters.outstandingOnly) where.push('aa.returned_at IS NULL');
    const state = `CASE WHEN aa.returned_at IS NOT NULL THEN 'RETURNED'
                        WHEN aa.expected_return_at < ${TODAY_BKK_SQL} THEN 'OVERDUE' ELSE 'OPEN' END AS state,`;
    return { sql: assignmentSql(ctx, where, state), params: params.values, orderBy: 'r.assigned_at DESC, r.assignment_id' };
  },
};

const assetReturns: ReportDefinition = {
  key: 'asset-returns',
  group: 'ASSET',
  th: 'รายงานประวัติการคืนครุภัณฑ์',
  en: 'Asset return history',
  descriptionTh: 'ครุภัณฑ์ที่คืนแล้วตามวันที่คืน: ระยะเวลาที่ถือครอง สภาพตอนเบิกและตอนคืน และผู้รับคืน',
  descriptionEn: 'Returned assets by return date: days held, condition at issue and at return, and who received them',
  filters: ['dateFrom', 'dateTo', 'warehouseId', 'employeeId', 'departmentId', 'categoryId', 'productId', 'search'],
  landscape: true,
  columns: () => [
    col('returned_at', 'วันที่คืน', 'Returned', 'datetime', 12),
    col('return_no', 'เอกสารคืน', 'Return document', 'code', 13),
    col('asset_code', 'รหัสครุภัณฑ์', 'Asset', 'code', 12),
    col('product_name', 'สินค้า', 'Product', 'text', 18),
    col('employee_name', 'ผู้คืน', 'Employee', 'text', 15),
    col('department_name', 'แผนก', 'Department', 'text', 12),
    col('assigned_at', 'วันที่เบิก', 'Assigned', 'datetime', 12),
    col('days_held', 'จำนวนวัน', 'Days held', 'int', 7),
    col('condition_on_issue', 'สภาพตอนเบิก', 'Issued as', 'code', 9),
    col('condition_on_return', 'สภาพตอนคืน', 'Returned as', 'code', 9),
    col('received_by', 'ผู้รับคืน', 'Received by', 'text', 13),
  ],
  build(ctx) {
    const params = new SqlParams();
    const where = assignmentWhere(ctx, params, 'aa.returned_at');
    where.push('aa.returned_at IS NOT NULL');
    const extra = `(aa.returned_at::date - aa.assigned_at::date)::int AS days_held,
                   ${localName('rb', ctx.locale, 'full_name_th', 'full_name')} AS received_by,`;
    return { sql: assignmentSql(ctx, where, extra), params: params.values, orderBy: 'r.returned_at DESC, r.assignment_id' };
  },
};

const assetLocations: ReportDefinition = {
  key: 'asset-locations',
  group: 'ASSET',
  th: 'รายงานประวัติตำแหน่งครุภัณฑ์',
  en: 'Asset location history',
  descriptionTh: 'ทุกครั้งที่ครุภัณฑ์เปลี่ยนคลัง ตำแหน่ง หรือผู้ถือครอง (รับเข้า เบิก คืน โอนย้าย ปลดระวาง จำหน่าย)',
  descriptionEn: 'Every change of warehouse, location or holder (received, issued, returned, transferred, retired, disposed)',
  filters: ['dateFrom', 'dateTo', 'warehouseId', 'categoryId', 'productId', 'search'],
  landscape: true,
  columns: () => [
    col('occurred_at', 'วันเวลา', 'When', 'datetime', 12),
    col('asset_code', 'รหัสครุภัณฑ์', 'Asset', 'code', 12),
    col('product_name', 'สินค้า', 'Product', 'text', 18),
    col('event_type', 'เหตุการณ์', 'Event', 'code', 11),
    col('from_place', 'จาก', 'From', 'text', 18),
    col('to_place', 'ไป', 'To', 'text', 18),
    col('transaction_no', 'เอกสาร', 'Document', 'code', 13),
    col('performed_by', 'ผู้ดำเนินการ', 'By', 'text', 13),
  ],
  build(ctx) {
    const f = ctx.filters;
    const params = new SqlParams();
    const where = new Conditions(params);
    where.push('a.voided_at IS NULL');
    // Movement events only: repair events carry the location as context, not as a move.
    where.push(`h.event_type IN ('RECEIVED', 'ASSIGNED', 'RETURNED', 'TRANSFERRED', 'ADJUSTED', 'RETIRED', 'DISPOSED')`);
    if (ctx.scope.warehouses !== 'ALL') {
      const ids = params.add(ctx.scope.warehouses);
      where.push(`(a.warehouse_id = ANY(${ids}::uuid[]) OR h.from_warehouse_id = ANY(${ids}::uuid[]) OR h.to_warehouse_id = ANY(${ids}::uuid[]))`);
    }
    dateRange(where, f, 'h.occurred_at', 'timestamp');
    productConditions(where, f);
    if (f.search?.trim()) {
      where.add(likePattern(f.search), (p) => `(a.asset_code ILIKE ${p} OR a.serial_number ILIKE ${p} OR p.name ILIKE ${p} OR p.name_th ILIKE ${p} OR t.transaction_no ILIKE ${p})`);
    }
    const holder = (alias: string) => localName(alias, ctx.locale, 'full_name_th', 'full_name');
    const place = (wh: string, loc: string, hd: string) =>
      `COALESCE(${hd}.employee_code::text || ' ' || ${holder(hd)}, ${holder(hd)}, concat_ws(' / ', ${wh}.code::text, ${loc}.full_code::text))`;
    return {
      sql: `SELECT h.occurred_at, a.asset_code::text AS asset_code, ${localName('p', ctx.locale)} AS product_name, h.event_type::text AS event_type,
                   NULLIF(${place('fw', 'fl', 'fh')}, '') AS from_place, NULLIF(${place('tw', 'tl', 'th')}, '') AS to_place,
                   t.transaction_no::text AS transaction_no, ${holder('pb')} AS performed_by, h.id AS history_id
              FROM asset_history h
              JOIN assets a ON a.id = h.asset_id
              JOIN products p ON p.id = a.product_id
              LEFT JOIN warehouses fw ON fw.id = h.from_warehouse_id
              LEFT JOIN warehouses tw ON tw.id = h.to_warehouse_id
              LEFT JOIN warehouse_locations fl ON fl.id = h.from_location_id
              LEFT JOIN warehouse_locations tl ON tl.id = h.to_location_id
              LEFT JOIN users fh ON fh.id = h.from_holder_id
              LEFT JOIN users th ON th.id = h.to_holder_id
              LEFT JOIN stock_transactions t ON t.id = h.transaction_id
              LEFT JOIN users pb ON pb.id = h.performed_by
              ${where.sql}`,
      params: params.values,
      orderBy: 'r.occurred_at DESC, r.history_id',
    };
  },
};

const assetDisposals: ReportDefinition = {
  key: 'asset-disposals',
  group: 'ASSET',
  th: 'รายงานการปลดระวางและจำหน่ายครุภัณฑ์',
  en: 'Asset retirement & disposal',
  descriptionTh: 'ครุภัณฑ์ที่ปลดระวางหรือจำหน่ายแล้ว พร้อมสาเหตุ วิธีจำหน่าย วันที่ และเอกสารปรับยอด',
  descriptionEn: 'Retired and disposed assets with reason, disposal method, dates and adjustment documents',
  filters: ['dateFrom', 'dateTo', 'warehouseId', 'assetStatus', 'categoryId', 'productId', 'search'],
  landscape: true,
  columns: () => [
    col('asset_code', 'รหัสครุภัณฑ์', 'Asset', 'code', 12),
    col('serial_number', 'Serial', 'Serial', 'code', 11),
    col('product_name', 'สินค้า', 'Product', 'text', 18),
    col('warehouse_code', 'คลัง', 'Warehouse', 'code', 9),
    col('status', 'สถานะ', 'Status', 'code', 9),
    col('retirement_code', 'สาเหตุปลดระวาง', 'Retirement reason', 'code', 11),
    col('retired_at', 'วันที่ปลดระวาง', 'Retired', 'datetime', 12),
    col('disposal_method', 'วิธีจำหน่าย', 'Disposal method', 'code', 10),
    col('disposed_at', 'วันที่จำหน่าย', 'Disposed', 'datetime', 12),
    col('reason', 'รายละเอียด', 'Detail', 'text', 16),
    col('documents', 'เอกสาร', 'Documents', 'code', 14),
  ],
  build(ctx) {
    const f = ctx.filters;
    const params = new SqlParams();
    const where = new Conditions(params);
    where.push('a.voided_at IS NULL');
    where.push(`a.status IN ('RETIRED', 'DISPOSED')`);
    where.push(warehouseCondition(ctx.scope, 'a.warehouse_id', params));
    dateRange(where, f, 'COALESCE(a.disposed_at, a.retired_at)', 'timestamp');
    where.add(f.assetStatus, (p) => `a.status = ${p}::asset_status`);
    productConditions(where, f);
    if (f.search?.trim()) {
      where.add(likePattern(f.search), (p) => `(a.asset_code ILIKE ${p} OR a.serial_number ILIKE ${p} OR p.name ILIKE ${p} OR p.name_th ILIKE ${p})`);
    }
    return {
      sql: `SELECT a.asset_code::text AS asset_code, a.serial_number, ${localName('p', ctx.locale)} AS product_name, w.code::text AS warehouse_code,
                   a.status::text AS status, a.retirement_code::text AS retirement_code, a.retired_at, a.disposal_method::text AS disposal_method,
                   a.disposed_at, COALESCE(a.disposal_reason, a.retirement_note) AS reason, docs.documents,
                   COALESCE(a.disposed_at, a.retired_at) AS event_at, a.id AS asset_id
              FROM assets a
              JOIN products p ON p.id = a.product_id
              JOIN warehouses w ON w.id = a.warehouse_id
              LEFT JOIN LATERAL (
                SELECT string_agg(DISTINCT t.transaction_no::text, ', ') AS documents
                  FROM asset_history h JOIN stock_transactions t ON t.id = h.transaction_id
                 WHERE h.asset_id = a.id AND h.event_type IN ('RETIRED', 'DISPOSED', 'ADJUSTED')) docs ON true
              ${where.sql}`,
      params: params.values,
      orderBy: 'r.event_at DESC NULLS LAST, r.asset_code, r.asset_id',
    };
  },
};

/** Count per asset status expression (alias a). */
const statusCounts = () => {
  const n = (status: string) => `count(*) FILTER (WHERE a.status = '${status}')::int`;
  return `${n('IN_STOCK')} AS in_stock, ${n('ASSIGNED')} AS assigned, ${n('DAMAGED')} AS damaged,
          ${n('REPAIR_REQUESTED')} AS repair_requested, ${n('UNDER_REPAIR')} AS under_repair, ${n('WAITING_PARTS')} AS waiting_parts,
          ${n('REPAIRED')} AS repaired, ${n('RETIRED')} AS retired, ${n('DISPOSED')} AS disposed, count(*)::int AS total`;
};

/** Spec report 10: assets per department of their current holder (Phase 6). Assets with nobody holding them form one row. */
const assetsByDepartment: ReportDefinition = {
  key: 'assets-by-department',
  group: 'ASSET',
  th: 'รายงานครุภัณฑ์แยกตามแผนก',
  en: 'Assets by department',
  descriptionTh: 'จำนวนครุภัณฑ์ตามแผนกของผู้ถือครองปัจจุบัน แยกตามสถานะ (ครุภัณฑ์ที่ไม่มีผู้ถือครองรวมเป็นแถว "ไม่มีผู้ถือครอง")',
  descriptionEn: "Assets per department of the current holder, by status (assets nobody holds form the 'No holder' row)",
  filters: ['warehouseId', 'departmentId', 'categoryId', 'itemType', 'productId'],
  landscape: true,
  columns: () => [
    col('department_code', 'รหัสแผนก', 'Code', 'code', 10),
    col('department_name', 'แผนก', 'Department', 'text', 20),
    ...STATUS_COLUMNS,
  ],
  build(ctx) {
    const f = ctx.filters;
    const params = new SqlParams();
    const where = new Conditions(params);
    where.push('a.voided_at IS NULL');
    where.push(warehouseCondition(ctx.scope, 'a.warehouse_id', params));
    where.add(f.departmentId, (p) => `a.current_department_id = ${p}`);
    productConditions(where, f);
    const none = ctx.locale === 'th' ? 'ไม่มีผู้ถือครอง' : 'No holder';
    return {
      sql: `SELECT d.code::text AS department_code, COALESCE(${localName('d', ctx.locale)}, ${params.add(none)}::text) AS department_name,
                   ${statusCounts()}, d.id AS department_id
              FROM assets a
              JOIN products p ON p.id = a.product_id
              LEFT JOIN departments d ON d.id = a.current_department_id
              ${where.sql}
             GROUP BY d.id, d.code, d.name, d.name_th`,
      params: params.values,
      orderBy: 'r.department_code NULLS LAST, r.department_id',
    };
  },
};

/**
 * Spec report 11: warranty ending soon (asset.warranty_alert_days) or, with warrantyState EXPIRED, already ended.
 * Retired / disposed assets are left out. Optional date range on the warranty end date.
 */
const warrantyExpiring: ReportDefinition = {
  key: 'warranty-expiring',
  group: 'ASSET',
  th: 'รายงานประกันใกล้หมดอายุ',
  en: 'Warranty expiring',
  descriptionTh: 'ครุภัณฑ์ที่ประกันจะหมดภายในจำนวนวันที่ตั้งไว้ (ตั้งค่า asset.warranty_alert_days) หรือหมดแล้ว เรียงตามวันหมดประกัน',
  descriptionEn: 'Assets whose warranty ends within the alert window (asset.warranty_alert_days) or has ended, by end date',
  filters: ['warrantyState', 'dateFrom', 'dateTo', 'warehouseId', 'departmentId', 'categoryId', 'productId', 'lotId', 'search'],
  landscape: true,
  columns: () => [
    col('warranty_end', 'หมดประกัน', 'Warranty end', 'date', 9),
    col('days_left', 'เหลือ (วัน)', 'Days left', 'int', 7),
    col('asset_code', 'รหัสทรัพย์สิน', 'Asset code', 'code', 13),
    col('serial_number', 'Serial', 'Serial', 'code', 12),
    col('product_name', 'สินค้า', 'Product', 'text', 20),
    col('lot_no', 'Lot', 'Lot', 'code', 11),
    col('status', 'สถานะ', 'Status', 'code', 9),
    col('warehouse_code', 'คลัง', 'Warehouse', 'code', 9),
    col('holder_name', 'ผู้ถือครอง', 'Holder', 'text', 14),
    col('department_name', 'แผนก', 'Department', 'text', 12),
  ],
  build(ctx) {
    const f = ctx.filters;
    const params = new SqlParams();
    const where = new Conditions(params);
    where.push('a.voided_at IS NULL');
    where.push(`a.status NOT IN ('RETIRED', 'DISPOSED')`);
    where.push('a.warranty_end IS NOT NULL');
    where.push(warehouseCondition(ctx.scope, 'a.warehouse_id', params));
    if (f.warrantyState === 'EXPIRED') where.push(`a.warranty_end < ${TODAY_BKK_SQL}`);
    else if (f.warrantyState === 'ACTIVE') where.push(`a.warranty_end > ${TODAY_BKK_SQL} + ${params.add(ctx.alertDays)}::int`);
    else if (f.warrantyState !== 'NONE') {
      where.push(`a.warranty_end BETWEEN ${TODAY_BKK_SQL} AND ${TODAY_BKK_SQL} + ${params.add(ctx.alertDays)}::int`);
    } else where.push('false'); // NONE: no warranty date, nothing to list here
    dateRange(where, f, 'a.warranty_end', 'date');
    where.add(f.departmentId, (p) => `a.current_department_id = ${p}`);
    where.add(f.lotId, (p) => `a.lot_id = ${p}`);
    productConditions(where, f);
    if (f.search?.trim()) {
      where.add(likePattern(f.search), (p) => `(a.asset_code ILIKE ${p} OR a.serial_number ILIKE ${p} OR p.sku ILIKE ${p} OR p.name ILIKE ${p} OR p.name_th ILIKE ${p})`);
    }
    return {
      sql: `SELECT a.warranty_end::text AS warranty_end, (a.warranty_end - ${TODAY_BKK_SQL})::int AS days_left,
                   a.asset_code::text AS asset_code, a.serial_number, ${localName('p', ctx.locale)} AS product_name,
                   lt.lot_no::text AS lot_no, a.status::text AS status, w.code::text AS warehouse_code,
                   ${localName('h', ctx.locale, 'full_name_th', 'full_name')} AS holder_name, ${localName('d', ctx.locale)} AS department_name,
                   a.id AS asset_id
              FROM assets a
              JOIN products p ON p.id = a.product_id
              JOIN warehouses w ON w.id = a.warehouse_id
              LEFT JOIN users h ON h.id = a.current_holder_id
              LEFT JOIN departments d ON d.id = a.current_department_id
              LEFT JOIN lots lt ON lt.id = a.lot_id
              ${where.sql}`,
      params: params.values,
      orderBy: 'r.warranty_end, r.asset_code, r.asset_id',
    };
  },
};

export const ASSET_REPORTS = {
  assets: assetRegister,
  'asset-status': assetStatus,
  'asset-assignments': assetAssignments,
  'employee-issues': employeeIssues,
  'asset-returns': assetReturns,
  'asset-locations': assetLocations,
  'asset-disposals': assetDisposals,
  'assets-by-department': assetsByDepartment,
  'warranty-expiring': warrantyExpiring,
} as const;
