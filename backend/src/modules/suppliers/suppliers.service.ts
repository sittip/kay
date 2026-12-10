// File: backend/src/modules/suppliers/suppliers.service.ts
import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import type { AuthUser } from '../../common/auth/auth-user';
import { applyChanges, auditValues, collectChanges } from '../../common/crud/changes';
import { Page, toPage } from '../../common/dto/pagination.dto';
import { assertVersion, versionSql } from '../../common/http/etag';
import { buildOrderBy, likePattern } from '../../common/pagination/sort';
import { DatabaseService, TxClient } from '../../database/database.service';
import { fieldError, notFound } from '../master-data/shared';
import { CreateSupplierDto, ListSuppliersQueryDto, SupplierDto, UpdateSupplierDto } from './dto/supplier.dto';

interface SupplierRow {
  id: string;
  code: string;
  name: string;
  tax_id: string | null;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  payment_terms: string | null;
  is_active: boolean;
  product_count: number;
  created_at: Date;
  updated_at: Date;
  version: string;
}

const SELECT = `
  SELECT s.id, s.code::text AS code, s.name, s.tax_id, s.contact_name, s.phone, s.email::text AS email, s.address,
         s.payment_terms, s.is_active,
         (SELECT count(*)::int FROM products p WHERE p.default_supplier_id = s.id) AS product_count,
         s.created_at, s.updated_at, ${versionSql('s.updated_at')} AS version
    FROM suppliers s`;

const SORTABLE: Readonly<Record<string, string>> = {
  code: 's.code',
  name: 's.name',
  createdAt: 's.created_at',
  updatedAt: 's.updated_at',
};

const UPDATABLE = [
  ['code', 'code'],
  ['name', 'name'],
  ['taxId', 'tax_id'],
  ['contactName', 'contact_name'],
  ['phone', 'phone'],
  ['email', 'email'],
  ['address', 'address'],
  ['paymentTerms', 'payment_terms'],
] as const;

function toDto(r: SupplierRow): SupplierDto {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    taxId: r.tax_id,
    contactName: r.contact_name,
    phone: r.phone,
    email: r.email,
    address: r.address,
    paymentTerms: r.payment_terms,
    isActive: r.is_active,
    productCount: r.product_count,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
    version: r.version,
  };
}

@Injectable()
export class SuppliersService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  async list(query: ListSuppliersQueryDto): Promise<Page<SupplierDto>> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (query.search?.trim()) {
      params.push(likePattern(query.search));
      const p = `$${params.length}`;
      where.push(`(s.code ILIKE ${p} OR s.name ILIKE ${p} OR s.tax_id ILIKE ${p} OR s.contact_name ILIKE ${p} OR s.email ILIKE ${p})`);
    }
    if (query.isActive !== undefined) {
      params.push(query.isActive);
      where.push(`s.is_active = $${params.length}`);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const orderBy = buildOrderBy(query.sort, SORTABLE, 'code:asc', 's.id ASC');
    const [{ rows: count }, { rows }] = await Promise.all([
      this.db.query<{ total: number }>(`SELECT count(*)::int AS total FROM suppliers s ${whereSql}`, params),
      this.db.query<SupplierRow>(`${SELECT} ${whereSql} ORDER BY ${orderBy} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [
        ...params,
        query.pageSize,
        (query.page - 1) * query.pageSize,
      ]),
    ]);
    return toPage(rows.map(toDto), count[0].total, query);
  }

  async findOne(id: string, client?: TxClient): Promise<SupplierDto> {
    const sql = `${SELECT} WHERE s.id = $1`;
    const { rows } = client ? await client.query<SupplierRow>(sql, [id]) : await this.db.query<SupplierRow>(sql, [id]);
    if (!rows[0]) throw notFound('supplier', id);
    return toDto(rows[0]);
  }

  async create(actor: AuthUser, dto: CreateSupplierDto): Promise<SupplierDto> {
    return this.db.withTransaction(async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO suppliers (code, name, tax_id, contact_name, phone, email, address, payment_terms, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9) RETURNING id`,
        [
          dto.code,
          dto.name,
          dto.taxId ?? null,
          dto.contactName ?? null,
          dto.phone ?? null,
          dto.email ?? null,
          dto.address ?? null,
          dto.paymentTerms ?? null,
          actor.id,
        ],
      );
      await this.audit.record({ action: 'SUPPLIER.CREATE', entityType: 'suppliers', entityId: rows[0].id, newValues: dto, actorId: actor.id }, client);
      return this.findOne(rows[0].id, client);
    });
  }

  async update(actor: AuthUser, id: string, dto: UpdateSupplierDto, ifMatch?: string): Promise<SupplierDto> {
    return this.db.withTransaction(async (client) => {
      const current = await this.lock(client, id);
      assertVersion(ifMatch, current.version);
      if (dto.code === null) throw fieldError('code', 'code must not be empty');
      if (dto.name === null) throw fieldError('name', 'name must not be empty');
      const changes = collectChanges(dto, current as unknown as Record<string, unknown>, UPDATABLE);
      if (changes.length === 0) return toDto(current);
      await applyChanges(client, 'suppliers', id, changes, actor.id);
      await this.audit.record({ action: 'SUPPLIER.UPDATE', entityType: 'suppliers', entityId: id, ...auditValues(changes), actorId: actor.id }, client);
      return this.findOne(id, client);
    });
  }

  /** Deactivating a supplier is always allowed: products keep it as history, but new links require an active one. */
  async setActive(actor: AuthUser, id: string, isActive: boolean, ifMatch?: string): Promise<SupplierDto> {
    return this.db.withTransaction(async (client) => {
      const current = await this.lock(client, id);
      assertVersion(ifMatch, current.version);
      if (current.is_active === isActive) return toDto(current);
      await client.query(`UPDATE suppliers SET is_active = $2, updated_by = $3 WHERE id = $1`, [id, isActive, actor.id]);
      await this.audit.record(
        {
          action: isActive ? 'SUPPLIER.ACTIVATE' : 'SUPPLIER.DEACTIVATE',
          entityType: 'suppliers',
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

  private async lock(client: TxClient, id: string): Promise<SupplierRow> {
    const { rows } = await client.query<SupplierRow>(`${SELECT} WHERE s.id = $1 FOR UPDATE OF s`, [id]);
    if (!rows[0]) throw notFound('supplier', id);
    return rows[0];
  }
}
