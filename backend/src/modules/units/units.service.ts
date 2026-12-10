// File: backend/src/modules/units/units.service.ts
import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import type { AuthUser } from '../../common/auth/auth-user';
import { applyChanges, auditValues, changeOf, collectChanges } from '../../common/crud/changes';
import { AppException } from '../../common/errors/app-exception';
import { assertVersion, versionSql } from '../../common/http/etag';
import { likePattern } from '../../common/pagination/sort';
import { DatabaseService, TxClient } from '../../database/database.service';
import { fieldError, notFound } from '../master-data/shared';
import { CreateUnitDto, ListUnitsQueryDto, UnitDto, UpdateUnitDto } from './dto/unit.dto';

interface UnitRow {
  id: string;
  code: string;
  name: string;
  name_th: string | null;
  allow_decimal: boolean;
  is_active: boolean;
  product_count: number;
  created_at: Date;
  updated_at: Date;
  version: string;
}

const SELECT = `
  SELECT u.id, u.code::text AS code, u.name, u.name_th, u.allow_decimal, u.is_active,
         (SELECT count(*)::int FROM products p WHERE p.unit_id = u.id) AS product_count,
         u.created_at, u.updated_at, ${versionSql('u.updated_at')} AS version
    FROM units u`;

const UPDATABLE = [
  ['code', 'code'],
  ['name', 'name'],
  ['nameTh', 'name_th'],
  ['allowDecimal', 'allow_decimal'],
] as const;

function toDto(r: UnitRow): UnitDto {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    nameTh: r.name_th,
    allowDecimal: r.allow_decimal,
    isActive: r.is_active,
    productCount: r.product_count,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
    version: r.version,
  };
}

@Injectable()
export class UnitsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  async list(query: ListUnitsQueryDto): Promise<UnitDto[]> {
    const search = query.search?.trim() ? likePattern(query.search) : null;
    const { rows } = await this.db.query<UnitRow>(
      `${SELECT}
        WHERE ($1::boolean OR u.is_active)
          AND ($2::text IS NULL OR u.code ILIKE $2 OR u.name ILIKE $2 OR u.name_th ILIKE $2)
        ORDER BY u.code`,
      [query.includeInactive ?? false, search],
    );
    return rows.map(toDto);
  }

  async findOne(id: string, client?: TxClient): Promise<UnitDto> {
    const sql = `${SELECT} WHERE u.id = $1`;
    const { rows } = client ? await client.query<UnitRow>(sql, [id]) : await this.db.query<UnitRow>(sql, [id]);
    if (!rows[0]) throw notFound('unit', id);
    return toDto(rows[0]);
  }

  async create(actor: AuthUser, dto: CreateUnitDto): Promise<UnitDto> {
    return this.db.withTransaction(async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO units (code, name, name_th, allow_decimal) VALUES ($1, $2, $3, $4) RETURNING id`,
        [dto.code, dto.name, dto.nameTh ?? null, dto.allowDecimal ?? false],
      );
      await this.audit.record({ action: 'UNIT.CREATE', entityType: 'units', entityId: rows[0].id, newValues: dto, actorId: actor.id }, client);
      return this.findOne(rows[0].id, client);
    });
  }

  async update(actor: AuthUser, id: string, dto: UpdateUnitDto, ifMatch?: string): Promise<UnitDto> {
    return this.db.withTransaction(async (client) => {
      const current = await this.lock(client, id);
      assertVersion(ifMatch, current.version);
      if (dto.code === null) throw fieldError('code', 'code must not be empty');
      if (dto.name === null) throw fieldError('name', 'name must not be empty');
      if (dto.allowDecimal === null) throw fieldError('allowDecimal', 'allowDecimal must be a boolean');
      const changes = collectChanges(dto, current as unknown as Record<string, unknown>, UPDATABLE);
      if (changes.length === 0) return toDto(current);
      if (changeOf(changes, 'allowDecimal')?.after === false) await this.assertNoFractions(client, id);
      await applyChanges(client, 'units', id, changes);
      await this.audit.record({ action: 'UNIT.UPDATE', entityType: 'units', entityId: id, ...auditValues(changes), actorId: actor.id }, client);
      return this.findOne(id, client);
    });
  }

  async setActive(actor: AuthUser, id: string, isActive: boolean, ifMatch?: string): Promise<UnitDto> {
    return this.db.withTransaction(async (client) => {
      const current = await this.lock(client, id);
      assertVersion(ifMatch, current.version);
      if (current.is_active === isActive) return toDto(current);
      if (!isActive) {
        const { rows } = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM products WHERE unit_id = $1 AND is_active`, [id]);
        if (rows[0].n > 0) throw new AppException('IN_USE', { details: { reason: 'ACTIVE_PRODUCTS', count: rows[0].n } });
      }
      await client.query(`UPDATE units SET is_active = $2 WHERE id = $1`, [id, isActive]);
      await this.audit.record(
        {
          action: isActive ? 'UNIT.ACTIVATE' : 'UNIT.DEACTIVATE',
          entityType: 'units',
          entityId: id,
          oldValues: { isActive: current.is_active },
          newValues: { isActive },
          actorId: actor.id,
        },
        client,
      );
      return this.findOne(id, client);
    });
  }

  /** A unit may stop allowing decimals only while no product of that unit holds a fractional quantity. */
  private async assertNoFractions(client: TxClient, id: string): Promise<void> {
    const { rows } = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n
         FROM products p
        WHERE p.unit_id = $1
          AND (p.min_stock % 1 <> 0 OR COALESCE(p.max_stock, 0) % 1 <> 0 OR COALESCE(p.reorder_point, 0) % 1 <> 0
               OR EXISTS (SELECT 1 FROM stock_balances b WHERE b.product_id = p.id AND b.quantity % 1 <> 0)
               OR EXISTS (SELECT 1 FROM stock_ledger l WHERE l.product_id = p.id AND l.quantity % 1 <> 0))`,
      [id],
    );
    if (rows[0].n > 0) throw new AppException('IN_USE', { details: { reason: 'FRACTIONAL_QUANTITIES', count: rows[0].n } });
  }

  private async lock(client: TxClient, id: string): Promise<UnitRow> {
    const { rows } = await client.query<UnitRow>(`${SELECT} WHERE u.id = $1 FOR UPDATE OF u`, [id]);
    if (!rows[0]) throw notFound('unit', id);
    return rows[0];
  }
}
