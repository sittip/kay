// File: backend/src/modules/categories/categories.service.ts
import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import type { AuthUser } from '../../common/auth/auth-user';
import { applyChanges, auditValues, changeOf, collectChanges, hasChange } from '../../common/crud/changes';
import { AppException } from '../../common/errors/app-exception';
import { assertVersion, versionSql } from '../../common/http/etag';
import { likePattern } from '../../common/pagination/sort';
import { DatabaseService, TxClient } from '../../database/database.service';
import { assertActiveRef, fieldError, notFound } from '../master-data/shared';
import {
  CategoryDto,
  CategoryTreeNodeDto,
  CreateCategoryDto,
  ItemType,
  ListCategoriesQueryDto,
  UpdateCategoryDto,
} from './dto/category.dto';

interface CategoryRow {
  id: string;
  code: string;
  name: string;
  name_th: string | null;
  item_type: ItemType;
  parent_id: string | null;
  parent_code: string | null;
  description: string | null;
  is_active: boolean;
  product_count: number;
  child_count: number;
  created_at: Date;
  updated_at: Date;
  version: string;
}

const SELECT = `
  SELECT c.id, c.code::text AS code, c.name, c.name_th, c.item_type, c.parent_id, p.code::text AS parent_code,
         c.description, c.is_active,
         (SELECT count(*)::int FROM products x WHERE x.category_id = c.id) AS product_count,
         (SELECT count(*)::int FROM categories k WHERE k.parent_id = c.id) AS child_count,
         c.created_at, c.updated_at, ${versionSql('c.updated_at')} AS version
    FROM categories c
    LEFT JOIN categories p ON p.id = c.parent_id`;

const UPDATABLE = [
  ['code', 'code'],
  ['name', 'name'],
  ['nameTh', 'name_th'],
  ['itemType', 'item_type'],
  ['parentId', 'parent_id'],
  ['description', 'description'],
] as const;

function toDto(r: CategoryRow): CategoryDto {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    nameTh: r.name_th,
    itemType: r.item_type,
    parentId: r.parent_id,
    parentCode: r.parent_code,
    description: r.description,
    isActive: r.is_active,
    productCount: r.product_count,
    childCount: r.child_count,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
    version: r.version,
  };
}

/** Builds a forest from a flat list; nodes whose parent is filtered out become roots. Sorted by code. */
export function buildTree(items: CategoryDto[]): CategoryTreeNodeDto[] {
  const nodes = new Map<string, CategoryTreeNodeDto>(items.map((c) => [c.id, { ...c, children: [] }]));
  const roots: CategoryTreeNodeDto[] = [];
  for (const node of nodes.values()) {
    const parent = node.parentId ? nodes.get(node.parentId) : undefined;
    (parent ? parent.children : roots).push(node);
  }
  const sort = (list: CategoryTreeNodeDto[]) => {
    list.sort((a, b) => a.code.localeCompare(b.code));
    list.forEach((n) => sort(n.children));
  };
  sort(roots);
  return roots;
}

