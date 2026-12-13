// File: backend/src/modules/reports/repair-reports.ts
// Repair reports (V3 §17, 8 reports + ASSET HUB Phase 6: spare parts usage). They need repair.read besides report.read and are scoped by the
// warehouse of the repaired asset (repair_requests.warehouse_id). Date filters use the reporting time
// (Bangkok day), except repair-history (status change time) and repair-duration (completion time).
// Durations are hours, rounded to one decimal; "overdue" = still active and past due_at.
import { likePattern } from '../../common/pagination/sort';
import { col, Conditions, dateRange, ITEM_LOT_JOIN, type ReportContext, type ReportDefinition } from './report-kit';
import { categorySubtree, localName, SqlParams, warehouseCondition } from './report-scope';

const ACTIVE = `('REPAIR_REQUESTED', 'RECEIVED', 'DIAGNOSING', 'UNDER_REPAIR', 'WAITING_PARTS')`;
const OVERDUE = `(rr.status IN ${ACTIVE} AND rr.due_at < now())`;
const hours = (from: string, to: string) => `round((extract(epoch FROM (${to} - ${from})) / 3600)::numeric, 1)`;
const avgHours = (from: string, to: string) => `trim_scale(round(avg(extract(epoch FROM (${to} - ${from})) / 3600)::numeric, 1))::text`;

/** FROM clause shared by every repair report: rr + asset (a), product (p), warehouse (w), people and department. */
const REPAIR_FROM = `
  FROM repair_requests rr
  JOIN assets a ON a.id = rr.asset_id
  JOIN products p ON p.id = a.product_id
  LEFT JOIN warehouses w ON w.id = rr.warehouse_id
  LEFT JOIN users rp ON rp.id = rr.reporter_id
  LEFT JOIN users tc ON tc.id = rr.assigned_technician_id
  LEFT JOIN departments d ON d.id = rr.department_id`;

/** Scope + the common repair filters (dateColumn: which timestamp the date range applies to). */
function repairWhere(ctx: ReportContext, params: SqlParams, dateColumn = 'rr.reported_at'): Conditions {
  const f = ctx.filters;
  const where = new Conditions(params);
  where.push(warehouseCondition(ctx.scope, 'rr.warehouse_id', params));
  dateRange(where, f, dateColumn, 'timestamp');
  where.add(f.repairStatus, (p) => `rr.status = ${p}::repair_request_status`);
  where.add(f.priority, (p) => `rr.priority = ${p}::repair_priority`);
  where.add(f.problemType, (p) => `rr.problem_type = ${p}::repair_problem_type`);
  where.add(f.technicianId, (p) => `rr.assigned_technician_id = ${p}`);
  where.add(f.departmentId, (p) => `rr.department_id = ${p}`);
  if (f.activeOnly) where.push(`rr.status IN ${ACTIVE}`);
  if (f.search?.trim()) {
    where.add(
      likePattern(f.search),
      (p) => `(rr.repair_no ILIKE ${p} OR rr.legacy_no ILIKE ${p} OR a.asset_code ILIKE ${p} OR a.serial_number ILIKE ${p}
               OR p.name ILIKE ${p} OR p.name_th ILIKE ${p} OR rr.problem_detail ILIKE ${p})`,
    );
  }
  return where;
}

const person = (alias: string, ctx: ReportContext) => localName(alias, ctx.locale, 'full_name_th', 'full_name');

