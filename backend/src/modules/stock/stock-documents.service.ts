// File: backend/src/modules/stock/stock-documents.service.ts
// Stock-in (receipts) and stock-out (issues) documents: validation, posting through the Stock
// Engine, asset side effects, document list and detail.
import { Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import { AuditService } from '../../common/audit/audit.service';
import { accessibleWarehouseIds, AuthUser, canAccessWarehouse, hasPermission, isAssetOnly } from '../../common/auth/auth-user';
import { Page, toPage } from '../../common/dto/pagination.dto';
import { AppException } from '../../common/errors/app-exception';
import { buildOrderBy, likePattern } from '../../common/pagination/sort';
import { DatabaseService, TxClient } from '../../database/database.service';
import { assertActiveRef, fieldError, iso, notFound } from '../master-data/shared';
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
import { EngineLine, StockEngine, touchedKeys } from './stock-engine.service';
import { assertAssetLines, isSerialized, loadStockSettings, requestHash } from './stock-rules';
import { StockSupport, ValidationIssue } from './stock-support.service';

export interface CreateResult {
  document: StockTransactionDetailDto;
  replayed: boolean;
}

const LIST_SELECT = `
  SELECT t.id, t.transaction_no, t.transaction_type, t.status, to_char(t.transaction_date, 'YYYY-MM-DD') AS transaction_date,
         t.warehouse_id, w.code::text AS warehouse_code, w.name AS warehouse_name, w.name_th AS warehouse_name_th,
         t.to_warehouse_id, tw.code::text AS to_warehouse_code, tw.name AS to_warehouse_name, tw.name_th AS to_warehouse_name_th,
         t.reference_transaction_id, rt.transaction_no AS reference_transaction_no,
         t.reversal_of_id, ro.transaction_no AS reversal_of_no, t.reversal_reason,
         rb.id AS reversed_by_id, rb.transaction_no AS reversed_by_no,
         t.supplier_id, s.code::text AS supplier_code, s.name AS supplier_name, t.reference_doc_no,
         t.requester_id, r.full_name AS requester_name, r.employee_code::text AS requester_employee_code,
         t.requester_department_id, d.code::text AS department_code, d.name AS department_name,
         t.issued_by, ib.full_name AS issued_by_name, t.purpose, t.remarks,
         trim_scale(t.total_quantity)::text AS total_quantity,
         (SELECT count(*)::int FROM stock_transaction_items i WHERE i.transaction_id = t.id) AS line_count,
         t.posted_at, pb.full_name AS posted_by_name, t.created_at, t.created_by, cb.full_name AS created_by_name
    FROM stock_transactions t
    JOIN warehouses w ON w.id = t.warehouse_id
    LEFT JOIN warehouses tw ON tw.id = t.to_warehouse_id
    LEFT JOIN stock_transactions rt ON rt.id = t.reference_transaction_id
    LEFT JOIN stock_transactions ro ON ro.id = t.reversal_of_id
    LEFT JOIN stock_transactions rb ON rb.reversal_of_id = t.id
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
  to_warehouse_id: string | null;
  to_warehouse_code: string | null;
  to_warehouse_name: string | null;
  to_warehouse_name_th: string | null;
  reference_transaction_id: string | null;
  reference_transaction_no: string | null;
  reversal_of_id: string | null;
  reversal_of_no: string | null;
  reversal_reason: string | null;
  reversed_by_id: string | null;
  reversed_by_no: string | null;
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
  line_count: number;
  posted_at: Date | null;
  posted_by_name: string | null;
  created_at: Date;
  created_by: string;
  created_by_name: string;
}

const CREATE_PERMISSION: Record<StockTransactionDto['type'], string> = {
  STOCK_IN: 'stock.in.create',
  STOCK_OUT: 'stock.out.create',
  TRANSFER: 'stock.transfer.create',
  RETURN: 'stock.return.create',
  ADJUSTMENT: 'stock.adjust.create',
  COUNT_ADJUSTMENT: 'stock.count.post',
  REVERSAL: 'stock.reverse',
};

const SORTS = {
  transactionDate: 't.transaction_date',
  transactionNo: 't.transaction_no',
  createdAt: 't.created_at',
  totalQuantity: 't.total_quantity',
};

/** A stock document made for a repair (spare parts): `check` runs first in the document's transaction. */
export interface RepairLink {
  repairId: string;
  check: (client: TxClient) => Promise<void>;
  /**
   * Set by RepairsService when the assigned technician issues parts with repair.parts.issue (no stock.out.create).
   * The issue is to the technician themselves only; the self-service switch does not apply to it.
   */
  partsIssuer?: boolean;
  /** The repair number: serialized spare parts are retired as USED_IN_REPAIR with it as the note. */
  repairNo?: string;
}

@Injectable()
export class StockDocumentsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly engine: StockEngine,
    private readonly audit: AuditService,
    private readonly attachments: StockAttachmentsService,
    private readonly support: StockSupport,
  ) {}

  // ------------------------------------------------------------------------------------------ stock in

  async createStockIn(actor: AuthUser, dto: CreateStockInDto, idempotencyKey: string): Promise<CreateResult> {
    if (!canAccessWarehouse(actor, dto.warehouseId, 'operate')) throw new AppException('WAREHOUSE_ACCESS_DENIED');
    const hash = requestHash('STOCK_IN', dto);

    const outcome = await this.db.withTransaction(async (client) => {
      const replayId = await this.engine.claimIdempotencyKey(client, idempotencyKey, hash, actor.id);
      if (replayId) return { id: replayId, replayed: true, warnings: [] as StockWarningDto[] };

      const settings = await loadStockSettings(client);
      const transactionDate = await this.support.resolveDate(client, dto.transactionDate, settings);
      const warehouseId = await this.support.lockWarehouse(client, dto.warehouseId);
      if (dto.supplierId) await assertActiveRef(client, 'suppliers', dto.supplierId, 'supplierId');

      const products = await this.support.loadProducts(client, dto.lines.map((l) => l.productId));
      const locations = await this.support.loadLocations(client, dto.lines.map((l) => l.toLocationId));
      const issues: ValidationIssue[] = [];
      const lines: EngineLine[] = [];
      const serialsSeen = new Map<string, number>(); // product:serial(lower) -> request line
      const newAssets: { requestIndex: number; productId: string; serial: string; locationId: string; warrantyStart: string | null; warrantyEnd: string | null }[] = [];

      dto.lines.forEach((line, i) => {
        const product = this.support.requireProduct(products, line.productId, `lines.${i}.productId`);
        const location = this.support.requireSlot(locations, line.toLocationId, warehouseId, `lines.${i}.toLocationId`, true);
        const qty = new Decimal(line.quantity);
        if (!this.support.quantityAllowed(product, qty)) {
          issues.push({ field: `lines.${i}.quantity`, messages: ['quantity must be a whole number for this unit'] });
          return;
        }
        if (line.warrantyStart && line.warrantyEnd && line.warrantyEnd < line.warrantyStart) {
          issues.push({ field: `lines.${i}.warrantyEnd`, messages: ['warrantyEnd cannot be before warrantyStart'] });
        }
        const newLot = {
          lotNo: line.lotNo ?? null,
          supplierId: dto.supplierId ?? null,
          brand: line.brand ?? null,
          model: line.model ?? null,
          specification: line.specification ?? null,
          warrantyStart: line.warrantyStart ?? null,
          warrantyEnd: line.warrantyEnd ?? null,
          remarks: line.remarks ?? null,
        };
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
            newAssets.push({ requestIndex: i, productId: product.id, serial, locationId: location.id, warrantyStart: line.warrantyStart ?? null, warrantyEnd: line.warrantyEnd ?? null });
            lines.push({ requestIndex: i, productId: product.id, to: { warehouseId, locationId: location.id }, quantity: '1', serialNumber: serial, remarks: line.remarks ?? null, newLot });
          });
        } else {
          if (line.serialNumbers?.length) {
            issues.push({ field: `lines.${i}.serialNumbers`, messages: ['serial numbers are only for serialized products'] });
            return;
          }
          lines.push({ requestIndex: i, productId: product.id, to: { warehouseId, locationId: location.id }, quantity: qty.toFixed(), remarks: line.remarks ?? null, newLot });
        }
      });
      if (issues.length) throw new AppException('VALIDATION_ERROR', { details: issues });
      await this.assertLotNumbersFree(client, dto.lines);

      await this.assertSerialsUnused(client, newAssets);
      const warnings = await this.support.checkCapacity(client, settings, products, locations, lines);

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

      const posted = await this.engine.postLines(client, header, actor.id, lines, await this.engine.lockBalances(client, touchedKeys(lines)));
      if (assetIds.size) {
        await client.query(
          `INSERT INTO asset_history(asset_id, event_type, to_status, to_warehouse_id, to_location_id, condition, transaction_id, details, performed_by)
           SELECT k.asset_id, 'RECEIVED', 'IN_STOCK', $1, k.location_id, 'NEW', $2, jsonb_build_object('transactionNo', $3::text), $4
             FROM unnest($5::uuid[], $6::uuid[]) AS k(asset_id, location_id)`,
          [warehouseId, header.id, header.transactionNo, actor.id, posted.lines.filter((l) => l.assetId).map((l) => l.assetId), posted.lines.filter((l) => l.assetId).map((l) => l.to!.locationId)],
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

  async createStockOut(actor: AuthUser, dto: CreateStockOutDto, idempotencyKey: string, link?: RepairLink): Promise<CreateResult> {
    const requesterId = (dto.requesterId ?? actor.id).toLowerCase();
    const assetOnly = isAssetOnly(actor, 'stock.out.create');
    const fullIssuer = hasPermission(actor, 'stock.out.create') || assetOnly;
    const partsIssuer = !fullIssuer && link?.partsIssuer === true && hasPermission(actor, 'repair.parts.issue');
    if (partsIssuer) {
      if (requesterId !== actor.id) throw new AppException('SELF_SERVICE_ONLY');
    } else if (!fullIssuer) {
      if (!hasPermission(actor, 'stock.out.self')) throw new AppException('FORBIDDEN');
      if (requesterId !== actor.id) throw new AppException('SELF_SERVICE_ONLY');
    }
    if (!canAccessWarehouse(actor, dto.warehouseId, 'operate')) throw new AppException('WAREHOUSE_ACCESS_DENIED');
    const hash = requestHash('STOCK_OUT', dto);

    const outcome = await this.db.withTransaction(async (client) => {
      const replayId = await this.engine.claimIdempotencyKey(client, idempotencyKey, hash, actor.id);
      if (replayId) return { id: replayId, replayed: true };
      if (link) await link.check(client);

      const settings = await loadStockSettings(client);
      if (!fullIssuer && !partsIssuer && !settings.employeeSelfService) throw new AppException('SELF_SERVICE_DISABLED');
      const transactionDate = await this.support.resolveDate(client, dto.transactionDate, settings);
      const warehouseId = await this.support.lockWarehouse(client, dto.warehouseId);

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

      const products = await this.support.loadProducts(client, dto.lines.map((l) => l.productId));
      if (assetOnly) assertAssetLines(dto.lines.map((l) => isSerialized(products.get(l.productId.toLowerCase()))));
      const issues: ValidationIssue[] = [];
      dto.lines.forEach((line, i) => {
        const product = this.support.requireProduct(products, line.productId, `lines.${i}.productId`);
        if (product.tracking_type === 'SERIALIZED') {
          if (!line.assetId) issues.push({ field: `lines.${i}.assetId`, messages: ['assetId is required for serialized products'] });
          if (line.quantity !== undefined && !new Decimal(line.quantity).equals(1)) issues.push({ field: `lines.${i}.quantity`, messages: ['a serialized line is always quantity 1'] });
        } else {
          if (line.assetId) issues.push({ field: `lines.${i}.assetId`, messages: ['assetId is only for serialized products'] });
          if (!line.fromLocationId) issues.push({ field: `lines.${i}.fromLocationId`, messages: ['fromLocationId is required'] });
          if (line.quantity === undefined) issues.push({ field: `lines.${i}.quantity`, messages: ['quantity is required'] });
          else if (!this.support.quantityAllowed(product, new Decimal(line.quantity))) issues.push({ field: `lines.${i}.quantity`, messages: ['quantity must be a whole number for this unit'] });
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
      const assets = await this.support.lockAssets(client, [...assetLines.keys()]);
      const locations = await this.support.loadLocations(client, dto.lines.map((l) => l.fromLocationId).filter((id): id is string => Boolean(id)));
      const lines: EngineLine[] = dto.lines.map((line, i) => {
        const product = products.get(line.productId.toLowerCase())!;
        if (product.tracking_type === 'SERIALIZED') {
          const asset = assets.get(line.assetId!.toLowerCase());
          if (!asset || asset.product_id !== product.id || asset.status !== 'IN_STOCK' || asset.warehouse_id !== warehouseId || !asset.location_id) {
            throw new AppException('ASSET_NOT_AVAILABLE', { details: { lines: [i], assetId: line.assetId, status: asset?.status ?? null } });
          }
          return { requestIndex: i, productId: product.id, from: { warehouseId, locationId: asset.location_id }, quantity: '1', assetId: asset.id, serialNumber: asset.serial_number, remarks: line.remarks ?? null, lotId: line.lotId ?? null };
        }
        const location = this.support.requireSlot(locations, line.fromLocationId!, warehouseId, `lines.${i}.fromLocationId`, false);
        return { requestIndex: i, productId: product.id, from: { warehouseId, locationId: location.id }, quantity: new Decimal(line.quantity!).toFixed(), remarks: line.remarks ?? null, lotId: line.lotId ?? null };
      });

      const balances = await this.engine.lockBalances(client, touchedKeys(lines));
      this.support.assertAvailable(lines, balances);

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
        repairId: link?.repairId ?? null,
        actorId: actor.id,
      });
      const posted = await this.engine.postLines(client, header, actor.id, lines, balances);

      for (const line of posted.lines) {
        if (!line.assetId) continue;
        if (link) {
          // Option A: a serialized spare part goes into the repaired asset and leaves the books (no holder,
          // no assignment). Returning it unused, or reversing this issue, puts it back on the shelf.
          const asset = assets.get(line.assetId)!;
          await client.query(
            `UPDATE assets SET status = 'RETIRED', location_id = NULL, retired_at = now(), retirement_code = 'USED_IN_REPAIR', retirement_note = $3,
                               version = version + 1, updated_by = $2
              WHERE id = $1`,
            [line.assetId, actor.id, link.repairNo ?? dto.referenceDocNo ?? null],
          );
          await this.support.assetHistory(client, actor.id, [
            {
              assetId: line.assetId,
              eventType: 'RETIRED',
              fromStatus: 'IN_STOCK',
              toStatus: 'RETIRED',
              fromWarehouseId: warehouseId,
              fromLocationId: line.from!.locationId,
              condition: asset.condition,
              transactionId: header.id,
              details: { transactionNo: header.transactionNo, retirementCode: 'USED_IN_REPAIR', repairId: link.repairId, repairNo: link.repairNo ?? null },
            },
          ]);
          continue;
        }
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
            line.from!.locationId,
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
            ...(link ? { repairId: link.repairId } : {}),
            lines: posted.lines.length,
            assetsAssigned: link ? 0 : posted.lines.filter((l) => l.assetId).length,
            ...(link ? { partsUsed: posted.lines.filter((l) => l.assetId).length } : {}),
            totalQuantity: posted.totalQuantity,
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
    // The user id is bound only when a condition uses it: an unreferenced parameter fails the query.
    let selfParam: string | undefined;
    const self = (): string => {
      if (!selfParam) {
        params.push(user.id);
        selfParam = `$${params.length}`;
      }
      return selfParam;
    };
    const scope = this.viewScope(user);
    if (scope === 'ALL') {
      // unrestricted
    } else if (scope.length) {
      params.push(scope);
      const scopeParam = `$${params.length}`;
      where.push(`(t.warehouse_id = ANY(${scopeParam}::uuid[]) OR t.to_warehouse_id = ANY(${scopeParam}::uuid[]) OR t.requester_id = ${self()} OR t.created_by = ${self()})`);
    } else {
      where.push(`(t.requester_id = ${self()} OR t.created_by = ${self()})`);
    }
    if (query.mine) where.push(`(t.requester_id = ${self()} OR t.created_by = ${self()})`);
    if (query.type) add((p) => `t.transaction_type = ${p}::transaction_type`, query.type);
    if (query.status) add((p) => `t.status = ${p}::transaction_status`, query.status);
    if (query.warehouseId) add((p) => `(t.warehouse_id = ${p} OR t.to_warehouse_id = ${p})`, query.warehouseId);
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
              trim_scale(i.quantity)::text AS quantity,
              to_char(aa.expected_return_at, 'YYYY-MM-DD') AS expected_return_at, i.condition, i.reference_item_id,
              trim_scale(i.returned_quantity)::text AS returned_quantity, sa.reason_code,
              trim_scale(sa.qty_before)::text AS qty_before, trim_scale(sa.qty_after)::text AS qty_after, i.remarks,
              lt.id AS lot_id, lt.lot_no::text AS lot_no
         FROM stock_transaction_items i
         JOIN products p ON p.id = i.product_id
         JOIN units u ON u.id = p.unit_id
         LEFT JOIN assets a ON a.id = i.asset_id
         LEFT JOIN warehouse_locations fl ON fl.id = i.from_location_id
         LEFT JOIN warehouse_locations tl ON tl.id = i.to_location_id
         LEFT JOIN asset_assignments aa ON aa.issue_item_id = i.id
         LEFT JOIN stock_adjustments sa ON sa.transaction_item_id = i.id
         LEFT JOIN LATERAL (SELECT lg.lot_id FROM stock_ledger lg WHERE lg.transaction_item_id = i.id AND lg.lot_id IS NOT NULL
                             ORDER BY lg.entry_no LIMIT 1) il ON true
         LEFT JOIN lots lt ON lt.id = il.lot_id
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
      canReverse: this.canReverse(user, row),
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

  private canViewDocument(user: AuthUser, row: Pick<ListRow, 'warehouse_id' | 'to_warehouse_id' | 'requester_id' | 'created_by'>): boolean {
    if (row.requester_id === user.id || row.created_by === user.id) return true;
    if (!hasPermission(user, 'warehouse.read')) return false;
    return canAccessWarehouse(user, row.warehouse_id, 'view') || (row.to_warehouse_id !== null && canAccessWarehouse(user, row.to_warehouse_id, 'view'));
  }

  private canManageAttachments(user: AuthUser, row: Pick<ListRow, 'warehouse_id' | 'created_by' | 'transaction_type'>): boolean {
    if (row.created_by === user.id) return true;
    return hasPermission(user, CREATE_PERMISSION[row.transaction_type]) && canAccessWarehouse(user, row.warehouse_id, 'operate');
  }

  /** stock.reverse + adjust access to every warehouse the document moved stock in. */
  private canReverse(user: AuthUser, row: Pick<ListRow, 'warehouse_id' | 'to_warehouse_id' | 'transaction_type' | 'status'>): boolean {
    if (row.status !== 'POSTED' || row.transaction_type === 'REVERSAL' || !hasPermission(user, 'stock.reverse')) return false;
    return canAccessWarehouse(user, row.warehouse_id, 'adjust') && (row.to_warehouse_id === null || canAccessWarehouse(user, row.to_warehouse_id, 'adjust'));
  }

  /** Lot numbers given on a receipt must be new for their product, and not repeated in the document. */
  private async assertLotNumbersFree(client: TxClient, lines: ReadonlyArray<{ productId: string; lotNo?: string | null }>): Promise<void> {
    const issues: ValidationIssue[] = [];
    const seen = new Set<string>();
    const wanted: { index: number; productId: string; lotNo: string }[] = [];
    lines.forEach((line, i) => {
      if (!line.lotNo) return;
      const key = `${line.productId.toLowerCase()}:${line.lotNo.toLowerCase()}`;
      if (seen.has(key)) issues.push({ field: `lines.${i}.lotNo`, messages: [`lot ${line.lotNo} is repeated in this document`] });
      seen.add(key);
      wanted.push({ index: i, productId: line.productId.toLowerCase(), lotNo: line.lotNo });
    });
    if (wanted.length) {
      const { rows } = await client.query<{ product_id: string; lot_no: string }>(
        `SELECT l.product_id, l.lot_no::text AS lot_no FROM lots l
           JOIN unnest($1::uuid[], $2::citext[]) AS k(product_id, lot_no) ON l.product_id = k.product_id AND l.lot_no = k.lot_no`,
        [wanted.map((w) => w.productId), wanted.map((w) => w.lotNo)],
      );
      for (const w of wanted) {
        if (rows.some((r) => r.product_id === w.productId && r.lot_no.toLowerCase() === w.lotNo.toLowerCase())) {
          issues.push({ field: `lines.${w.index}.lotNo`, messages: [`lot ${w.lotNo} already exists for this product`] });
        }
      }
    }
    if (issues.length) throw new AppException('LOT_NO_TAKEN', { details: issues });
  }

  private async assertSerialsUnused(client: TxClient, assets: ReadonlyArray<{ requestIndex: number; productId: string; serial: string }>): Promise<void> {
    if (!assets.length) return;
    const { rows } = await client.query<{ product_id: string; serial_number: string }>(
      `SELECT a.product_id, a.serial_number::text AS serial_number
         FROM assets a JOIN unnest($1::uuid[], $2::citext[]) AS k(product_id, serial) ON a.product_id = k.product_id AND a.serial_number = k.serial
        WHERE a.voided_at IS NULL`,
      [assets.map((a) => a.productId), assets.map((a) => a.serial)],
    );
    if (!rows.length) return;
    const taken = new Set(rows.map((r) => `${r.product_id}:${r.serial_number.toLowerCase()}`));
    const duplicates = assets.filter((a) => taken.has(`${a.productId}:${a.serial.toLowerCase()}`));
    throw new AppException('DUPLICATE_SERIAL', { details: { serials: duplicates.map((d) => ({ line: d.requestIndex, serialNumber: d.serial })) } });
  }

  private async createAssets(
    client: TxClient,
    transactionId: string,
    warehouseId: string,
    supplierId: string | null,
    receiptDate: string,
    actorId: string,
    assets: ReadonlyArray<{ productId: string; serial: string; locationId: string; warrantyStart: string | null; warrantyEnd: string | null }>,
  ): Promise<Map<string, string>> {
    if (!assets.length) return new Map();
    const { rows } = await client.query<{ id: string; product_id: string; serial_number: string }>(
      `INSERT INTO assets(asset_code, product_id, serial_number, qr_code, status, condition, warehouse_id, location_id, supplier_id,
                          receipt_transaction_id, purchase_date, warranty_start, warranty_end, created_by, updated_by)
       SELECT k.code, k.product_id, k.serial, 'AST:' || k.code, 'IN_STOCK', 'NEW', $1, k.location_id, $2, $3, $4::date,
              COALESCE(k.warranty_start::date, $4::date),
              COALESCE(k.warranty_end::date,
                       CASE WHEN p.warranty_months IS NULL THEN NULL
                            ELSE (COALESCE(k.warranty_start::date, $4::date) + make_interval(months => p.warranty_months))::date END),
              $5, $5
         FROM (SELECT u.*, fn_next_document_no('AST', '') AS code  -- volatile: one number per row
                 FROM unnest($6::uuid[], $7::text[], $8::uuid[], $9::text[], $10::text[]) WITH ORDINALITY
                      AS u(product_id, serial, location_id, warranty_end, warranty_start, ord)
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
        assets.map((a) => a.warrantyEnd),
        assets.map((a) => a.warrantyStart),
      ],
    );
    return new Map(rows.map((r) => [`${r.product_id}:${r.serial_number.toLowerCase()}`, r.id]));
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
  expected_return_at: string | null;
  condition: StockTransactionItemDto['condition'];
  reference_item_id: string | null;
  returned_quantity: string;
  reason_code: string | null;
  qty_before: string | null;
  qty_after: string | null;
  remarks: string | null;
  lot_id: string | null;
  lot_no: string | null;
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
    toWarehouseId: r.to_warehouse_id,
    toWarehouseCode: r.to_warehouse_code,
    toWarehouseName: r.to_warehouse_name,
    toWarehouseNameTh: r.to_warehouse_name_th,
    referenceTransactionId: r.reference_transaction_id,
    referenceTransactionNo: r.reference_transaction_no,
    reversalOfId: r.reversal_of_id,
    reversalOfNo: r.reversal_of_no,
    reversalReason: r.reversal_reason,
    reversedById: r.reversed_by_id,
    reversedByNo: r.reversed_by_no,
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
    lotId: r.lot_id,
    lotNo: r.lot_no,
    expectedReturnAt: r.expected_return_at,
    condition: r.condition,
    referenceItemId: r.reference_item_id,
    returnedQuantity: r.returned_quantity,
    reasonCode: r.reason_code,
    qtyBefore: r.qty_before,
    qtyAfter: r.qty_after,
    remarks: r.remarks,
  };
}
