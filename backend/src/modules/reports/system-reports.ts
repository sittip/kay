// File: backend/src/modules/reports/system-reports.ts
// System reports (ASSET HUB Phase 6, spec report 15): the audit log. Needs audit.read besides report.read,
// like the audit log viewer (GET /audit-logs), which is not limited by warehouse; the warehouse filter narrows
// to the entries recorded for that warehouse. Old / new values are left out (they can be large and are shown
// per entry in the viewer); the report lists who did what, when, on what and from where.
import { likePattern } from '../../common/pagination/sort';
import { col, Conditions, dateRange, type ReportDefinition } from './report-kit';
import { localName, SqlParams } from './report-scope';

const auditLogs: ReportDefinition = {
  key: 'audit-logs',
  group: 'SYSTEM',
  requires: 'audit.read',
  th: 'รายงาน Audit Log',
  en: 'Audit log',
  descriptionTh: 'การดำเนินการสำคัญทั้งหมด: ผู้ทำ การกระทำ ข้อมูลที่เปลี่ยน คลัง เวลา IP และ request id (ไม่แสดงค่าก่อน/หลัง)',
  descriptionEn: 'Every recorded action: actor, action, entity, warehouse, time, IP and request id (old / new values not included)',
  filters: ['dateFrom', 'dateTo', 'warehouseId', 'employeeId', 'search'],
  landscape: true,
  columns: () => [
    col('occurred_at', 'วันเวลา', 'When', 'datetime', 12),
    col('actor_name', 'ผู้ดำเนินการ', 'Actor', 'text', 15),
    col('actor_email', 'อีเมล', 'Email', 'text', 16),
    col('action', 'การกระทำ', 'Action', 'code', 16),
    col('entity_type', 'ประเภทข้อมูล', 'Entity', 'code', 12),
    col('entity_id', 'รหัสข้อมูล', 'Entity id', 'code', 22),
    col('warehouse_code', 'คลัง', 'Warehouse', 'code', 9),
    col('ip_address', 'IP', 'IP', 'code', 10),
    col('request_id', 'Request id', 'Request id', 'code', 22),
  ],
  build(ctx) {
    const f = ctx.filters;
    const params = new SqlParams();
    const where = new Conditions(params);
    dateRange(where, f, 'al.occurred_at', 'timestamp');
    where.add(f.warehouseId, (p) => `al.warehouse_id = ${p}`);
    where.add(f.employeeId, (p) => `al.actor_id = ${p}`);
    if (f.search?.trim()) {
      where.add(
        likePattern(f.search),
        (p) => `(al.action ILIKE ${p} OR al.entity_type ILIKE ${p} OR al.actor_email::text ILIKE ${p} OR u.full_name ILIKE ${p}
                 OR al.entity_id::text ILIKE ${p} OR al.request_id ILIKE ${p})`,
      );
    }
    return {
      sql: `SELECT al.occurred_at, ${localName('u', ctx.locale, 'full_name_th', 'full_name')} AS actor_name, al.actor_email::text AS actor_email,
                   al.action, al.entity_type, al.entity_id::text AS entity_id, w.code::text AS warehouse_code,
                   host(al.ip_address) AS ip_address, al.request_id, al.id AS audit_id
              FROM audit_logs al
              LEFT JOIN users u ON u.id = al.actor_id
              LEFT JOIN warehouses w ON w.id = al.warehouse_id
              ${where.sql}`,
      params: params.values,
      orderBy: 'r.occurred_at DESC, r.audit_id',
    };
  },
};

export const SYSTEM_REPORTS = { 'audit-logs': auditLogs } as const;