const repairRequests: ReportDefinition = {
  key: 'repair-requests',
  group: 'REPAIR',
  requires: 'repair.read',
  th: 'รายงานใบแจ้งซ่อม',
  en: 'Repair requests',
  descriptionTh: 'ใบแจ้งซ่อมตามวันที่แจ้ง: ครุภัณฑ์ ผู้แจ้ง ประเภทปัญหา ความเร่งด่วน สถานะ ช่าง กำหนดเสร็จ และผลซ่อม',
  descriptionEn: 'Repair requests by report date: asset, reporter, problem, priority, status, technician, due date and outcome',
  filters: ['dateFrom', 'dateTo', 'warehouseId', 'repairStatus', 'priority', 'problemType', 'technicianId', 'departmentId', 'activeOnly', 'search'],
  landscape: true,
  columns: () => [
    col('reported_at', 'วันที่แจ้ง', 'Reported', 'datetime', 12),
    col('repair_no', 'เลขที่ใบแจ้งซ่อม', 'Request', 'code', 13),
    col('asset_code', 'รหัสครุภัณฑ์', 'Asset', 'code', 12),
    col('product_name', 'สินค้า', 'Product', 'text', 16),
    col('reporter_name', 'ผู้แจ้ง', 'Reporter', 'text', 13),
    col('department_name', 'แผนก', 'Department', 'text', 11),
    col('problem_type', 'ประเภทปัญหา', 'Problem', 'code', 10),
    col('priority', 'ความเร่งด่วน', 'Priority', 'code', 8),
    col('status', 'สถานะ', 'Status', 'code', 11),
    col('technician_name', 'ช่าง', 'Technician', 'text', 13),
    col('due_at', 'กำหนดเสร็จ', 'Due', 'datetime', 12),
    col('completed_at', 'ซ่อมเสร็จ', 'Completed', 'datetime', 12),
    col('outcome', 'ผลซ่อม', 'Outcome', 'code', 9),
    col('overdue', 'เกินกำหนด', 'Overdue', 'code', 7),
  ],
  build(ctx) {
    const params = new SqlParams();
    const where = repairWhere(ctx, params);
    return {
      sql: `SELECT rr.reported_at, rr.repair_no::text AS repair_no, a.asset_code::text AS asset_code, ${localName('p', ctx.locale)} AS product_name,
                   ${person('rp', ctx)} AS reporter_name, ${localName('d', ctx.locale)} AS department_name, rr.problem_type::text AS problem_type,
                   rr.priority::text AS priority, rr.status::text AS status, ${person('tc', ctx)} AS technician_name, rr.due_at, rr.completed_at,
                   rr.outcome::text AS outcome, CASE WHEN ${OVERDUE} THEN 'OVERDUE' END AS overdue, rr.id AS repair_id
            ${REPAIR_FROM}
            ${where.sql}`,
      params: params.values,
      orderBy: 'r.reported_at DESC, r.repair_no DESC',
    };
  },
};

const STATUS_COUNTS = `
  count(*)::int AS total,
  count(*) FILTER (WHERE rr.status = 'REPAIR_REQUESTED')::int AS requested,
  count(*) FILTER (WHERE rr.status = 'RECEIVED')::int AS received,
  count(*) FILTER (WHERE rr.status = 'DIAGNOSING')::int AS diagnosing,
  count(*) FILTER (WHERE rr.status = 'UNDER_REPAIR')::int AS under_repair,
  count(*) FILTER (WHERE rr.status = 'WAITING_PARTS')::int AS waiting_parts,
  count(*) FILTER (WHERE rr.status = 'COMPLETED')::int AS completed,
  count(*) FILTER (WHERE rr.status = 'UNREPAIRABLE')::int AS unrepairable,
  count(*) FILTER (WHERE rr.status = 'CLOSED')::int AS closed,
  count(*) FILTER (WHERE rr.status = 'CANCELLED')::int AS cancelled,
  count(*) FILTER (WHERE ${OVERDUE})::int AS overdue`;

