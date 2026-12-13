// File: backend/src/modules/stock/stock-movements.service.ts
// Transfers (slot -> slot, warehouse -> warehouse), returns of issued goods and manual adjustments.
// Every document posts through the Stock Engine in one DB transaction; lock order is always
// assets (by id) -> issued lines (by id, returns) -> balances (by product, location).
import { Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import { AuditService } from '../../common/audit/audit.service';
import { accessibleWarehouseIds, AuthUser, canAccessWarehouse, hasPermission, isAssetOnly } from '../../common/auth/auth-user';
import { AppException } from '../../common/errors/app-exception';
import { likePattern } from '../../common/pagination/sort';
import { DatabaseService, TxClient } from '../../database/database.service';
import { fieldError } from '../master-data/shared';
import { CreateAdjustmentDto, CreateReturnDto, CreateTransferDto, ReturnableItemDto, ReturnableQueryDto } from './dto/stock-movement.dto';
import { StockWarningDto } from './dto/stock-document.dto';
import { CreateResult, StockDocumentsService, type RepairLink } from './stock-documents.service';
import { balanceKey, EngineLine, StockEngine, touchedKeys } from './stock-engine.service';
import { REPAIR_ASSET_STATUSES, SHELF_ASSET_STATUSES, shelfStatus, TRANSFERABLE_FROM, USED_IN_REPAIR } from '../assets/asset-rules';
import { assertAssetLines, isSerialized, loadStockSettings, requestHash } from './stock-rules';
import { AssetHistoryEntry, LockedAsset, StockSupport, ValidationIssue } from './stock-support.service';

/** Assets that can be counted lost by an adjustment: in the store, on their slot. */
const SHELF_STATUSES: readonly string[] = SHELF_ASSET_STATUSES;
/** Assets a transfer moves without an override: in the store or back from repair (on their slot). */
const TRANSFERABLE: readonly string[] = TRANSFERABLE_FROM;
/** Assets in repair on their slot: a transfer moves them only with asset.override and a reason. */
const IN_REPAIR: readonly string[] = REPAIR_ASSET_STATUSES.filter((s) => s !== 'REPAIRED');

interface IssuedLineRow {
  id: string;
  transaction_id: string;
  transaction_no: string;
  transaction_type: string;
  status: string;
  requester_id: string | null;
  product_id: string;
  asset_id: string | null;
  quantity: string;
  returned_quantity: string;
  repair_id: string | null;
}

@Injectable()
export class StockMovementsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly engine: StockEngine,
    private readonly support: StockSupport,
    private readonly audit: AuditService,
    private readonly documents: StockDocumentsService,
  ) {}

  // ------------------------------------------------------------------------------------------ transfer

  async createTransfer(actor: AuthUser, dto: CreateTransferDto, idempotencyKey: string): Promise<CreateResult> {
    if (!canAccessWarehouse(actor, dto.fromWarehouseId, 'operate') || !canAccessWarehouse(actor, dto.toWarehouseId, 'operate')) {
      throw new AppException('WAREHOUSE_ACCESS_DENIED');
    }
    const hash = requestHash('TRANSFER', dto);

    const outcome = await this.db.withTransaction(async (client) => {
      const replayId = await this.engine.claimIdempotencyKey(client, idempotencyKey, hash, actor.id);
      if (replayId) return { id: replayId, replayed: true, warnings: [] as StockWarningDto[] };

      const settings = await loadStockSettings(client);
      const transactionDate = await this.support.resolveDate(client, dto.transactionDate, settings);
      await this.support.lockWarehouses(client, [
        { id: dto.fromWarehouseId, field: 'fromWarehouseId' },
        { id: dto.toWarehouseId, field: 'toWarehouseId' },
      ]);
      const fromWarehouseId = dto.fromWarehouseId.toLowerCase();
      const toWarehouseId = dto.toWarehouseId.toLowerCase();

      const products = await this.support.loadProducts(client, dto.lines.map((l) => l.productId));
      if (isAssetOnly(actor, 'stock.transfer.create')) assertAssetLines(dto.lines.map((l) => isSerialized(products.get(l.productId.toLowerCase()))));
      const issues: ValidationIssue[] = [];
      const assetLines = new Map<string, number>();
      dto.lines.forEach((line, i) => {
        const product = this.support.requireProduct(products, line.productId, `lines.${i}.productId`, false);
        if (product.tracking_type === 'SERIALIZED') {
          if (!line.assetId) issues.push({ field: `lines.${i}.assetId`, messages: ['assetId is required for serialized products'] });
          if (line.quantity !== undefined && !new Decimal(line.quantity).equals(1)) issues.push({ field: `lines.${i}.quantity`, messages: ['a serialized line is always quantity 1'] });
          if (line.assetId) {
            const id = line.assetId.toLowerCase();
            if (assetLines.has(id)) issues.push({ field: `lines.${i}.assetId`, messages: ['the same asset appears twice in this document'] });
            else assetLines.set(id, i);
          }
        } else {
          if (line.assetId) issues.push({ field: `lines.${i}.assetId`, messages: ['assetId is only for serialized products'] });
          if (!line.fromLocationId) issues.push({ field: `lines.${i}.fromLocationId`, messages: ['fromLocationId is required'] });
          if (line.quantity === undefined) issues.push({ field: `lines.${i}.quantity`, messages: ['quantity is required'] });
          else if (!this.support.quantityAllowed(product, new Decimal(line.quantity))) issues.push({ field: `lines.${i}.quantity`, messages: ['quantity must be a whole number for this unit'] });
        }
      });
      if (issues.length) throw new AppException('VALIDATION_ERROR', { details: issues });

      const assets = await this.support.lockAssets(client, [...assetLines.keys()]);
      const locations = await this.support.loadLocations(client, [
        ...dto.lines.map((l) => l.toLocationId),
        ...dto.lines.map((l) => l.fromLocationId ?? ''),
        ...[...assets.values()].map((a) => a.location_id ?? ''),
      ]);
      const lines: EngineLine[] = dto.lines.map((line, i) => {
        const product = products.get(line.productId.toLowerCase())!;
        const to = this.support.requireSlot(locations, line.toLocationId, toWarehouseId, `lines.${i}.toLocationId`, true);
        let fromLocationId: string;
        let asset: LockedAsset | undefined;
        if (product.tracking_type === 'SERIALIZED') {
          asset = assets.get(line.assetId!.toLowerCase());
          const movable = asset && (TRANSFERABLE.includes(asset.status) || IN_REPAIR.includes(asset.status));
          if (!asset || !movable || asset.product_id !== product.id || asset.warehouse_id !== fromWarehouseId || !asset.location_id) {
            throw new AppException('ASSET_NOT_AVAILABLE', { details: { lines: [i], assetId: line.assetId, status: asset?.status ?? null } });
          }
          // Moving an asset that is being repaired is an exception: asset.override and a written reason.
          if (IN_REPAIR.includes(asset.status) && (!hasPermission(actor, 'asset.override') || !dto.overrideReason)) {
            throw new AppException('ASSET_IN_REPAIR', { details: { lines: [i], assetId: asset.id, assetCode: asset.asset_code, status: asset.status } });
          }
          fromLocationId = asset.location_id;
        } else {
          fromLocationId = this.support.requireSlot(locations, line.fromLocationId!, fromWarehouseId, `lines.${i}.fromLocationId`, false).id;
        }
        if (fromLocationId === to.id) throw fieldError(`lines.${i}.toLocationId`, 'toLocationId must differ from the slot the goods leave');
        return {
          requestIndex: i,
          productId: product.id,
          quantity: asset ? '1' : new Decimal(line.quantity!).toFixed(),
          from: { warehouseId: fromWarehouseId, locationId: fromLocationId },
          to: { warehouseId: toWarehouseId, locationId: to.id },
          assetId: asset?.id ?? null,
          serialNumber: asset?.serial_number ?? null,
          remarks: line.remarks ?? null,
          lotId: line.lotId ?? null,
        };
      });

      // A slot that both gives and receives the same product would make the outcome depend on the
      // order of the lines: refuse it (move the goods in two documents instead).
      const sources = new Map(lines.map((l) => [balanceKey(l.productId, l.from!.locationId), l.requestIndex]));
      const clash = lines.filter((l) => sources.has(balanceKey(l.productId, l.to!.locationId)));
      if (clash.length) {
        throw new AppException('VALIDATION_ERROR', {
          details: clash.map((l) => ({
            field: `lines.${l.requestIndex}.toLocationId`,
            messages: ['this slot is also a source of the same product in this transfer; split it into two documents'],
          })),
        });
      }

      const balances = await this.engine.lockBalances(client, touchedKeys(lines));
      this.support.assertAvailable(lines, balances);
      const warnings = await this.support.checkCapacity(client, settings, products, locations, lines);

      const header = await this.engine.createHeader(client, {
        type: 'TRANSFER',
        idempotencyKey,
        requestHash: hash,
        transactionDate,
        warehouseId: fromWarehouseId,
        toWarehouseId,
        referenceDocNo: dto.referenceDocNo ?? null,
        remarks: dto.remarks ?? null,
        actorId: actor.id,
      });
      const posted = await this.engine.postLines(client, header, actor.id, lines, balances);

      const history: AssetHistoryEntry[] = [];
      for (const line of posted.lines) {
        if (!line.assetId) continue;
        const asset = assets.get(line.assetId)!;
        await client.query(`UPDATE assets SET warehouse_id = $2, location_id = $3, version = version + 1, updated_by = $4 WHERE id = $1`, [
          asset.id,
          toWarehouseId,
          line.to!.locationId,
          actor.id,
        ]);
        const override = IN_REPAIR.includes(asset.status);
        if (override) {
          // The active repair request follows its asset to the new warehouse.
          await client.query(`UPDATE repair_requests SET warehouse_id = $2, version = version + 1 WHERE asset_id = $1 AND status NOT IN ('CLOSED', 'CANCELLED')`, [
            asset.id,
            toWarehouseId,
          ]);
        }
        history.push({
          assetId: asset.id,
          eventType: 'TRANSFERRED',
          fromStatus: asset.status,
          toStatus: asset.status,
          fromWarehouseId,
          toWarehouseId,
          fromLocationId: line.from!.locationId,
          toLocationId: line.to!.locationId,
          condition: asset.condition,
          transactionId: header.id,
          details: { transactionNo: header.transactionNo, ...(override ? { overrideReason: dto.overrideReason } : {}) },
        });
      }
      await this.support.assetHistory(client, actor.id, history);
      await this.audit.record(
        {
          action: 'TRANSFER.POST',
          entityType: 'stock_transactions',
          entityId: header.id,
          warehouseId: fromWarehouseId,
          newValues: {
            transactionNo: header.transactionNo,
            transactionDate,
            fromWarehouseId,
            toWarehouseId,
            lines: posted.lines.length,
            assetsMoved: history.length,
            totalQuantity: posted.totalQuantity,
            overrideReason: history.some((h) => h.details?.overrideReason) ? dto.overrideReason : undefined,
            warnings: warnings.map((w) => w.code),
          },
          actorId: actor.id,
        },
        client,
      );
      return { id: header.id, replayed: false, warnings };
    });

    const document = await this.documents.findOne(actor, outcome.id);
    document.warnings = outcome.warnings;
    return { document, replayed: outcome.replayed };
  }

  // -------------------------------------------------------------------------------------------- return

  async createReturn(actor: AuthUser, dto: CreateReturnDto, idempotencyKey: string, link?: RepairLink): Promise<CreateResult> {
    if (!canAccessWarehouse(actor, dto.warehouseId, 'operate')) throw new AppException('WAREHOUSE_ACCESS_DENIED');
    const hash = requestHash('RETURN', dto);
    const requesterId = dto.requesterId.toLowerCase();

    const outcome = await this.db.withTransaction(async (client) => {
      const replayId = await this.engine.claimIdempotencyKey(client, idempotencyKey, hash, actor.id);
      if (replayId) return { id: replayId, replayed: true, warnings: [] as StockWarningDto[] };
      if (link) await link.check(client);

      const settings = await loadStockSettings(client);
      const transactionDate = await this.support.resolveDate(client, dto.transactionDate, settings);
      const warehouseId = await this.support.lockWarehouse(client, dto.warehouseId);
      const { rows: requesters } = await client.query<{ id: string; department_id: string | null }>('SELECT id, department_id FROM users WHERE id = $1', [requesterId]);
      if (!requesters[0]) throw fieldError('requesterId', 'requesterId does not exist');

      // First (unlocked) read: which assets to lock. Everything is checked again after locking.
      const referenceIds = [...new Set(dto.lines.map((l) => l.referenceItemId.toLowerCase()))];
      const preview = await this.issuedLines(client, referenceIds, false);
      const issues: ValidationIssue[] = [];
      dto.lines.forEach((line, i) => {
        const ref = preview.get(line.referenceItemId.toLowerCase());
        if (!ref || ref.transaction_type !== 'STOCK_OUT' || ref.requester_id !== requesterId) {
          issues.push({ field: `lines.${i}.referenceItemId`, messages: ['referenceItemId is not an issued line of this requester'] });
        }
      });
      if (issues.length) throw new AppException('VALIDATION_ERROR', { details: issues });
      if (isAssetOnly(actor, 'stock.return.create')) assertAssetLines(dto.lines.map((l) => Boolean(preview.get(l.referenceItemId.toLowerCase())!.asset_id)));
      const products = await this.support.loadProducts(client, [...preview.values()].map((r) => r.product_id));

      const assetIds = [...preview.values()].map((r) => r.asset_id).filter((id): id is string => Boolean(id));
      const assets = await this.support.lockAssets(client, assetIds);
      const refs = await this.issuedLines(client, referenceIds, true);

      const assetSeen = new Set<string>();
      const requestedByRef = new Map<string, { qty: Decimal; lines: number[] }>();
      dto.lines.forEach((line, i) => {
        const ref = refs.get(line.referenceItemId.toLowerCase())!;
        const product = products.get(ref.product_id)!;
        if (ref.status !== 'POSTED') {
          issues.push({ field: `lines.${i}.referenceItemId`, messages: [`issue ${ref.transaction_no} is ${ref.status}`] });
          return;
        }
        let qty: Decimal;
        if (ref.asset_id) {
          if (line.quantity !== undefined && !new Decimal(line.quantity).equals(1)) issues.push({ field: `lines.${i}.quantity`, messages: ['a serialized line is always quantity 1'] });
          if (assetSeen.has(ref.asset_id)) issues.push({ field: `lines.${i}.referenceItemId`, messages: ['the same asset appears twice in this document'] });
          assetSeen.add(ref.asset_id);
          qty = new Decimal(1);
        } else {
          if (line.quantity === undefined) {
            issues.push({ field: `lines.${i}.quantity`, messages: ['quantity is required'] });
            return;
          }
          qty = new Decimal(line.quantity);
          if (!this.support.quantityAllowed(product, qty)) {
            issues.push({ field: `lines.${i}.quantity`, messages: ['quantity must be a whole number for this unit'] });
            return;
          }
        }
        const entry = requestedByRef.get(ref.id) ?? { qty: new Decimal(0), lines: [] };
        entry.qty = entry.qty.plus(qty);
        entry.lines.push(i);
        requestedByRef.set(ref.id, entry);
      });
      if (issues.length) throw new AppException('VALIDATION_ERROR', { details: issues });

      for (const [refId, entry] of requestedByRef) {
        const ref = refs.get(refId)!;
        const remaining = new Decimal(ref.quantity).minus(ref.returned_quantity);
        if (entry.qty.greaterThan(remaining)) {
          throw new AppException('RETURN_EXCEEDS_ISSUED', {
            details: { lines: entry.lines, referenceItemId: refId, transactionNo: ref.transaction_no, remaining: remaining.toFixed(), requested: entry.qty.toFixed() },
          });
        }
      }

      // Serialized: the asset must still be with the requester under exactly this issue — or, a spare part of a
      // repair (decision A), still retired as USED_IN_REPAIR by this issue.
      const assignments = new Map<string, { id: string; department_id: string | null }>();
      const usedParts = new Set<string>();
      for (const [i, line] of dto.lines.entries()) {
        const ref = refs.get(line.referenceItemId.toLowerCase())!;
        if (!ref.asset_id) continue;
        const asset = assets.get(ref.asset_id);
        if (ref.repair_id) {
          if (!asset || asset.status !== 'RETIRED' || asset.retirement_code !== USED_IN_REPAIR) {
            throw new AppException('ASSET_NOT_RETURNABLE', { details: { lines: [i], assetId: ref.asset_id, status: asset?.status ?? null } });
          }
          usedParts.add(asset.id);
          continue;
        }
        const { rows } = await client.query<{ id: string; department_id: string | null }>(
          `SELECT id, department_id FROM asset_assignments
            WHERE asset_id = $1 AND issue_item_id = $2 AND returned_at IS NULL FOR UPDATE`,
          [ref.asset_id, ref.id],
        );
        if (!asset || asset.status !== 'ASSIGNED' || asset.current_holder_id !== requesterId || !rows[0]) {
          throw new AppException('ASSET_NOT_RETURNABLE', { details: { lines: [i], assetId: ref.asset_id, status: asset?.status ?? null } });
        }
        assignments.set(ref.asset_id, rows[0]);
      }

      const locations = await this.support.loadLocations(client, dto.lines.map((l) => l.toLocationId));
      const lines: EngineLine[] = dto.lines.map((line, i) => {
        const ref = refs.get(line.referenceItemId.toLowerCase())!;
        const slot = this.support.requireSlot(locations, line.toLocationId, warehouseId, `lines.${i}.toLocationId`, true);
        const asset = ref.asset_id ? assets.get(ref.asset_id)! : undefined;
        return {
          requestIndex: i,
          productId: ref.product_id,
          quantity: asset ? '1' : new Decimal(line.quantity!).toFixed(),
          to: { warehouseId, locationId: slot.id },
          assetId: asset?.id ?? null,
          serialNumber: asset?.serial_number ?? null,
          referenceItemId: ref.id,
          condition: line.condition,
          remarks: line.remarks ?? null,
        };
      });

      const balances = await this.engine.lockBalances(client, touchedKeys(lines));
      const warnings = await this.support.checkCapacity(client, settings, products, locations, lines);
      const issueDocs = new Set([...requestedByRef.keys()].map((id) => refs.get(id)!.transaction_id));
      const header = await this.engine.createHeader(client, {
        type: 'RETURN',
        idempotencyKey,
        requestHash: hash,
        transactionDate,
        warehouseId,
        requesterId,
        departmentId: requesters[0].department_id,
        referenceTransactionId: issueDocs.size === 1 ? [...issueDocs][0] : null,
        referenceDocNo: dto.referenceDocNo ?? null,
        remarks: dto.remarks ?? null,
        repairId: link?.repairId ?? null,
        actorId: actor.id,
      });
      const posted = await this.engine.postLines(client, header, actor.id, lines, balances);

      for (const [refId, entry] of requestedByRef) {
        await client.query('UPDATE stock_transaction_items SET returned_quantity = returned_quantity + $2::numeric WHERE id = $1', [refId, entry.qty.toFixed(4)]);
      }

      const history: AssetHistoryEntry[] = [];
      for (const line of posted.lines) {
        if (!line.assetId) continue;
        const asset = assets.get(line.assetId)!;
        // Phase 4: a returned asset is IN_STOCK, or DAMAGED when returned DAMAGED / BROKEN (cannot be issued again).
        const status = shelfStatus(dto.lines[line.requestIndex].condition);
        if (usedParts.has(asset.id)) {
          // An unused serialized spare part comes back from USED_IN_REPAIR to the shelf.
          await client.query(
            `UPDATE assets SET status = $2, condition = $3, warehouse_id = $4, location_id = $5, retired_at = NULL, retirement_code = NULL,
                               retirement_note = NULL, version = version + 1, updated_by = $6
              WHERE id = $1`,
            [asset.id, status, line.condition, warehouseId, line.to!.locationId, actor.id],
          );
          history.push({
            assetId: asset.id,
            eventType: 'RETURNED',
            fromStatus: 'RETIRED',
            toStatus: status,
            toWarehouseId: warehouseId,
            toLocationId: line.to!.locationId,
            condition: line.condition,
            transactionId: header.id,
            details: { transactionNo: header.transactionNo, remarks: line.remarks ?? null, previousCondition: asset.condition, retirementCode: USED_IN_REPAIR },
          });
          continue;
        }
        await client.query(
          `UPDATE assets SET status = $2, condition = $3, warehouse_id = $4, location_id = $5, current_holder_id = NULL, current_department_id = NULL,
                             version = version + 1, updated_by = $6
            WHERE id = $1`,
          [asset.id, status, line.condition, warehouseId, line.to!.locationId, actor.id],
        );
        const assignment = assignments.get(asset.id)!;
        await client.query(
          `UPDATE asset_assignments SET returned_at = now(), return_transaction_id = $2, received_by = $3, condition_on_return = $4 WHERE id = $1`,
          [assignment.id, header.id, actor.id, line.condition],
        );
        history.push({
          assetId: asset.id,
          eventType: 'RETURNED',
          fromStatus: 'ASSIGNED',
          toStatus: status,
          toWarehouseId: warehouseId,
          toLocationId: line.to!.locationId,
          fromHolderId: requesterId,
          condition: line.condition,
          transactionId: header.id,
          assignmentId: assignment.id,
          // previousCondition: what a reversal of this return restores
          details: { transactionNo: header.transactionNo, remarks: line.remarks ?? null, previousCondition: asset.condition },
        });
      }
      await this.support.assetHistory(client, actor.id, history);
      await this.audit.record(
        {
          action: 'RETURN.POST',
          entityType: 'stock_transactions',
          entityId: header.id,
          warehouseId,
          newValues: {
            transactionNo: header.transactionNo,
            transactionDate,
            requesterId,
            issues: [...issueDocs],
            ...(link ? { repairId: link.repairId } : {}),
            lines: posted.lines.length,
            assetsReturned: history.length,
            totalQuantity: posted.totalQuantity,
          },
          actorId: actor.id,
        },
        client,
      );
      return { id: header.id, replayed: false, warnings };
    });

    const document = await this.documents.findOne(actor, outcome.id);
    document.warnings = outcome.warnings;
    return { document, replayed: outcome.replayed };
  }

  /** Issued lines still (partly) out, of the issue warehouses the user can view. */
  async returnable(user: AuthUser, query: ReturnableQueryDto): Promise<ReturnableItemDto[]> {
    const params: unknown[] = [];
    const where = [`t.transaction_type = 'STOCK_OUT'`, `t.status = 'POSTED'`, `i.returned_quantity < i.quantity`];
    const add = (sql: (p: string) => string, value: unknown) => {
      params.push(value);
      where.push(sql(`$${params.length}`));
    };
    const scope = hasPermission(user, 'warehouse.read') ? accessibleWarehouseIds(user, 'view') : [];
    if (scope !== 'ALL') add((p) => `t.warehouse_id = ANY(${p}::uuid[])`, scope);
    if (query.requesterId) add((p) => `t.requester_id = ${p}`, query.requesterId);
    if (query.assetId) add((p) => `i.asset_id = ${p}`, query.assetId);
    if (isAssetOnly(user, 'stock.return.create')) where.push('i.asset_id IS NOT NULL');
    if (query.productId) add((p) => `i.product_id = ${p}`, query.productId);
    if (query.search?.trim()) {
      add(
        (p) => `(t.transaction_no ILIKE ${p} OR p.sku ILIKE ${p} OR p.name ILIKE ${p} OR p.name_th ILIKE ${p} OR a.asset_code ILIKE ${p} OR a.serial_number ILIKE ${p})`,
        likePattern(query.search),
      );
    }
    const { rows } = await this.db.query<{
      item_id: string;
      transaction_id: string;
      transaction_no: string;
      transaction_date: string;
      warehouse_id: string;
      warehouse_code: string;
      requester_id: string;
      requester_name: string;
      purpose: string | null;
      product_id: string;
      sku: string;
      product_name: string;
      product_name_th: string | null;
      tracking_type: 'QUANTITY' | 'SERIALIZED';
      unit_code: string;
      asset_id: string | null;
      asset_code: string | null;
      serial_number: string | null;
      from_location_id: string | null;
      from_location_code: string | null;
      quantity: string;
      returned_quantity: string;
      remaining_quantity: string;
      expected_return_at: string | null;
    }>(
      `SELECT i.id AS item_id, t.id AS transaction_id, t.transaction_no, to_char(t.transaction_date, 'YYYY-MM-DD') AS transaction_date,
              t.warehouse_id, w.code::text AS warehouse_code, t.requester_id, r.full_name AS requester_name, t.purpose,
              i.product_id, p.sku::text AS sku, p.name AS product_name, p.name_th AS product_name_th, p.tracking_type, u.code::text AS unit_code,
              i.asset_id, a.asset_code::text AS asset_code, i.serial_number, i.from_location_id, fl.full_code::text AS from_location_code,
              trim_scale(i.quantity)::text AS quantity, trim_scale(i.returned_quantity)::text AS returned_quantity,
              trim_scale(i.quantity - i.returned_quantity)::text AS remaining_quantity,
              to_char(aa.expected_return_at, 'YYYY-MM-DD') AS expected_return_at
         FROM stock_transaction_items i
         JOIN stock_transactions t ON t.id = i.transaction_id
         JOIN warehouses w ON w.id = t.warehouse_id
         JOIN users r ON r.id = t.requester_id
         JOIN products p ON p.id = i.product_id
         JOIN units u ON u.id = p.unit_id
         LEFT JOIN assets a ON a.id = i.asset_id
         LEFT JOIN warehouse_locations fl ON fl.id = i.from_location_id
         LEFT JOIN asset_assignments aa ON aa.issue_item_id = i.id AND aa.returned_at IS NULL
        WHERE ${where.join(' AND ')}
          AND (i.asset_id IS NULL OR aa.id IS NOT NULL)
        ORDER BY t.transaction_date DESC, t.transaction_no DESC, i.line_no
        LIMIT 200`,
      params,
    );
    return rows.map((r) => ({
      itemId: r.item_id,
      transactionId: r.transaction_id,
      transactionNo: r.transaction_no,
      transactionDate: r.transaction_date,
      warehouseId: r.warehouse_id,
      warehouseCode: r.warehouse_code,
      requesterId: r.requester_id,
      requesterName: r.requester_name,
      purpose: r.purpose,
      productId: r.product_id,
      sku: r.sku,
      productName: r.product_name,
      productNameTh: r.product_name_th,
      trackingType: r.tracking_type,
      unitCode: r.unit_code,
      assetId: r.asset_id,
      assetCode: r.asset_code,
      serialNumber: r.serial_number,
      fromLocationId: r.from_location_id,
      fromLocationCode: r.from_location_code,
      quantity: r.quantity,
      returnedQuantity: r.returned_quantity,
      remainingQuantity: r.remaining_quantity,
      expectedReturnAt: r.expected_return_at,
    }));
  }

  // ---------------------------------------------------------------------------------------- adjustment

  async createAdjustment(actor: AuthUser, dto: CreateAdjustmentDto, idempotencyKey: string): Promise<CreateResult> {
    if (!canAccessWarehouse(actor, dto.warehouseId, 'adjust')) throw new AppException('WAREHOUSE_ACCESS_DENIED');
    const hash = requestHash('ADJUSTMENT', dto);

    const outcome = await this.db.withTransaction(async (client) => {
      const replayId = await this.engine.claimIdempotencyKey(client, idempotencyKey, hash, actor.id);
      if (replayId) return { id: replayId, replayed: true, warnings: [] as StockWarningDto[] };

      const settings = await loadStockSettings(client);
      const transactionDate = await this.support.resolveDate(client, dto.transactionDate, settings);
      const warehouseId = await this.support.lockWarehouse(client, dto.warehouseId);
      const products = await this.support.loadProducts(client, dto.lines.map((l) => l.productId));

      const issues: ValidationIssue[] = [];
      const slotsSeen = new Map<string, number>();
      const assetLines = new Map<string, number>();
      dto.lines.forEach((line, i) => {
        const product = this.support.requireProduct(products, line.productId, `lines.${i}.productId`, false);
        const newQty = new Decimal(line.newQuantity);
        if (product.tracking_type === 'SERIALIZED') {
          if (!line.assetId) {
            issues.push({ field: `lines.${i}.assetId`, messages: ['assetId is required for serialized products'] });
            return;
          }
          const id = line.assetId.toLowerCase();
          if (assetLines.has(id)) issues.push({ field: `lines.${i}.assetId`, messages: ['the same asset appears twice in this document'] });
          assetLines.set(id, i);
          if (!newQty.equals(0) && !newQty.equals(1)) issues.push({ field: `lines.${i}.newQuantity`, messages: ['an asset line is 0 (lost) or 1 (found)'] });
          else if (newQty.equals(0) && line.reasonCode !== 'LOST') issues.push({ field: `lines.${i}.reasonCode`, messages: ['a lost asset needs reasonCode LOST (use retire / dispose to write off a damaged asset)'] });
          else if (newQty.equals(1) && line.reasonCode !== 'FOUND') issues.push({ field: `lines.${i}.reasonCode`, messages: ['a found asset needs reasonCode FOUND'] });
          if (newQty.equals(1) && !line.locationId) issues.push({ field: `lines.${i}.locationId`, messages: ['locationId (the slot the asset is put into) is required'] });
          if (line.expectedQuantity !== undefined) issues.push({ field: `lines.${i}.expectedQuantity`, messages: ['expectedQuantity is only for quantity products'] });
        } else {
          if (line.assetId) issues.push({ field: `lines.${i}.assetId`, messages: ['assetId is only for serialized products'] });
          if (!line.locationId) {
            issues.push({ field: `lines.${i}.locationId`, messages: ['locationId is required'] });
            return;
          }
          if (!newQty.isZero() && !this.support.quantityAllowed(product, newQty)) issues.push({ field: `lines.${i}.newQuantity`, messages: ['newQuantity must be a whole number for this unit'] });
          const key = balanceKey(product.id, line.locationId.toLowerCase());
          if (slotsSeen.has(key)) issues.push({ field: `lines.${i}.locationId`, messages: ['the same product and slot appear twice in this document'] });
          slotsSeen.set(key, i);
        }
      });
      if (issues.length) throw new AppException('VALIDATION_ERROR', { details: issues });

      const assets = await this.support.lockAssets(client, [...assetLines.keys()]);
      const locations = await this.support.loadLocations(client, dto.lines.map((l) => l.locationId ?? ''));

      // Assets first: where they leave from / go to.
      const assetMoves = new Map<number, { asset: LockedAsset; from?: string; to?: string }>();
      for (const [i, line] of dto.lines.entries()) {
        if (!line.assetId) continue;
        const asset = assets.get(line.assetId.toLowerCase());
        const lost = new Decimal(line.newQuantity).isZero();
        const ok =
          asset &&
          asset.product_id === products.get(line.productId.toLowerCase())!.id &&
          (lost
            ? SHELF_STATUSES.includes(asset.status) && asset.warehouse_id === warehouseId && asset.location_id
            : asset.status === 'RETIRED' && asset.retirement_code === 'LOST' && (asset.warehouse_id === null || asset.warehouse_id === warehouseId));
        if (!ok) throw new AppException('ASSET_NOT_AVAILABLE', { details: { lines: [i], assetId: line.assetId, status: asset?.status ?? null } });
        if (lost) {
          assetMoves.set(i, { asset: asset!, from: asset!.location_id! });
        } else {
          const slot = this.support.requireSlot(locations, line.locationId!, warehouseId, `lines.${i}.locationId`, true);
          assetMoves.set(i, { asset: asset!, to: slot.id });
        }
      }

      const quantityKeys = dto.lines
        .map((line, i) => ({ line, i }))
        .filter(({ line }) => !line.assetId)
        .map(({ line, i }) => {
          const slot = this.support.requireSlot(locations, line.locationId!, warehouseId, `lines.${i}.locationId`, false);
          return { productId: products.get(line.productId.toLowerCase())!.id, locationId: slot.id };
        });
      const assetKeys = [...assetMoves.values()].map((m) => ({ productId: m.asset.product_id, locationId: (m.from ?? m.to)! }));
      const balances = await this.engine.lockBalances(client, [...quantityKeys, ...assetKeys]);

      const lines: EngineLine[] = [];
      for (const [i, line] of dto.lines.entries()) {
        const product = products.get(line.productId.toLowerCase())!;
        const move = assetMoves.get(i);
        if (move) {
          lines.push({
            requestIndex: i,
            productId: product.id,
            quantity: '1',
            from: move.from ? { warehouseId, locationId: move.from } : null,
            to: move.to ? { warehouseId, locationId: move.to } : null,
            assetId: move.asset.id,
            serialNumber: move.asset.serial_number,
            remarks: line.reason,
          });
          continue;
        }
        const location = locations.get(line.locationId!.toLowerCase())!;
        const balance = balances.get(balanceKey(product.id, location.id));
        const before = balance?.quantity ?? new Decimal(0);
        if (line.expectedQuantity !== undefined && !before.equals(line.expectedQuantity)) {
          throw new AppException('BALANCE_CHANGED', { details: { lines: [i], productId: product.id, locationId: location.id, expected: new Decimal(line.expectedQuantity).toFixed(), actual: before.toFixed() } });
        }
        const diff = new Decimal(line.newQuantity).minus(before);
        if (diff.isZero()) throw fieldError(`lines.${i}.newQuantity`, `newQuantity equals the current quantity (${before.toFixed()})`);
        if (diff.greaterThan(0)) {
          if (!location.is_active) throw new AppException('LOCATION_INACTIVE', { details: [{ field: `lines.${i}.locationId`, messages: [`location ${location.full_code} is inactive`] }] });
          lines.push({ requestIndex: i, productId: product.id, quantity: diff.toFixed(), to: { warehouseId, locationId: location.id }, remarks: line.reason, lotId: line.lotId ?? null });
        } else {
          lines.push({ requestIndex: i, productId: product.id, quantity: diff.negated().toFixed(), from: { warehouseId, locationId: location.id }, remarks: line.reason, lotId: line.lotId ?? null });
        }
      }

      const warnings = await this.support.checkCapacity(client, settings, products, locations, lines);
      const header = await this.engine.createHeader(client, {
        type: 'ADJUSTMENT',
        idempotencyKey,
        requestHash: hash,
        transactionDate,
        warehouseId,
        referenceDocNo: dto.referenceDocNo ?? null,
        remarks: dto.remarks ?? null,
        actorId: actor.id,
      });
      const posted = await this.engine.postLines(client, header, actor.id, lines, balances);
      await this.recordAdjustments(
        client,
        header.id,
        actor.id,
        posted.lines.map((l) => ({ itemId: l.itemId, reasonCode: dto.lines[l.requestIndex].reasonCode, reason: dto.lines[l.requestIndex].reason })),
      );

      const history: AssetHistoryEntry[] = [];
      for (const line of posted.lines) {
        if (!line.assetId) continue;
        const asset = assets.get(line.assetId)!;
        if (line.from) {
          await client.query(
            `UPDATE assets SET status = 'RETIRED', location_id = NULL, retired_at = now(), retirement_code = 'LOST', retirement_note = $3,
                               version = version + 1, updated_by = $2
              WHERE id = $1`,
            [asset.id, actor.id, dto.lines[line.requestIndex].reason],
          );
        } else {
          await client.query(
            `UPDATE assets SET status = $5, warehouse_id = $2, location_id = $3, retired_at = NULL, retirement_code = NULL, retirement_note = NULL,
                               version = version + 1, updated_by = $4
              WHERE id = $1`,
            [asset.id, warehouseId, line.to!.locationId, actor.id, shelfStatus(asset.condition)],
          );
        }
        history.push({
          assetId: asset.id,
          eventType: 'ADJUSTED',
          fromStatus: asset.status,
          toStatus: line.from ? 'RETIRED' : shelfStatus(asset.condition),
          fromWarehouseId: line.from ? warehouseId : null,
          toWarehouseId: line.to ? warehouseId : null,
          fromLocationId: line.from?.locationId ?? null,
          toLocationId: line.to?.locationId ?? null,
          condition: asset.condition,
          transactionId: header.id,
          details: { transactionNo: header.transactionNo, reasonCode: dto.lines[line.requestIndex].reasonCode, reason: dto.lines[line.requestIndex].reason },
        });
      }
      await this.support.assetHistory(client, actor.id, history);
      await this.audit.record(
        {
          action: 'STOCK_ADJUSTMENT.POST',
          entityType: 'stock_transactions',
          entityId: header.id,
          warehouseId,
          newValues: {
            transactionNo: header.transactionNo,
            transactionDate,
            lines: dto.lines.map((l, i) => ({
              productId: l.productId,
              locationId: l.locationId ?? null,
              assetId: l.assetId ?? null,
              newQuantity: l.newQuantity,
              reasonCode: l.reasonCode,
              reason: l.reason,
              change: signedChange(posted.lines.filter((p) => p.requestIndex === i)),
            })),
          },
          actorId: actor.id,
        },
        client,
      );
      return { id: header.id, replayed: false, warnings };
    });

    const document = await this.documents.findOne(actor, outcome.id);
    document.warnings = outcome.warnings;
    return { document, replayed: outcome.replayed };
  }

  /**
   * One stock_adjustments row per posted line with the balance before / after, read back from the
   * ledger (exact even when several lines touch the same balance).
   */
  async recordAdjustments(
    client: TxClient,
    transactionId: string,
    actorId: string,
    lines: ReadonlyArray<{ itemId: string; reasonCode: string; reason: string; stockCountId?: string | null; stockCountItemId?: string | null }>,
  ): Promise<void> {
    await client.query(
      `INSERT INTO stock_adjustments(transaction_id, transaction_item_id, stock_count_id, stock_count_item_id, product_id, location_id, asset_id,
                                     qty_before, qty_after, reason_code, reason, created_by)
       SELECT $1, l.transaction_item_id, k.count_id, k.count_item_id, l.product_id, l.location_id, l.asset_id,
              l.balance_qty_after - l.quantity_change, l.balance_qty_after, k.reason_code, k.reason, $2
         FROM unnest($3::uuid[], $4::text[], $5::text[], $6::uuid[], $7::uuid[]) AS k(item_id, reason_code, reason, count_id, count_item_id)
         JOIN stock_ledger l ON l.transaction_item_id = k.item_id
        WHERE l.transaction_id = $1`,
      [
        transactionId,
        actorId,
        lines.map((l) => l.itemId),
        lines.map((l) => l.reasonCode),
        lines.map((l) => l.reason),
        lines.map((l) => l.stockCountId ?? null),
        lines.map((l) => l.stockCountItemId ?? null),
      ],
    );
  }

  private async issuedLines(client: TxClient, ids: string[], lock: boolean): Promise<Map<string, IssuedLineRow>> {
    if (lock) {
      await client.query('SELECT id FROM stock_transaction_items WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [ids]);
    }
    // Read after the lock (separate statement): sees the latest committed header status and returned quantity.
    const { rows } = await client.query<IssuedLineRow>(
      `SELECT i.id, i.transaction_id, t.transaction_no, t.transaction_type, t.status, t.requester_id, i.product_id, i.asset_id,
              i.quantity::text AS quantity, i.returned_quantity::text AS returned_quantity, t.repair_id
         FROM stock_transaction_items i JOIN stock_transactions t ON t.id = i.transaction_id
        WHERE i.id = ANY($1::uuid[])`,
      [ids],
    );
    return new Map(rows.map((r) => [r.id, r]));
  }
}

/** Net change of one request line, which the lots may have split over several document lines. */
function signedChange(lines: ReadonlyArray<{ quantity: string; from?: unknown }>): string {
  const total = lines.reduce((sum, l) => sum.plus(l.quantity), new Decimal(0));
  return `${lines[0]?.from ? '-' : '+'}${total.toFixed()}`;
}