@Injectable()
export class CategoriesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  async list(query: ListCategoriesQueryDto): Promise<CategoryDto[]> {
    const search = query.search?.trim() ? likePattern(query.search) : null;
    const { rows } = await this.db.query<CategoryRow>(
      `${SELECT}
        WHERE ($1::boolean OR c.is_active)
          AND ($2::item_type IS NULL OR c.item_type = $2)
          AND ($3::text IS NULL OR c.code ILIKE $3 OR c.name ILIKE $3 OR c.name_th ILIKE $3)
        ORDER BY c.code`,
      [query.includeInactive ?? false, query.itemType ?? null, search],
    );
    return rows.map(toDto);
  }

  async tree(query: ListCategoriesQueryDto): Promise<CategoryTreeNodeDto[]> {
    // Search would cut branches; the tree is filtered only by active state and item type.
    return buildTree(await this.list({ includeInactive: query.includeInactive, itemType: query.itemType }));
  }

  async findOne(id: string, client?: TxClient): Promise<CategoryDto> {
    const sql = `${SELECT} WHERE c.id = $1`;
    const { rows } = client ? await client.query<CategoryRow>(sql, [id]) : await this.db.query<CategoryRow>(sql, [id]);
    if (!rows[0]) throw notFound('category', id);
    return toDto(rows[0]);
  }

  async create(actor: AuthUser, dto: CreateCategoryDto): Promise<CategoryDto> {
    return this.db.withTransaction(async (client) => {
      let itemType = dto.itemType;
      if (dto.parentId) {
        const parent = await assertActiveRef<{ id: string; item_type: ItemType }>(client, 'categories', dto.parentId, 'parentId', 'id, item_type');
        if (itemType && itemType !== parent.item_type) throw new AppException('CATEGORY_ITEM_TYPE_MISMATCH');
        itemType = parent.item_type;
      }
      if (!itemType) throw fieldError('itemType', 'itemType is required for a root category');
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO categories (code, name, name_th, item_type, parent_id, description) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [dto.code, dto.name, dto.nameTh ?? null, itemType, dto.parentId ?? null, dto.description ?? null],
      );
      await this.audit.record(
        { action: 'CATEGORY.CREATE', entityType: 'categories', entityId: rows[0].id, newValues: { ...dto, itemType }, actorId: actor.id },
        client,
      );
      return this.findOne(rows[0].id, client);
    });
  }

  async update(actor: AuthUser, id: string, dto: UpdateCategoryDto, ifMatch?: string): Promise<CategoryDto> {
    return this.db.withTransaction(async (client) => {
      const current = await this.lock(client, id);
      assertVersion(ifMatch, current.version);
      for (const field of ['code', 'name', 'itemType'] as const) {
        if (dto[field] === null) throw fieldError(field, `${field} must not be empty`);
      }
      const changes = collectChanges(dto, current as unknown as Record<string, unknown>, UPDATABLE);
      if (changes.length === 0) return toDto(current);

      const itemType = (changeOf(changes, 'itemType')?.after as ItemType | undefined) ?? current.item_type;
      if (hasChange(changes, 'itemType') && (current.product_count > 0 || current.child_count > 0)) {
        throw new AppException('IN_USE', {
          details: { reason: current.product_count > 0 ? 'HAS_PRODUCTS' : 'HAS_CHILDREN', field: 'itemType' },
        });
      }
      const parentId = hasChange(changes, 'parentId') ? (dto.parentId ?? null) : current.parent_id;
      if (parentId && (hasChange(changes, 'parentId') || hasChange(changes, 'itemType'))) {
        if (parentId === id) throw new AppException('CATEGORY_CYCLE');
        const parent = await assertActiveRef<{ id: string; item_type: ItemType }>(client, 'categories', parentId, 'parentId', 'id, item_type');
        if (parent.item_type !== itemType) throw new AppException('CATEGORY_ITEM_TYPE_MISMATCH');
      }
      await applyChanges(client, 'categories', id, changes); // trigger rejects cycles (CATEGORY_CYCLE)
      await this.audit.record(
        { action: 'CATEGORY.UPDATE', entityType: 'categories', entityId: id, ...auditValues(changes), actorId: actor.id },
        client,
      );
      return this.findOne(id, client);
    });
  }

  async setActive(actor: AuthUser, id: string, isActive: boolean, ifMatch?: string): Promise<CategoryDto> {
    return this.db.withTransaction(async (client) => {
      const current = await this.lock(client, id);
      assertVersion(ifMatch, current.version);
      if (current.is_active === isActive) return toDto(current);
      if (isActive) {
        if (current.parent_id) await assertActiveRef(client, 'categories', current.parent_id, 'parentId');
      } else {
        const { rows } = await client.query<{ children: number; products: number }>(
          `SELECT (SELECT count(*)::int FROM categories WHERE parent_id = $1 AND is_active) AS children,
                  (SELECT count(*)::int FROM products WHERE category_id = $1 AND is_active) AS products`,
          [id],
        );
        if (rows[0].children > 0) throw new AppException('IN_USE', { details: { reason: 'ACTIVE_CHILDREN', count: rows[0].children } });
        if (rows[0].products > 0) throw new AppException('IN_USE', { details: { reason: 'ACTIVE_PRODUCTS', count: rows[0].products } });
      }
      await client.query(`UPDATE categories SET is_active = $2 WHERE id = $1`, [id, isActive]);
      await this.audit.record(
        {
          action: isActive ? 'CATEGORY.ACTIVATE' : 'CATEGORY.DEACTIVATE',
          entityType: 'categories',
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

  private async lock(client: TxClient, id: string): Promise<CategoryRow> {
    const { rows } = await client.query<CategoryRow>(`${SELECT} WHERE c.id = $1 FOR UPDATE OF c`, [id]);
    if (!rows[0]) throw notFound('category', id);
    return rows[0];
  }
}