const repairStatus: ReportDefinition = {
  key: 'repair-status',
  group: 'REPAIR',
  requires: 'repair.read',
  th: 'รายงานสถานะงานซ่อม',
  en: 'Repair status',
  descriptionTh: 'จำนวนใบแจ้งซ่อมแยกตาม 9 สถานะและงานเกินกำหนด ต่อคลัง (ตามวันที่แจ้ง)',
  descriptionEn: 'Repair requests per status (9 statuses) and overdue, per warehouse (by report date)',
  filters: ['dateFrom', 'dateTo', 'warehouseId', 'priority', 'problemType'],
  landscape: true,
  columns: () => [
    col('warehouse_code', 'รหัสคลัง', 'Code', 'code', 10),
    col('warehouse_name', 'ชื่อคลัง', 'Warehouse', 'text', 20),
    col('total', 'ทั้งหมด', 'Total', 'int', 7, true),
    col('requested', 'ใหม่', 'New', 'int', 7, true),
    col('received', 'รับเรื่องแล้ว', 'Received', 'int', 7, true),
    col('diagnosing', 'กำลังตรวจสอบ', 'Diagnosing', 'int', 7, true),
    col('under_repair', 'กำลังดำเนินการ', 'In progress', 'int', 7, true),
    col('waiting_parts', 'รออะไหล่', 'Waiting parts', 'int', 7, true),
    col('completed', 'ซ่อมเสร็จ', 'Completed', 'int', 7, true),
    col('unrepairable', 'ซ่อมไม่ได้', 'Unrepairable', 'int', 7, true),
    col('closed', 'ปิดงาน', 'Closed', 'int', 7, true),
    col('cancelled', 'ยกเลิก', 'Cancelled', 'int', 7, true),
    col('overdue', 'เกินกำหนด', 'Overdue', 'int', 7, true),
  ],
  build(ctx) {
    const params = new SqlParams();
    const where = repairWhere(ctx, params);
    return {
      sql: `SELECT w.code::text AS warehouse_code, ${localName('w', ctx.locale)} AS warehouse_name, ${STATUS_COUNTS}, w.id AS warehouse_id
            ${REPAIR_FROM}
            ${where.sql}
            GROUP BY w.id`,
      params: params.values,
      orderBy: 'r.warehouse_code NULLS LAST, r.warehouse_id',
    };
  },
};

const repairHistory: ReportDefinition = {
  key: 'repair-history',
  group: 'REPAIR',
  requires: 'repair.read',
  th: 'รายงานประวัติการซ่อม',
  en: 'Repair history',
  descriptionTh: 'ทุกการเปลี่ยนสถานะของใบแจ้งซ่อม ตามวันเวลาที่เปลี่ยน พร้อมผู้ดำเนินการและหมายเหตุ',
  descriptionEn: 'Every status change of a repair request, by change time, with who made it and the remark',
  filters: ['dateFrom', 'dateTo', 'warehouseId', 'repairStatus', 'technicianId', 'search'],
  landscape: true,
  columns: () => [
    col('changed_at', 'วันเวลา', 'When', 'datetime', 12),
    col('repair_no', 'เลขที่ใบแจ้งซ่อม', 'Request', 'code', 13),
    col('asset_code', 'รหัสครุภัณฑ์', 'Asset', 'code', 12),
    col('product_name', 'สินค้า', 'Product', 'text', 17),
    col('from_status', 'จากสถานะ', 'From', 'code', 11),
    col('to_status', 'เป็นสถานะ', 'To', 'code', 11),
    col('changed_by', 'ผู้ดำเนินการ', 'By', 'text', 13),
    col('remark', 'หมายเหตุ', 'Remark', 'text', 22),
  ],
  build(ctx) {
    const params = new SqlParams();
    const f = ctx.filters;
    // repairStatus filters the status changed to; the other filters apply to the request.
    const where = repairWhere({ ...ctx, filters: { ...f, repairStatus: undefined } }, params, 'h.changed_at');
    where.add(f.repairStatus, (p) => `h.to_status = ${p}::repair_request_status`);
    return {
      sql: `SELECT h.changed_at, rr.repair_no::text AS repair_no, a.asset_code::text AS asset_code, ${localName('p', ctx.locale)} AS product_name,
                   h.from_status::text AS from_status, h.to_status::text AS to_status, ${person('cb', ctx)} AS changed_by, h.remark, h.id AS history_id
              FROM repair_status_history h
              JOIN repair_requests rr ON rr.id = h.repair_id
              JOIN assets a ON a.id = rr.asset_id
              JOIN products p ON p.id = a.product_id
              LEFT JOIN users cb ON cb.id = h.changed_by
            ${where.sql}`,
      params: params.values,
      orderBy: 'r.changed_at DESC, r.history_id',
    };
  },
};

/** Workload / result counts of a group of requests. */
const WORKLOAD = `
  count(*)::int AS requests,
  count(*) FILTER (WHERE rr.status IN ${ACTIVE})::int AS active,
  count(*) FILTER (WHERE rr.completed_at IS NOT NULL)::int AS completed,
  count(*) FILTER (WHERE rr.outcome = 'REPAIRED')::int AS repaired,
  count(*) FILTER (WHERE rr.outcome = 'NOT_REPAIRED')::int AS not_repaired,
  count(*) FILTER (WHERE rr.status = 'CANCELLED')::int AS cancelled,
  count(*) FILTER (WHERE ${OVERDUE})::int AS overdue,
  ${avgHours('rr.reported_at', 'rr.completed_at')} AS avg_hours`;

