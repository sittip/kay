// File: backend/src/modules/stock/stock-documents.service.ts
// Stock-in (receipts) and stock-out (issues) documents: validation, posting through the Stock
// Engine, asset side effects, document list and detail.
import { Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import { AuditService } from '../../common/audit/audit.service';
import { accessibleWarehouseIds, AuthUser, canAccessWarehouse, hasPermission } from '../../common/auth/auth-user';
import { Page, toPage } from '../../common/dto/pagination.dto';
import { AppException } from '../../common/errors/app-exception';
import { buildOrderBy, likePattern } from '../../common/pagination/sort';
import { DatabaseService, TxClient } from '../../database/database.service';
import { assertActiveRef, fieldError, iso, notFound } from '../master-data/shared';
import { Balance } from './costing';
import {
  CreateStockInDto,
  CreateStockOutDto,
  ListStockTransactionsQueryDto,
  RequesterDto,
  StockTransactionDetailDto,
  StockTransactionDto,
  StockTransactionItemDto,
  StockWarningDto,
} from './dto/stock-document.dto';
import { StockAttachmentsService } from './stock-attachments.service';
import { balanceKey, EngineLine, StockEngine } from './stock-engine.service';
import { isDocumentDateAllowed, loadStockSettings, requestHash, StockSettings } from './stock-rules';

export interface CreateResult {
  document: StockTransactionDetailDto;
  replayed: boolean;
}

interface ProductRow {
  id: string;
  sku: string;
  is_active: boolean;
  tracking_type: 'QUANTITY' | 'SERIALIZED';
  unit_id: string;
  allow_decimal: boolean;
}

interface LocationRow {
  id: string;
  warehouse_id: string;
  level: string;
  is_active: boolean;
  full_code: string;
  capacity: string | null;
  capacity_unit_id: string | null;
}

interface ValidationIssue {
  field: string;
  messages: string[];
}

const TODAY_SQL = `SELECT to_char((now() AT TIME ZONE 'Asia/Bangkok')::date, 'YYYY-MM-DD') AS today`;

const LIST_SELECT = `
  SELECT t.id, t.transaction_no, t.transaction_type, t.status, to_char(t.transaction_date, 'YYYY-MM-DD') AS transaction_date,
         t.warehouse_id, w.code::text AS warehouse_code, w.name AS warehouse_name, w.name_th AS warehouse_name_th,
         t.supplier_id, s.code::text AS supplier_code, s.name AS supplier_name, t.reference_doc_no,
         t.requester_id, r.full_name AS requester_name, r.employee_code::text AS requester_employee_code,
         t.requester_department_id, d.code::text AS department_code, d.name AS department_name,
         t.issued_by, ib.full_name AS issued_by_name, t.purpose, t.remarks,
         trim_scale(t.total_quantity)::text AS total_quantity, trim_scale(t.total_value)::text AS total_value,
         (SELECT count(*)::int FROM stock_transaction_items i WHERE i.transaction_id = t.id) AS line_count,
         t.posted_at, pb.full_name AS posted_by_name, t.created_at, t.created_by, cb.full_name AS created_by_name
    FROM stock_transactions t
    JOIN warehouses w ON w.id = t.warehouse_id
    LEFT JOIN suppliers s ON s.id = t.supplier_id
    LEFT JOIN users r ON r.id = t.requester_id
    LEFT JOIN departments d ON d.id = t.requester_department_id
    LEFT JOIN users ib ON ib.id = t.issued_by
    LEFT JOIN users pb ON pb.id = t.posted_by
    JOIN users cb ON cb.id = t.created_by`;

interface ListRow {
  id: string;
  transaction_no: string;
  transaction_type: StockTransactionDto['type'];
  status: StockTransactionDto['status'];
  transaction_date: string;
  warehouse_id: string;
  warehouse_code: string;
  warehouse_name: string;
  warehouse_name_th: string | null;
  supplier_id: string | null;
  supplier_code: string | null;
  supplier_name: string | null;
  reference_doc_no: string | null;
  requester_id: string | null;
  requester_name: string | null;
  requester_employee_code: string | null;
  requester_department_id: string | null;
  department_code: string | null;
  department_name: string | null;
  issued_by: string | null;
  issued_by_name: string | null;
  purpose: string | null;
  remarks: string | null;
  total_quantity: string;
  total_value: string;
  line_count: number;
  posted_at: Date | null;
  posted_by_name: string | null;
  created_at: Date;
  created_by: string;
  created_by_name: string;
}

const SORTS = {
  transactionDate: 't.transaction_date',
  transactionNo: 't.transaction_no',
  createdAt: 't.created_at',
  totalValue: 't.total_value',
  totalQuantity: 't.total_quantity',
};

@Injectable()
export class StockDocumentsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly engine: StockEngine,
    private readonly audit: AuditService,
    private readonly attachments: StockAttachmentsService,
  ) {}

  // ------------------------------------------------------------------------------------------ stock in

  async createStockIn(actor: AuthUser, dto: CreateStockInDto, idempotencyKey: string): Promise<CreateResult> {
    if (!canAccessWarehouse(actor, dto.warehouseId, 'operate')) throw new AppException('WAREHOUSE_ACCESS_DENIED');
    const hash = requestHash('STOCK_IN', dto);

    const outcome = await this.db.withTransaction(async (client) => {
      const replayId = await this.engine.claimIdempotencyKey(client, idempotencyKey, hash, actor.id);
      if (replayId) return { id: replayId, replayed: true, warnings: [] as StockWarningDto[] };

      const settings = await loadStockSettings(client);
      const transactionDate = await this.resolveDate(client, dto.transactionDate, settings);
      const warehouseId = await this.lockWarehouse(client, dto.warehouseId);
      if (dto.supplierId) await assertActiveRef(client, 'suppliers', dto.supplierId, 'supplierId');

      const products = await this.loadProducts(client, dto.lines.map((l) => l.productId));
      const locations = await this.loadLocations(client, dto.lines.map((l) => l.toLocationId));
      const issues: ValidationIssue[] = [];
      const lines: EngineLine[] = [];
      const serialsSeen = new Map<string, number>(); // product:serial(lower) -> request line
      const newAssets: { requestIndex: number; productId: string; serial: string; locationId: string; unitCost: string; warrantyEnd: string | null }[] = [];

      dto.lines.forEach((line, i) => {
        const product = this.requireProduct(products, line.productId, `lines.${i}.productId`);
        const location = this.requireSlot(locations, line.toLocationId, warehouseId, `lines.${i}.toLocationId`, true);
        const qty = new Decimal(line.quantity);
        if (!this.quantityAllowed(product, qty)) {
          issues.push({ field: `lines.${i}.quantity`, messages: ['quantity must be a whole number for this unit'] });
          return;
        }
        if (product.tracking_type === 'SERIALIZED') {
          const serials = line.serialNumbers ?? [];
          if (!qty.equals(serials.length)) {
            issues.push({ field: `lines.${i}.serialNumbers`, messages: [`exactly ${qty.toFixed()} serial number(s) are required`] });
            return;
          }
          if (line.warrantyEnd && line.warrantyEnd < transactionDate) {
            issues.push({ field: `lines.${i}.warrantyEnd`, messages: ['warrantyEnd cannot be before the receipt date'] });
          }
          serials.forEach((serial, j) => {
            const key = `${product.id}:${serial.toLowerCase()}`;
            if (serialsSeen.has(key)) {
              issues.push({ field: `lines.${i}.serialNumbers.${j}`, messages: [`serial number ${serial} is repeated in this document`] });
              return;
            }
            serialsSeen.set(key, i);
            newAssets.push({ requestIndex: i, productId: product.id, serial, locationId: location.id, unitCost: line.unitCost, warrantyEnd: line.warrantyEnd ?? null });
            lines.push({ requestIndex: i, productId: product.id, locationId: location.id, quantity: '1', unitCost: line.unitCost, serialNumber: serial, remarks: line.remarks ?? null });
          });
        } else {
          if (line.serialNumbers?.length) {
            issues.push({ field: `lines.${i}.serialNumbers`, messages: ['serial numbers are only for serialized products'] });
            return;
          }
          lines.push({ requestIndex: i, productId: product.id, locationId: location.id, quantity: qty.toFixed(), unitCost: line.unitCost, remarks: line.remarks ?? null });
        }
      });
      if (issues.length) throw new AppException('VALIDATION_ERROR', { details: issues });

      await this.assertSerialsUnused(client, newAssets);
      const warnings = await this.checkCapacity(client, settings, products, locations, lines);

      const header = await this.engine.createHeader(client, {
        type: 'STOCK_IN',
        idempotencyKey,
        requestHash: hash,
        transactionDate,
        warehouseId,
        supplierId: dto.supplierId ?? null,
        referenceDocNo: dto.referenceDocNo ?? null,
        remarks: dto.remarks ?? null,
        actorId: actor.id,
      });

      // Serialized receipts create their assets first: document lines reference them.
      const assetIds = await this.createAssets(client, header.id, warehouseId, dto.supplierId ?? null, transactionDate, actor.id, newAssets);
      for (const line of lines) {
        if (line.serialNumber) line.assetId = assetIds.get(`${line.productId}:${line.serialNumber.toLowerCase()}`)!;
      }

      const posted = await this.engine.postLines(client, header, warehouseId, actor.id, lines, new Map());
      if (assetIds.size) {
        await client.query(
          `INSERT INTO asset_history(asset_id, event_type, to_status, to_warehouse_id, to_location_id, condition, transaction_id, details, performed_by)
           SELECT k.asset_id, 'RECEIVED', 'IN_STOCK', $1, k.location_id, 'NEW', $2, jsonb_build_object('transactionNo', $3::text), $4
             FROM unnest($5::uuid[], $6::uuid[]) AS k(asset_id, location_id)`,
          [warehouseId, header.id, header.transactionNo, actor.id, posted.lines.filter((l) => l.assetId).map((l) => l.assetId), posted.lines.filter((l) => l.assetId).map((l) => l.locationId)],
        );
      }
      await this.audit.record(
        {
          action: 'STOCK_IN.POST',
          entityType: 'stock_transactions',
          entityId: header.id,
          warehouseId,
          newValues: {
            transactionNo: header.transactionNo,
            transactionDate,
            supplierId: dto.supplierId ?? null,
            referenceDocNo: dto.referenceDocNo ?? null,
            lines: posted.lines.length,
            assetsCreated: assetIds.size,
            totalQuantity: posted.totalQuantity,
            totalValue: posted.totalValue,
            warnings: warnings.map((w) => w.code),
          },
          actorId: actor.id,
        },
        client,
      );
      return { id: header.id, replayed: false, warnings };
    });

    const document = await this.findOne(actor, outcome.id);
    document.warnings = outcome.warnings;
    return { document, replayed: outcome.replayed };
  }

  // ----------------------------------------------------------------------------------------- stock out

  async createStockOut(actor: AuthUser, dto: CreateStockOutDto, idempotencyKey: string): Promise<CreateResult> {
    const requesterId = (dto.requesterId ?? actor.id).toLowerCase();
    const fullIssuer = hasPermission(actor, 'stock.out.create');
    if (!fullIssuer) {
      if (!hasPermission(actor, 'stock.out.self')) throw new AppException('FORBIDDEN');
      if (requesterId !== actor.id) throw new AppException('SELF_SERVICE_ONLY');
    }
    if (!canAccessWarehouse(actor, dto.warehouseId, 'operate')) throw new AppException('WAREHOUSE_ACCESS_DENIED');
    const hash = requestHash('STOCK_OUT', dto);

    const outcome = await this.db.withTransaction(async (client) => {
      const replayId = await this.engine.claimIdempotencyKey(client, idempotencyKey, hash, actor.id);
      if (replayId) return { id: replayId, replayed: true };

      const settings = await loadStockSettings(client);
      if (!fullIssuer && !settings.employeeSelfService) throw new AppException('SELF_SERVICE_DISABLED');
      const transactionDate = await this.resolveDate(client, dto.transactionDate, settings);
      const warehouseId = await this.lockWarehouse(client, dto.warehouseId);

      const { rows: requesters } = await client.query<{ id: string; is_active: boolean; department_id: string | null }>(
        'SELECT id, is_active, department_id FROM users WHERE id = $1 FOR SHARE',
        [requesterId],
      );
      const requester = requesters[0];
      if (!requester) throw fieldError('requesterId', 'requesterId does not exist');
      if (!requester.is_active) {
        throw new AppException('INACTIVE_REFERENCE', { params: { field: 'requesterId' }, details: [{ field: 'requesterId', messages: ['requesterId is inactive'] }] });
      }
      let departmentId = requester.department_id;
      if (fullIssuer && dto.departmentId !== undefined) {
        departmentId = dto.departmentId === null ? null : (await assertActiveRef(client, 'departments', dto.departmentId, 'departmentId')).id;
      }

      const products = await this.loadProducts(client, dto.lines.map((l) => l.productId));
      const issues: ValidationIssue[] = [];
      dto.lines.forEach((line, i) => {
        const product = this.requireProduct(products, line.productId, `lines.${i}.productId`);
        if (product.tracking_type === 'SERIALIZED') {
          if (!line.assetId) issues.push({ field: `lines.${i}.assetId`, messages: ['assetId is required for serialized products'] });
          if (line.quantity !== undefined && !new Decimal(line.quantity).equals(1)) issues.push({ field: `lines.${i}.quantity`, messages: ['a serialized line is always quantity 1'] });
        } else {
          if (line.assetId) issues.push({ field: `lines.${i}.assetId`, messages: ['assetId is only for serialized products'] });
          if (!line.fromLocationId) issues.push({ field: `lines.${i}.fromLocationId`, messages: ['fromLocationId is required'] });
          if (line.quantity === undefined) issues.push({ field: `lines.${i}.quantity`, messages: ['quantity is required'] });
          else if (!this.quantityAllowed(product, new Decimal(line.quantity))) issues.push({ field: `lines.${i}.quantity`, messages: ['quantity must be a whole number for this unit'] });
        }
      });
      const assetLines = new Map<string, number>();
      dto.lines.forEach((line, i) => {
        if (!line.assetId) return;
        const id = line.assetId.toLowerCase();
        if (assetLines.has(id)) issues.push({ field: `lines.${i}.assetId`, messages: ['the same asset appears twice in this document'] });
        else assetLines.set(id, i);
      });
      if (issues.length) throw new AppException('VALIDATION_ERROR', { details: issues });

      // Lock order: assets (by id), then balances (by product, location).
      const assets = await this.lockAssets(client, [...assetLines.keys()]);
      const locations = await this.loadLocations(client, dto.lines.map((l) => l.fromLocationId).filter((id): id is string => Boolean(id)));
      const lines: EngineLine[] = dto.lines.map((line, i) => {
        const product = products.get(line.productId.toLowerCase())!;
        if (product.tracking_type === 'SERIALIZED') {
          const asset = assets.get(line.assetId!.toLowerCase());
          if (!asset || asset.product_id !== product.id || asset.status !== 'IN_STOCK' || asset.warehouse_id !== warehouseId || !asset.location_id) {
            throw new AppException('ASSET_NOT_AVAILABLE', { details: { lines: [i], assetId: line.assetId, status: asset?.status ?? null } });
          }
          return { requestIndex: i, productId: product.id, locationId: asset.location_id, quantity: '1', assetId: asset.id, serialNumber: asset.serial_number, remarks: line.remarks ?? null };
        }
        const location = this.requireSlot(locations, line.fromLocationId!, warehouseId, `lines.${i}.fromLocationId`, false);
        return { requestIndex: i, productId: product.id, locationId: location.id, quantity: new Decimal(line.quantity!).toFixed(), remarks: line.remarks ?? null };
      });

      const balances = await this.engine.lockBalances(client, lines);
      this.assertAvailable(lines, balances);

      const header = await this.engine.createHeader(client, {
        type: 'STOCK_OUT',
        idempotencyKey,
        requestHash: hash,
        transactionDate,
        warehouseId,
        requesterId,
        departmentId,
        issuedBy: actor.id,
        purpose: dto.purpose,
        referenceDocNo: dto.referenceDocNo ?? null,
        remarks: dto.remarks ?? null,
        actorId: actor.id,
      });
      const posted = await this.engine.postLines(client, header, warehouseId, actor.id, lines, balances);

      for (const line of posted.lines) {
        if (!line.assetId) continue;
        const expectedReturnAt = dto.lines[line.requestIndex].expectedReturnAt ?? null;
        await client.query(
          `UPDATE assets SET status = 'ASSIGNED', location_id = NULL, current_holder_id = $2, current_department_id = $3,
                             version = version + 1, updated_by = $4
            WHERE id = $1`,
          [line.assetId, requesterId, departmentId, actor.id],
        );
        const { rows: assignment } = await client.query<{ id: string }>(
          `INSERT INTO asset_assignments(asset_id, assignee_id, department_id, issue_transaction_id, issue_item_id, assigned_by,
                                         expected_return_at, condition_on_issue, remarks)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
          [line.assetId, requesterId, departmentId, header.id, line.itemId, actor.id, expectedReturnAt, assets.get(line.assetId)!.condition, line.remarks ?? null],
        );
        await client.query(
          `INSERT INTO asset_history(asset_id, event_type, from_status, to_status, from_warehouse_id, from_location_id, to_holder_id,
                                     condition, transaction_id, assignment_id, details, performed_by)
           VALUES ($1, 'ASSIGNED', 'IN_STOCK', 'ASSIGNED', $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
          [
            line.assetId,
            warehouseId,
            line.locationId,
            requesterId,
            assets.get(line.assetId)!.condition,
            header.id,
            assignment[0].id,
            JSON.stringify({ transactionNo: header.transactionNo, purpose: dto.purpose, expectedReturnAt }),
            actor.id,
          ],
        );
      }

      await this.audit.record(
        {
          action: 'STOCK_OUT.POST',
          entityType: 'stock_transactions',
          entityId: header.id,
          warehouseId,
          newValues: {
            transactionNo: header.transactionNo,
            transactionDate,
            requesterId,
            departmentId,
            purpose: dto.purpose,
            selfService: !fullIssuer,
            lines: posted.lines.length,
            assetsAssigned: posted.lines.filter((l) => l.assetId).length,
            totalQuantity: posted.totalQuantity,
            totalValue: posted.totalValue,
          },
          actorId: actor.id,
        },
        client,
      );
      return { id: header.id, replayed: false };
    });

    return { document: await this.findOne(actor, outcome.id), replayed: outcome.replayed };
  }

  // ------------------------------------------------------------------------------------------- queries

  /** Active employees an issuer can pick as the requester (at most 20 matches). */
  async requesters(search: string | undefined): Promise<RequesterDto[]> {
    const pattern = search?.trim() ? likePattern(search) : null;
    const { rows } = await this.db.query<{
      id: string;
      full_name: string;
      full_name_th: string | null;
      employee_code: string | null;
      department_id: string | null;
      department_name: string | null;
      department_name_th: string | null;
    }>(
      `SELECT u.id, u.full_name, u.full_name_th, u.employee_code::text AS employee_code, u.department_id,
              d.name AS department_name, d.name_th AS department_name_th
         FROM users u LEFT JOIN departments d ON d.id = u.department_id
        WHERE u.is_active
          AND ($1::text IS NULL OR u.full_name ILIKE $1 OR u.full_name_th ILIKE $1 OR u.employee_code ILIKE $1 OR u.email ILIKE $1)
        ORDER BY u.full_name
        LIMIT 20`,
      [pattern],
    );
    return rows.map((r) => ({
      id: r.id,
      fullName: r.full_name,
      fullNameTh: r.full_name_th,
      employeeCode: r.employee_code,
      departmentId: r.department_id,
      departmentName: r.department_name,
      departmentNameTh: r.department_name_th,
    }));
  }

  async list(user: AuthUser, query: ListStockTransactionsQueryDto): Promise<Page<StockTransactionDto>> {
    const params: unknown[] = [];
    const where: string[] = [];
    const add = (sql: (p: string) => string, value: unknown) => {
      params.push(value);
      where.push(sql(`$${params.length}`));
    };
    params.push(user.id);
    const self = `$${params.length}`;
    const scope = this.viewScope(user);
    if (scope === 'ALL') {
      // unrestricted
    } else if (scope.length) {
      params.push(scope);
      where.push(`(t.warehouse_id = ANY($${params.length}::uuid[]) OR t.requester_id = ${self} OR t.created_by = ${self})`);
    } else {
      where.push(`(t.requester_id = ${self} OR t.created_by = ${self})`);
    }
    if (query.mine) where.push(`(t.requester_id = ${self} OR t.created_by = ${self})`);
    if (query.type) add((p) => `t.transaction_type = ${p}::transaction_type`, query.type);
    if (query.status) add((p) => `t.status = ${p}::transaction_status`, query.status);
    if (query.warehouseId) add((p) => `t.warehouse_id = ${p}`, query.warehouseId);
    if (query.requesterId) add((p) => `t.requester_id = ${p}`, query.requesterId);
    if (query.productId) add((p) => `EXISTS (SELECT 1 FROM stock_transaction_items i WHERE i.transaction_id = t.id AND i.product_id = ${p})`, query.productId);
    if (query.dateFrom) add((p) => `t.transaction_date >= ${p}::date`, query.dateFrom);
    if (query.dateTo) add((p) => `t.transaction_date <= ${p}::date`, query.dateTo);
    if (query.search?.trim()) {
      add(
        (p) => `(t.transaction_no ILIKE ${p} OR t.reference_doc_no ILIKE ${p} OR t.purpose ILIKE ${p} OR r.full_name ILIKE ${p} OR s.name ILIKE ${p})`,
        likePattern(query.search),
      );
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const orderBy = buildOrderBy(query.sort, SORTS, 'createdAt:desc', 't.id DESC');
    const { rows: count } = await this.db.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM stock_transactions t
         LEFT JOIN users r ON r.id = t.requester_id LEFT JOIN suppliers s ON s.id = t.supplier_id ${whereSql}`,
      params,
    );
    params.push(query.pageSize, (query.page - 1) * query.pageSize);
    const { rows } = await this.db.query<ListRow>(
      `${LIST_SELECT} ${whereSql} ORDER BY ${orderBy} LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return toPage(rows.map(toDto), count[0].total, query);
  }

  async findOne(user: AuthUser, id: string): Promise<StockTransactionDetailDto> {
    const { rows } = await this.db.query<ListRow>(`${LIST_SELECT} WHERE t.id = $1`, [id]);
    const row = rows[0];
    if (!row || !this.canViewDocument(user, row)) throw notFound('stock_transaction', id);
    const { rows: items } = await this.db.query<ItemRow>(
      `SELECT i.id, i.line_no, i.product_id, p.sku::text AS sku, p.name AS product_name, p.name_th AS product_name_th, p.tracking_type,
              u.code::text AS unit_code, u.name AS unit_name, i.asset_id, a.asset_code::text AS asset_code, i.serial_number,
              i.from_location_id, fl.full_code::text AS from_location_code, i.to_location_id, tl.full_code::text AS to_location_code,
              trim_scale(i.quantity)::text AS quantity, trim_scale(i.unit_cost)::text AS unit_cost, trim_scale(i.total_cost)::text AS total_cost,
              to_char(aa.expected_return_at, 'YYYY-MM-DD') AS expected_return_at, i.remarks
         FROM stock_transaction_items i
         JOIN products p ON p.id = i.product_id
         JOIN units u ON u.id = p.unit_id
         LEFT JOIN assets a ON a.id = i.asset_id
         LEFT JOIN warehouse_locations fl ON fl.id = i.from_location_id
         LEFT JOIN warehouse_locations tl ON tl.id = i.to_location_id
         LEFT JOIN asset_assignments aa ON aa.issue_item_id = i.id
        WHERE i.transaction_id = $1
        ORDER BY i.line_no`,
      [id],
    );
    const canManageAttachments = this.canManageAttachments(user, row);
    return {
      ...toDto(row),
      items: items.map(toItemDto),
      attachments: await this.attachments.listFor(id),
      canManageAttachments,
      warnings: [],
    };
  }

  /** Loads a document the user may see; used by the attachments endpoints. */
  async requireDocument(user: AuthUser, id: string, manage: boolean): Promise<{ id: string; warehouseId: string; transactionNo: string }> {
    const { rows } = await this.db.query<ListRow>(`${LIST_SELECT} WHERE t.id = $1`, [id]);
    const row = rows[0];
    if (!row || !this.canViewDocument(user, row)) throw notFound('stock_transaction', id);
    if (manage && !this.canManageAttachments(user, row)) throw new AppException('FORBIDDEN');
    return { id: row.id, warehouseId: row.warehouse_id, transactionNo: row.transaction_no };
  }

  // ------------------------------------------------------------------------------------------- helpers

  private viewScope(user: AuthUser): 'ALL' | string[] {
    if (!hasPermission(user, 'warehouse.read')) return [];
    return accessibleWarehouseIds(user, 'view');
  }

  private canViewDocument(user: AuthUser, row: Pick<ListRow, 'warehouse_id' | 'requester_id' | 'created_by'>): boolean {
    if (row.requester_id === user.id || row.created_by === user.id) return true;
    return hasPermission(user, 'warehouse.read') && canAccessWarehouse(user, row.warehouse_id, 'view');
  }

  private canManageAttachments(user: AuthUser, row: Pick<ListRow, 'warehouse_id' | 'created_by' | 'transaction_type'>): boolean {
    if (row.created_by === user.id) return true;
    const permission = row.transaction_type === 'STOCK_IN' ? 'stock.in.create' : 'stock.out.create';
    return hasPermission(user, permission) && canAccessWarehouse(user, row.warehouse_id, 'operate');
  }

  private async resolveDate(client: TxClient, requested: string | undefined, settings: StockSettings): Promise<string> {
    const { rows } = await client.query<{ today: string }>(TODAY_SQL);
    const today = rows[0].today;
    const date = requested ?? today;
    if (!isDocumentDateAllowed(date, today, settings.allowBackdateDays)) {
      throw new AppException('DOCUMENT_DATE_OUT_OF_RANGE', {
        params: { days: settings.allowBackdateDays },
        details: [{ field: 'transactionDate', messages: [`transactionDate must be between ${today} minus ${settings.allowBackdateDays} day(s) and ${today}`] }],
      });
    }
    return date;
  }

  /** The warehouse must exist and be active; locked FOR SHARE so it cannot be closed mid-posting. */
  private async lockWarehouse(client: TxClient, id: string): Promise<string> {
    const { rows } = await client.query<{ id: string; is_active: boolean }>('SELECT id, is_active FROM warehouses WHERE id = $1 FOR SHARE', [id]);
    if (!rows[0]) throw fieldError('warehouseId', 'warehouseId does not exist');
    if (!rows[0].is_active) throw new AppException('WAREHOUSE_INACTIVE');
    return rows[0].id;
  }

  /** Products of the document, locked FOR SHARE (by id) so they cannot be changed or deactivated mid-posting. */
  private async loadProducts(client: TxClient, ids: string[]): Promise<Map<string, ProductRow>> {
    const unique = [...new Set(ids.map((id) => id.toLowerCase()))];
    const { rows } = await client.query<ProductRow>(
      `SELECT p.id, p.sku::text AS sku, p.is_active, p.tracking_type, p.unit_id, u.allow_decimal
         FROM products p JOIN units u ON u.id = p.unit_id
        WHERE p.id = ANY($1::uuid[])
        ORDER BY p.id
          FOR SHARE OF p`,
      [unique],
    );
    return new Map(rows.map((r) => [r.id, r]));
  }

  private requireProduct(products: Map<string, ProductRow>, id: string, field: string): ProductRow {
    const product = products.get(id.toLowerCase());
    if (!product) throw fieldError(field, `${field} does not exist`);
    if (!product.is_active) {
      throw new AppException('INACTIVE_REFERENCE', { params: { field: 'productId' }, details: [{ field, messages: [`product ${product.sku} is inactive`] }] });
    }
    return product;
  }

  private quantityAllowed(product: ProductRow, qty: Decimal): boolean {
    return qty.greaterThan(0) && (qty.isInteger() || (product.allow_decimal && product.tracking_type === 'QUANTITY'));
  }

  private async loadLocations(client: TxClient, ids: string[]): Promise<Map<string, LocationRow>> {
    const unique = [...new Set(ids.map((id) => id.toLowerCase()))];
    if (!unique.length) return new Map();
    const { rows } = await client.query<LocationRow>(
      `SELECT id, warehouse_id, level, is_active, full_code::text AS full_code, capacity::text AS capacity, capacity_unit_id
         FROM warehouse_locations WHERE id = ANY($1::uuid[])`,
      [unique],
    );
    return new Map(rows.map((r) => [r.id, r]));
  }

  private requireSlot(locations: Map<string, LocationRow>, id: string, warehouseId: string, field: string, mustBeActive: boolean): LocationRow {
    const location = locations.get(id.toLowerCase());
    if (!location || location.warehouse_id !== warehouseId) throw fieldError(field, `${field} is not a location of this warehouse`);
    if (location.level !== 'SLOT') throw fieldError(field, `${field} must be a SLOT (stock is kept in slots only)`);
    if (mustBeActive && !location.is_active) throw new AppException('LOCATION_INACTIVE', { details: [{ field, messages: [`location ${location.full_code} is inactive`] }] });
    return location;
  }

  private async assertSerialsUnused(client: TxClient, assets: ReadonlyArray<{ requestIndex: number; productId: string; serial: string }>): Promise<void> {
    if (!assets.length) return;
    const { rows } = await client.query<{ product_id: string; serial_number: string }>(
      `SELECT a.product_id, a.serial_number::text AS serial_number
         FROM assets a JOIN unnest($1::uuid[], $2::citext[]) AS k(product_id, serial) ON a.product_id = k.product_id AND a.serial_number = k.serial`,
      [assets.map((a) => a.productId), assets.map((a) => a.serial)],
    );
    if (!rows.length) return;
    const taken = new Set(rows.map((r) => `${r.product_id}:${r.serial_number.toLowerCase()}`));
    const duplicates = assets.filter((a) => taken.has(`${a.productId}:${a.serial.toLowerCase()}`));
    throw new AppException('DUPLICATE_SERIAL', { details: { serials: duplicates.map((d) => ({ line: d.requestIndex, serialNumber: d.serial })) } });
  }

  /**
   * Slot capacity: on-hand quantity (of products in the slot's capacity unit, or all products when
   * no unit is set) plus the receipt must not exceed the capacity. The slots are locked (in id order)
   * so two receipts cannot both pass the check. BLOCK refuses, WARN posts and reports a warning.
   */
  private async checkCapacity(
    client: TxClient,
    settings: StockSettings,
    products: Map<string, ProductRow>,
    locations: Map<string, LocationRow>,
    lines: readonly EngineLine[],
  ): Promise<StockWarningDto[]> {
    if (settings.capacityMode === 'OFF') return [];
    const incoming = new Map<string, { qty: Decimal; lines: Set<number> }>();
    for (const line of lines) {
      const location = locations.get(line.locationId)!;
      if (location.capacity === null) continue;
      if (location.capacity_unit_id && location.capacity_unit_id !== products.get(line.productId)!.unit_id) continue;
      const entry = incoming.get(location.id) ?? { qty: new Decimal(0), lines: new Set<number>() };
      entry.qty = entry.qty.plus(line.quantity);
      entry.lines.add(line.requestIndex);
      incoming.set(location.id, entry);
    }
    if (!incoming.size) return [];
    const ids = [...incoming.keys()].sort();
    await client.query('SELECT id FROM warehouse_locations WHERE id = ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE', [ids]);
    const { rows } = await client.query<{ location_id: string; on_hand: string }>(
      `SELECT l.id AS location_id, COALESCE(sum(b.quantity), 0)::text AS on_hand
         FROM warehouse_locations l
         LEFT JOIN stock_balances b ON b.location_id = l.id
         LEFT JOIN products p ON p.id = b.product_id
        WHERE l.id = ANY($1::uuid[]) AND (b.id IS NULL OR l.capacity_unit_id IS NULL OR p.unit_id = l.capacity_unit_id)
        GROUP BY l.id`,
      [ids],
    );
    const onHand = new Map(rows.map((r) => [r.location_id, new Decimal(r.on_hand)]));
    const warnings: StockWarningDto[] = [];
    for (const id of ids) {
      const location = locations.get(id)!;
      const entry = incoming.get(id)!;
      const current = onHand.get(id) ?? new Decimal(0);
      const capacity = new Decimal(location.capacity!);
      if (current.plus(entry.qty).lte(capacity)) continue;
      const lineIdx = [...entry.lines].sort((a, b) => a - b);
      const detail = { lines: lineIdx, locationId: id, locationCode: location.full_code, capacity: capacity.toFixed(), onHand: current.toFixed(), incoming: entry.qty.toFixed() };
      if (settings.capacityMode === 'BLOCK') throw new AppException('SLOT_CAPACITY_EXCEEDED', { params: { capacity: capacity.toFixed() }, details: detail });
      warnings.push({
        code: 'SLOT_CAPACITY_EXCEEDED',
        lines: lineIdx,
        message: `${location.full_code}: ${current.plus(entry.qty).toFixed()} > capacity ${capacity.toFixed()}`,
      });
    }
    return warnings;
  }

  private async createAssets(
    client: TxClient,
    transactionId: string,
    warehouseId: string,
    supplierId: string | null,
    receiptDate: string,
    actorId: string,
    assets: ReadonlyArray<{ productId: string; serial: string; locationId: string; unitCost: string; warrantyEnd: string | null }>,
  ): Promise<Map<string, string>> {
    if (!assets.length) return new Map();
    const { rows } = await client.query<{ id: string; product_id: string; serial_number: string }>(
      `INSERT INTO assets(asset_code, product_id, serial_number, qr_code, status, condition, warehouse_id, location_id, supplier_id,
                          receipt_transaction_id, purchase_date, purchase_cost, warranty_start, warranty_end, created_by, updated_by)
       SELECT k.code, k.product_id, k.serial, 'AST:' || k.code, 'IN_STOCK', 'NEW', $1, k.location_id, $2, $3, $4::date, k.unit_cost::numeric,
              $4::date,
              COALESCE(k.warranty_end::date,
                       CASE WHEN p.warranty_months IS NULL THEN NULL ELSE ($4::date + make_interval(months => p.warranty_months))::date END),
              $5, $5
         FROM (SELECT u.*, fn_next_document_no('AST', '') AS code  -- volatile: one number per row
                 FROM unnest($6::uuid[], $7::text[], $8::uuid[], $9::text[], $10::text[]) WITH ORDINALITY
                      AS u(product_id, serial, location_id, unit_cost, warranty_end, ord)
                ORDER BY u.ord) k
         JOIN products p ON p.id = k.product_id
       RETURNING id, product_id, serial_number::text AS serial_number`,
      [
        warehouseId,
        supplierId,
        transactionId,
        receiptDate,
        actorId,
        assets.map((a) => a.productId),
        assets.map((a) => a.serial),
        assets.map((a) => a.locationId),
        assets.map((a) => a.unitCost),
        assets.map((a) => a.warrantyEnd),
      ],
    );
    return new Map(rows.map((r) => [`${r.product_id}:${r.serial_number.toLowerCase()}`, r.id]));
  }

  private async lockAssets(
    client: TxClient,
    ids: string[],
  ): Promise<Map<string, { id: string; product_id: string; status: string; warehouse_id: string | null; location_id: string | null; condition: string; serial_number: string }>> {
    if (!ids.length) return new Map();
    const { rows } = await client.query<{ id: string; product_id: string; status: string; warehouse_id: string | null; location_id: string | null; condition: string; serial_number: string }>(
      `SELECT id, product_id, status, warehouse_id, location_id, condition, serial_number::text AS serial_number
         FROM assets WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
      [[...ids].sort()],
    );
    return new Map(rows.map((r) => [r.id, r]));
  }

  /** Reports every (product, slot) whose document total exceeds the locked balance. */
  private assertAvailable(lines: readonly EngineLine[], balances: ReadonlyMap<string, Balance>): void {
    const requested = new Map<string, { productId: string; locationId: string; qty: Decimal; lines: number[] }>();
    for (const line of lines) {
      const key = balanceKey(line.productId, line.locationId);
      const entry = requested.get(key) ?? { productId: line.productId, locationId: line.locationId, qty: new Decimal(0), lines: [] };
      entry.qty = entry.qty.plus(line.quantity);
      if (!entry.lines.includes(line.requestIndex)) entry.lines.push(line.requestIndex);
      requested.set(key, entry);
    }
    const shortages = [...requested.entries()]
      .map(([key, r]) => ({ ...r, available: balances.get(key)?.quantity ?? new Decimal(0) }))
      .filter((r) => r.available.lessThan(r.qty))
      .map((r) => ({ lines: r.lines, productId: r.productId, locationId: r.locationId, available: r.available.toFixed(), requested: r.qty.toFixed() }));
    if (shortages.length) throw new AppException('INSUFFICIENT_STOCK', { details: { shortages } });
  }
}

interface ItemRow {
  id: string;
  line_no: number;
  product_id: string;
  sku: string;
  product_name: string;
  product_name_th: string | null;
  tracking_type: 'QUANTITY' | 'SERIALIZED';
  unit_code: string;
  unit_name: string | null;
  asset_id: string | null;
  asset_code: string | null;
  serial_number: string | null;
  from_location_id: string | null;
  from_location_code: string | null;
  to_location_id: string | null;
  to_location_code: string | null;
  quantity: string;
  unit_cost: string;
  total_cost: string;
  expected_return_at: string | null;
  remarks: string | null;
}

function toDto(r: ListRow): StockTransactionDto {
  return {
    id: r.id,
    transactionNo: r.transaction_no,
    type: r.transaction_type,
    status: r.status,
    transactionDate: r.transaction_date,
    warehouseId: r.warehouse_id,
    warehouseCode: r.warehouse_code,
    warehouseName: r.warehouse_name,
    warehouseNameTh: r.warehouse_name_th,
    supplierId: r.supplier_id,
    supplierCode: r.supplier_code,
    supplierName: r.supplier_name,
    referenceDocNo: r.reference_doc_no,
    requesterId: r.requester_id,
    requesterName: r.requester_name,
    requesterEmployeeCode: r.requester_employee_code,
    departmentId: r.requester_department_id,
    departmentCode: r.department_code,
    departmentName: r.department_name,
    issuedById: r.issued_by,
    issuedByName: r.issued_by_name,
    purpose: r.purpose,
    remarks: r.remarks,
    totalQuantity: r.total_quantity,
    totalValue: r.total_value,
    lineCount: r.line_count,
    postedAt: iso(r.posted_at),
    postedByName: r.posted_by_name,
    createdAt: r.created_at.toISOString(),
    createdById: r.created_by,
    createdByName: r.created_by_name,
  };
}

function toItemDto(r: ItemRow): StockTransactionItemDto {
  return {
    id: r.id,
    lineNo: r.line_no,
    productId: r.product_id,
    sku: r.sku,
    productName: r.product_name,
    productNameTh: r.product_name_th,
    trackingType: r.tracking_type,
    unitCode: r.unit_code,
    unitName: r.unit_name,
    assetId: r.asset_id,
    assetCode: r.asset_code,
    serialNumber: r.serial_number,
    fromLocationId: r.from_location_id,
    fromLocationCode: r.from_location_code,
    toLocationId: r.to_location_id,
    toLocationCode: r.to_location_code,
    quantity: r.quantity,
    unitCost: r.unit_cost,
    totalCost: r.total_cost,
    expectedReturnAt: r.expected_return_at,
    remarks: r.remarks,
  };
}
