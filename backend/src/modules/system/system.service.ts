// File: backend/src/modules/system/system.service.ts
// Audit log viewer (read-only: audit_logs is append-only in the database) and system settings.
import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { Page, toPage } from '../../common/dto/pagination.dto';
import { AppException } from '../../common/errors/app-exception';
import { assertVersion, versionSql } from '../../common/http/etag';
import { buildOrderBy, likePattern } from '../../common/pagination/sort';
import { DatabaseService } from '../../database/database.service';
import { AuditFacetsDto, AuditLogDto, ListAuditLogsQueryDto, SystemSettingDto } from './dto/system.dto';
import { isEditableSetting, settingValueError } from './setting-rules';

interface AuditRow {
  id: string;
  occurred_at: Date;
  actor_id: string | null;
  actor_email: string | null;
  actor_name: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  warehouse_id: string | null;
  warehouse_code: string | null;
  old_values: Record<string, unknown> | null;
  new_values: Record<string, unknown> | null;
  ip_address: string | null;
  user_agent: string | null;
  request_id: string | null;
}

interface SettingRow {
  key: string;
  value: unknown;
  value_type: string;
  description: string | null;
  is_public: boolean;
  updated_at: Date;
  updated_by_name: string | null;
  version: string;
}

const AUDIT_SORTS = { occurredAt: 'a.occurred_at' };
const LOCAL_DAY = `(a.occurred_at AT TIME ZONE 'Asia/Bangkok')::date`;

const SETTING_SELECT = `
  SELECT s.key::text AS key, s.value, s.value_type, s.description, s.is_public, s.updated_at,
         u.full_name AS updated_by_name, ${versionSql('s.updated_at')} AS version
    FROM system_settings s LEFT JOIN users u ON u.id = s.updated_by`;

const toAuditDto = (r: AuditRow): AuditLogDto => ({
  id: r.id,
  occurredAt: r.occurred_at.toISOString(),
  actorId: r.actor_id,
  actorEmail: r.actor_email,
  actorName: r.actor_name,
  action: r.action,
  entityType: r.entity_type,
  entityId: r.entity_id,
  warehouseId: r.warehouse_id,
  warehouseCode: r.warehouse_code,
  oldValues: r.old_values,
  newValues: r.new_values,
  ipAddress: r.ip_address,
  userAgent: r.user_agent,
  requestId: r.request_id,
});

const toSettingDto = (r: SettingRow): SystemSettingDto => ({
  key: r.key,
  value: r.value,
  valueType: r.value_type,
  description: r.description,
  isPublic: r.is_public,
  editable: isEditableSetting(r.key),
  updatedAt: r.updated_at.toISOString(),
  updatedByName: r.updated_by_name,
  version: r.version,
});

@Injectable()
export class SystemService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  async auditLogs(query: ListAuditLogsQueryDto): Promise<Page<AuditLogDto>> {
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: (p: string) => string, value: unknown) => {
      params.push(value);
      where.push(sql(`$${params.length}`));
    };
    if (query.action) {
      if (query.action.endsWith('.')) add((p) => `a.action LIKE ${p}`, `${query.action.replace(/_/g, '\\_')}%`);
      else add((p) => `a.action = ${p}`, query.action);
    }
    if (query.entityType) add((p) => `a.entity_type = ${p}`, query.entityType);
    if (query.entityId) add((p) => `a.entity_id = ${p}`, query.entityId);
    if (query.actorId) add((p) => `a.actor_id = ${p}`, query.actorId);
    if (query.from) add((p) => `${LOCAL_DAY} >= ${p}::date`, query.from);
    if (query.to) add((p) => `${LOCAL_DAY} <= ${p}::date`, query.to);
    if (query.search?.trim()) {
      add((p) => `(a.actor_email ILIKE ${p} OR a.action ILIKE ${p} OR u.full_name ILIKE ${p} OR a.request_id ILIKE ${p})`, likePattern(query.search));
    }
    if (query.from && query.to && query.from > query.to) {
      throw new AppException('VALIDATION_ERROR', { details: [{ field: 'to', messages: ['to must not be before from'] }] });
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const fromSql = `FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id LEFT JOIN warehouses w ON w.id = a.warehouse_id ${whereSql}`;
    const orderBy = buildOrderBy(query.sort, AUDIT_SORTS, 'occurredAt:desc', 'a.id DESC');
    const [{ rows: count }, { rows }] = await Promise.all([
      this.db.query<{ total: number }>(`SELECT count(*)::int AS total ${fromSql}`, params),
      this.db.query<AuditRow>(
        `SELECT a.id, a.occurred_at, a.actor_id, a.actor_email::text AS actor_email, u.full_name AS actor_name, a.action, a.entity_type,
                a.entity_id, a.warehouse_id, w.code::text AS warehouse_code, a.old_values, a.new_values,
                host(a.ip_address) AS ip_address, left(a.user_agent, 300) AS user_agent, a.request_id
           ${fromSql}
          ORDER BY ${orderBy}
          LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, query.pageSize, (query.page - 1) * query.pageSize],
      ),
    ]);
    return toPage(rows.map(toAuditDto), count[0].total, query);
  }

  /** Distinct actions and entity types, for the filter dropdowns. */
  async auditFacets(): Promise<AuditFacetsDto> {
    const [{ rows: actions }, { rows: types }] = await Promise.all([
      this.db.query<{ v: string }>('SELECT DISTINCT action AS v FROM audit_logs ORDER BY 1'),
      this.db.query<{ v: string }>('SELECT DISTINCT entity_type AS v FROM audit_logs ORDER BY 1'),
    ]);
    return { actions: actions.map((r) => r.v), entityTypes: types.map((r) => r.v) };
  }

  async settings(): Promise<SystemSettingDto[]> {
    const { rows } = await this.db.query<SettingRow>(`${SETTING_SELECT} ORDER BY s.key`);
    return rows.map(toSettingDto);
  }

  async setting(key: string): Promise<SystemSettingDto> {
    const { rows } = await this.db.query<SettingRow>(`${SETTING_SELECT} WHERE s.key = $1`, [key]);
    if (!rows[0]) throw new AppException('NOT_FOUND', { details: { entity: 'setting', key } });
    return toSettingDto(rows[0]);
  }

  async updateSetting(key: string, value: unknown, actorId: string, ifMatch?: string): Promise<SystemSettingDto> {
    await this.db.withTransaction(async (client) => {
      const { rows } = await client.query<SettingRow>(`${SETTING_SELECT} WHERE s.key = $1 FOR UPDATE OF s`, [key]);
      const current = rows[0];
      if (!current) throw new AppException('NOT_FOUND', { details: { entity: 'setting', key } });
      assertVersion(ifMatch, current.version);
      if (!isEditableSetting(key)) throw new AppException('SETTING_READ_ONLY', { details: { key } });
      const error = settingValueError(key, value);
      if (error) throw new AppException('VALIDATION_ERROR', { details: [{ field: 'value', messages: [`${key} ${error}`] }] });
      if (JSON.stringify(current.value) === JSON.stringify(value)) return;
      await client.query('UPDATE system_settings SET value = $2::jsonb, updated_by = $3 WHERE key = $1', [key, JSON.stringify(value), actorId]);
      await this.audit.record(
        { action: 'SETTING.UPDATE', entityType: 'system_settings', oldValues: { key, value: current.value }, newValues: { key, value }, actorId },
        client,
      );
    });
    return this.setting(key);
  }
}