const workloadColumns = () => [
  col('requests', 'ใบแจ้งซ่อม', 'Requests', 'int', 8, true),
  col('active', 'ค้างอยู่', 'Active', 'int', 7, true),
  col('completed', 'ซ่อมเสร็จ', 'Completed', 'int', 7, true),
  col('repaired', 'ซ่อมได้', 'Repaired', 'int', 7, true),
  col('not_repaired', 'ซ่อมไม่ได้', 'Not repaired', 'int', 7, true),
  col('cancelled', 'ยกเลิก', 'Cancelled', 'int', 7, true),
  col('overdue', 'เกินกำหนด', 'Overdue', 'int', 7, true),
  col('avg_hours', 'เวลาซ่อมเฉลี่ย (ชม.)', 'Avg hours', 'qty', 9),
];

const repairByTechnician: ReportDefinition = {
  key: 'repair-by-technician',
  group: 'REPAIR',
  requires: 'repair.read',
  th: 'รายงานงานซ่อมรายช่าง',
  en: 'Repairs by technician',
  descriptionTh: 'ต่อช่าง: งานที่ได้รับ ค้างอยู่ ซ่อมเสร็จ ซ่อมได้/ไม่ได้ เกินกำหนด และเวลาซ่อมเฉลี่ย (ตามวันที่แจ้ง)',
  descriptionEn: 'Per technician: assigned, active, completed, repaired / not repaired, overdue and average repair time',
  filters: ['dateFrom', 'dateTo', 'warehouseId', 'technicianId', 'priority', 'problemType'],
  landscape: true,
  columns: () => [
    col('employee_code', 'รหัสพนักงาน', 'Employee no.', 'code', 10),
    col('technician_name', 'ช่าง', 'Technician', 'text', 18),
    ...workloadColumns(),
  ],
  build(ctx) {
    const params = new SqlParams();
    const where = repairWhere(ctx, params);
    where.push('rr.assigned_technician_id IS NOT NULL');
    return {
      sql: `SELECT tc.employee_code::text AS employee_code, ${person('tc', ctx)} AS technician_name, ${WORKLOAD}, tc.id AS technician_id
            ${REPAIR_FROM}
            ${where.sql}
            GROUP BY tc.id`,
      params: params.values,
      orderBy: 'r.requests DESC, r.technician_name, r.technician_id',
    };
  },
};

const repairByDepartment: ReportDefinition = {
  key: 'repair-by-department',
  group: 'REPAIR',
  requires: 'repair.read',
  th: 'รายงานงานซ่อมรายแผนก',
  en: 'Repairs by department',
  descriptionTh: 'ต่อแผนกของผู้แจ้ง: จำนวนใบแจ้งซ่อม ค้างอยู่ ซ่อมเสร็จ เกินกำหนด และเวลาซ่อมเฉลี่ย (ตามวันที่แจ้ง)',
  descriptionEn: "Per reporter's department: requests, active, completed, overdue and average repair time (by report date)",
  filters: ['dateFrom', 'dateTo', 'warehouseId', 'departmentId', 'priority', 'problemType'],
  landscape: true,
  columns: () => [
    col('department_code', 'รหัสแผนก', 'Code', 'code', 9),
    col('department_name', 'แผนก', 'Department', 'text', 18),
    ...workloadColumns(),
  ],
  build(ctx) {
    const params = new SqlParams();
    const where = repairWhere(ctx, params);
    return {
      sql: `SELECT d.code::text AS department_code, ${localName('d', ctx.locale)} AS department_name, ${WORKLOAD}, d.id AS department_id
            ${REPAIR_FROM}
            ${where.sql}
            GROUP BY d.id`,
      params: params.values,
      orderBy: 'r.requests DESC, r.department_code NULLS LAST, r.department_id',
    };
  },
};

const frequentRepairs: ReportDefinition = {
  key: 'frequent-repairs',
  group: 'REPAIR',
  requires: 'repair.read',
  th: 'รายงานครุภัณฑ์ที่ซ่อมบ่อย',
  en: 'Frequently repaired assets',
  descriptionTh: 'ครุภัณฑ์เรียงตามจำนวนครั้งที่แจ้งซ่อม (ไม่นับใบที่ยกเลิก) พร้อมผลซ่อมและการแจ้งล่าสุด',
  descriptionEn: 'Assets by number of repair requests (cancelled ones excluded) with outcomes and the latest report',
  filters: ['dateFrom', 'dateTo', 'warehouseId', 'problemType', 'search'],
  landscape: true,
  columns: () => [
    col('asset_code', 'รหัสครุภัณฑ์', 'Asset', 'code', 12),
    col('serial_number', 'Serial', 'Serial', 'code', 11),
    col('product_name', 'สินค้า', 'Product', 'text', 20),
    col('warehouse_code', 'คลัง', 'Warehouse', 'code', 9),
    col('asset_status', 'สถานะปัจจุบัน', 'Status', 'code', 10),
    col('requests', 'จำนวนครั้ง', 'Requests', 'int', 8, true),
    col('repaired', 'ซ่อมได้', 'Repaired', 'int', 7, true),
    col('not_repaired', 'ซ่อมไม่ได้', 'Not repaired', 'int', 7, true),
    col('active', 'ค้างอยู่', 'Active', 'int', 7, true),
    col('last_reported', 'แจ้งล่าสุด', 'Last reported', 'datetime', 12),
  ],
  build(ctx) {
    const params = new SqlParams();
    const where = repairWhere(ctx, params);
    where.push(`rr.status <> 'CANCELLED'`);
    return {
      sql: `SELECT a.asset_code::text AS asset_code, a.serial_number, ${localName('p', ctx.locale)} AS product_name,
                   (SELECT code::text FROM warehouses WHERE id = a.warehouse_id) AS warehouse_code, a.status::text AS asset_status,
                   count(*)::int AS requests, count(*) FILTER (WHERE rr.outcome = 'REPAIRED')::int AS repaired,
                   count(*) FILTER (WHERE rr.outcome = 'NOT_REPAIRED')::int AS not_repaired,
                   count(*) FILTER (WHERE rr.status IN ${ACTIVE})::int AS active, max(rr.reported_at) AS last_reported, a.id AS asset_id
            ${REPAIR_FROM}
            ${where.sql}
            GROUP BY a.id, p.id`,
      params: params.values,
      orderBy: 'r.requests DESC, r.last_reported DESC, r.asset_code, r.asset_id',
    };
  },
};

const repairDuration: ReportDefinition = {
  key: 'repair-duration',
  group: 'REPAIR',
  requires: 'repair.read',
  th: 'รายงานระยะเวลาซ่อมเฉลี่ย',
  en: 'Average repair duration',
  descriptionTh: 'งานที่ซ่อมเสร็จตามวันที่เสร็จ แยกตามประเภทปัญหาและความเร่งด่วน: เวลารับงาน/ซ่อมเฉลี่ย ต่ำสุด สูงสุด และ % ที่เสร็จทันกำหนด',
  descriptionEn: 'Completed repairs by completion date, per problem type and priority: average response and repair time, min, max and % on time',
  filters: ['dateFrom', 'dateTo', 'warehouseId', 'problemType', 'priority', 'technicianId'],
  landscape: true,
  columns: () => [
    col('problem_type', 'ประเภทปัญหา', 'Problem', 'code', 12),
    col('priority', 'ความเร่งด่วน', 'Priority', 'code', 9),
    col('completed', 'ซ่อมเสร็จ', 'Completed', 'int', 8, true),
    col('avg_response_hours', 'รับงานเฉลี่ย (ชม.)', 'Avg response h', 'qty', 9),
    col('avg_hours', 'ซ่อมเฉลี่ย (ชม.)', 'Avg repair h', 'qty', 9),
    col('min_hours', 'เร็วสุด (ชม.)', 'Min h', 'qty', 8),
    col('max_hours', 'ช้าสุด (ชม.)', 'Max h', 'qty', 8),
    col('on_time', 'ทันกำหนด', 'On time', 'int', 8, true),
    col('on_time_pct', '% ทันกำหนด', 'On time %', 'percent', 8),
  ],
  build(ctx) {
    const params = new SqlParams();
    const where = repairWhere(ctx, params, 'rr.completed_at');
    where.push('rr.completed_at IS NOT NULL');
    return {
      sql: `SELECT rr.problem_type::text AS problem_type, rr.priority::text AS priority, count(*)::int AS completed,
                   ${avgHours('rr.reported_at', 'rr.received_at')} AS avg_response_hours, ${avgHours('rr.reported_at', 'rr.completed_at')} AS avg_hours,
                   trim_scale(min(${hours('rr.reported_at', 'rr.completed_at')}))::text AS min_hours,
                   trim_scale(max(${hours('rr.reported_at', 'rr.completed_at')}))::text AS max_hours,
                   count(*) FILTER (WHERE rr.completed_at <= rr.due_at)::int AS on_time,
                   round(count(*) FILTER (WHERE rr.completed_at <= rr.due_at) * 100.0 / count(*), 1)::text AS on_time_pct,
                   array_position(ARRAY['URGENT', 'HIGH', 'NORMAL', 'LOW'], rr.priority::text) AS priority_rank
            ${REPAIR_FROM}
            ${where.sql}
            GROUP BY rr.problem_type, rr.priority`,
      params: params.values,
      orderBy: 'r.problem_type, r.priority_rank',
    };
  },
};

const overdueRepairs: ReportDefinition = {
  key: 'overdue-repairs',
  group: 'REPAIR',
  requires: 'repair.read',
  th: 'รายงานงานซ่อมเกินกำหนด',
  en: 'Overdue repairs',
  descriptionTh: 'ใบแจ้งซ่อมที่ยังไม่เสร็จและเลยกำหนดเสร็จแล้ว ณ ขณะนี้ เรียงจากเกินกำหนดนานที่สุด',
  descriptionEn: 'Active repair requests past their due time right now, longest overdue first',
  filters: ['warehouseId', 'priority', 'problemType', 'technicianId', 'search'],
  landscape: true,
  columns: () => [
    col('repair_no', 'เลขที่ใบแจ้งซ่อม', 'Request', 'code', 13),
    col('reported_at', 'วันที่แจ้ง', 'Reported', 'datetime', 12),
    col('due_at', 'กำหนดเสร็จ', 'Due', 'datetime', 12),
    col('hours_overdue', 'เกินกำหนด (ชม.)', 'Hours overdue', 'qty', 9),
    col('asset_code', 'รหัสครุภัณฑ์', 'Asset', 'code', 12),
    col('product_name', 'สินค้า', 'Product', 'text', 16),
    col('warehouse_code', 'คลัง', 'Warehouse', 'code', 8),
    col('priority', 'ความเร่งด่วน', 'Priority', 'code', 8),
    col('status', 'สถานะ', 'Status', 'code', 11),
    col('technician_name', 'ช่าง', 'Technician', 'text', 13),
    col('reporter_name', 'ผู้แจ้ง', 'Reporter', 'text', 13),
  ],
  build(ctx) {
    const params = new SqlParams();
    const where = repairWhere(ctx, params);
    where.push(OVERDUE);
    return {
      sql: `SELECT rr.repair_no::text AS repair_no, rr.reported_at, rr.due_at, trim_scale(${hours('rr.due_at', 'now()')})::text AS hours_overdue,
                   a.asset_code::text AS asset_code, ${localName('p', ctx.locale)} AS product_name, w.code::text AS warehouse_code,
                   rr.priority::text AS priority, rr.status::text AS status, ${person('tc', ctx)} AS technician_name,
                   ${person('rp', ctx)} AS reporter_name, rr.id AS repair_id
            ${REPAIR_FROM}
            ${where.sql}`,
      params: params.values,
      orderBy: 'r.due_at, r.repair_no',
    };
  },
};

/**
 * Spec report 14 / business rule 12 (Phase 6): spare parts issued for repairs from stock, per issued line and lot,
 * with what came back and what was used. Scope and date range follow the issue document (posted, Bangkok day);
 * a reversed issue counts as nothing used.
 */
const repairParts: ReportDefinition = {
  key: 'repair-parts',
  group: 'REPAIR',
  requires: 'repair.read',
  th: 'รายงานการใช้อะไหล่',
  en: 'Spare parts usage',
  descriptionTh: 'อะไหล่ที่เบิกจากคลังให้งานซ่อม แยกตามบรรทัดและ Lot: จำนวนเบิก คืน และใช้จริง (ตามวันที่บันทึกเอกสารเบิก)',
  descriptionEn: 'Spare parts issued from stock for repairs, per line and lot: issued, returned and used (by issue posting date)',
  filters: ['dateFrom', 'dateTo', 'warehouseId', 'categoryId', 'productId', 'lotId', 'technicianId', 'search'],
  landscape: true,
  columns: () => [
    col('posted_at', 'วันที่เบิก', 'Issued', 'datetime', 12),
    col('transaction_no', 'เอกสารเบิก', 'Issue no.', 'code', 13),
    col('repair_no', 'เลขที่งานซ่อม', 'Repair no.', 'code', 13),
    col('asset_code', 'ครุภัณฑ์', 'Asset', 'code', 12),
    col('sku', 'รหัสอะไหล่', 'Part SKU', 'code', 11),
    col('product_name', 'อะไหล่', 'Part', 'text', 18),
    col('lot_no', 'Lot', 'Lot', 'code', 11),
    col('technician_name', 'ช่าง/ผู้เบิก', 'Technician', 'text', 13),
    col('issued', 'เบิก', 'Issued', 'qty', 7, true),
    col('returned', 'คืน', 'Returned', 'qty', 7, true),
    col('used', 'ใช้จริง', 'Used', 'qty', 7, true),
    col('unit', 'หน่วย', 'Unit', 'code', 6),
  ],
  build(ctx) {
    const f = ctx.filters;
    const params = new SqlParams();
    const where = new Conditions(params);
    where.push(`t.transaction_type = 'STOCK_OUT'`);
    where.push(`t.status IN ('POSTED', 'REVERSED')`);
    where.push('t.repair_id IS NOT NULL');
    where.push(warehouseCondition(ctx.scope, 't.warehouse_id', params));
    dateRange(where, f, 't.posted_at', 'timestamp');
    where.add(f.productId, (p) => `p.id = ${p}`);
    where.add(f.categoryId, (p) => `p.category_id IN ${categorySubtree(p)}`);
    where.add(f.lotId, (p) => `il.lot_id = ${p}`);
    where.add(f.technicianId, (p) => `t.requester_id = ${p}`);
    if (f.search?.trim()) {
      where.add(
        likePattern(f.search),
        (p) => `(t.transaction_no ILIKE ${p} OR rr.repair_no ILIKE ${p} OR a.asset_code ILIKE ${p} OR p.sku ILIKE ${p}
                 OR p.name ILIKE ${p} OR p.name_th ILIKE ${p} OR lt.lot_no ILIKE ${p})`,
      );
    }
    return {
      sql: `SELECT t.posted_at, t.transaction_no::text AS transaction_no, rr.repair_no::text AS repair_no, a.asset_code::text AS asset_code,
                   p.sku::text AS sku, ${localName('p', ctx.locale)} AS product_name, lt.lot_no::text AS lot_no,
                   ${person('tq', ctx)} AS technician_name,
                   trim_scale(i.quantity)::text AS issued, trim_scale(i.returned_quantity)::text AS returned,
                   trim_scale(CASE WHEN t.status = 'POSTED' THEN i.quantity - i.returned_quantity ELSE 0 END)::text AS used,
                   u.code::text AS unit, i.line_no, t.id AS transaction_id
              FROM stock_transactions t
              JOIN stock_transaction_items i ON i.transaction_id = t.id
              JOIN repair_requests rr ON rr.id = t.repair_id
              JOIN assets a ON a.id = rr.asset_id
              JOIN products p ON p.id = i.product_id
              JOIN units u ON u.id = p.unit_id
              LEFT JOIN users tq ON tq.id = t.requester_id
              ${ITEM_LOT_JOIN}
              ${where.sql}`,
      params: params.values,
      orderBy: 'r.posted_at, r.transaction_no, r.line_no, r.transaction_id',
    };
  },
};

export const REPAIR_REPORTS = {
  'repair-requests': repairRequests,
  'repair-status': repairStatus,
  'repair-history': repairHistory,
  'repair-by-technician': repairByTechnician,
  'repair-by-department': repairByDepartment,
  'frequent-repairs': frequentRepairs,
  'repair-duration': repairDuration,
  'overdue-repairs': overdueRepairs,
  'repair-parts': repairParts,
} as const;
