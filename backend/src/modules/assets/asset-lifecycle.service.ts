// File: backend/src/modules/assets/asset-lifecycle.service.ts
// Write side of asset management. Every change locks the asset row first (FOR UPDATE), checks the
// state machine (asset-rules.ts; the trigger of migration 0016 enforces it again), writes
// asset_history and the audit log in the same transaction.
//
//   send to repair   IN_STOCK / DAMAGED -> IN_REPAIR   (no stock movement: stays on its slot's balance)
//   complete repair  IN_REPAIR -> IN_STOCK / DAMAGED  (by condition after repair)
//   cancel repair    IN_REPAIR -> status before the repair
//   change status    IN_STOCK <-> DAMAGED             (no stock movement)
//   dispose          IN_STOCK / DAMAGED -> DISPOSED   (ADJUSTMENT OUT through the Stock Engine)
// Issuing and returning assets happen only through stock documents (stock-out / returns).
import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser, canAccessWarehouse } from '../../common/auth/auth-user';
import { AppException } from '../../common/errors/app-exception';
import { assertVersion } from '../../common/http/etag';
import { DatabaseService, TxClient } from '../../database/database.service';
import { assertActiveRef, fieldError, notFound } from '../master-data/shared';
import { StockEngine } from '../stock/stock-engine.service';
import { requestHash } from '../stock/stock-rules';
import {
  canTransition,
  conditionForStatus,
  DISPOSABLE_FROM,
  isBadCondition,
  REPAIRABLE_FROM,
  statusAfterRepair,
  type AssetCondition,
  type AssetEventType,
  type AssetStatus,
} from './asset-rules';
import { AssetsService, TODAY_BKK } from './assets.service';
import {
  AssetDetailDto,
  CancelRepairDto,
  ChangeAssetStatusDto,
  CompleteRepairDto,
  DisposeAssetDto,
  DisposeResultDto,
  RepairDto,
  SendToRepairDto,
  UpdateAssetDto,
} from './dto/asset.dto';

interface LockedAsset {
  id: string;
  asset_code: string;
  product_id: string;
  serial_number: string;
  status: AssetStatus;
  condition: AssetCondition;
  warehouse_id: string | null;
  location_id: string | null;
  barcode: string | null;
  purchase_date: string | null;
  warranty_start: string | null;
  warranty_end: string | null;
  notes: string | null;
  version: string;
}

interface HistoryEntry {
  assetId: string;
  eventType: AssetEventType;
  fromStatus?: AssetStatus | null;
  toStatus?: AssetStatus | null;
  fromWarehouseId?: string | null;
  toWarehouseId?: string | null;
  fromLocationId?: string | null;
  toLocationId?: string | null;
  condition?: AssetCondition | null;
  transactionId?: string | null;
  repairId?: string | null;
  details?: Record<string, unknown>;
  actorId: string;
}

export interface DisposeOutcome {
  result: DisposeResultDto;
  replayed: boolean;
}

type Access = 'manage' | 'repair' | 'dispose';

const ACCESS_LEVEL = { manage: 'operate', repair: 'operate', dispose: 'adjust' } as const;

@Injectable()
export class AssetLifecycleService {
  constructor(
    private readonly db: DatabaseService,
    private readonly assets: AssetsService,
    private readonly engine: StockEngine,
    private readonly audit: AuditService,
  ) {}

  // -------------------------------------------------------------------------------------------- update

  async update(actor: AuthUser, id: string, dto: UpdateAssetDto, ifMatch?: string): Promise<AssetDetailDto> {
    await this.db.withTransaction(async (client) => {
      const asset = await this.lockAsset(client, actor, id, 'manage');
      assertVersion(ifMatch, asset.version);
      if (asset.status === 'DISPOSED') throw new AppException('INVALID_ASSET_TRANSITION', { details: { from: asset.status, to: asset.status } });

      const next = {
        barcode: dto.barcode !== undefined ? dto.barcode : asset.barcode,
        purchase_date: dto.purchaseDate !== undefined ? dto.purchaseDate : asset.purchase_date,
        warranty_start: dto.warrantyStart !== undefined ? dto.warrantyStart : asset.warranty_start,
        warranty_end: dto.warrantyEnd !== undefined ? dto.warrantyEnd : asset.warranty_end,
        notes: dto.notes !== undefined ? dto.notes : asset.notes,
      };
      if (next.warranty_start && next.warranty_end && next.warranty_end < next.warranty_start) {
        throw fieldError('warrantyEnd', 'warrantyEnd must not be before warrantyStart');
      }
      const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => next[k] !== asset[k]);
      if (!changed.length) return;

      await client.query(
        `UPDATE assets SET barcode = $2, purchase_date = $3::date, warranty_start = $4::date, warranty_end = $5::date, notes = $6,
                           version = version + 1, updated_by = $7
          WHERE id = $1`,
        [id, next.barcode, next.purchase_date, next.warranty_start, next.warranty_end, next.notes, actor.id],
      );
      const oldValues = Object.fromEntries(changed.map((k) => [camel(k), asset[k]]));
      const newValues = Object.fromEntries(changed.map((k) => [camel(k), next[k]]));
      await this.history(client, {
        assetId: id,
        eventType: 'UPDATED',
        condition: asset.condition,
        details: { changes: newValues, previous: oldValues },
        actorId: actor.id,
      });
      await this.audit.record(
        { action: 'ASSET.UPDATE', entityType: 'assets', entityId: id, warehouseId: asset.warehouse_id, oldValues, newValues, actorId: actor.id },
        client,
      );
    });
    return this.assets.findOne(actor, id);
  }

  // ------------------------------------------------------------------------------------------- repairs

  async sendToRepair(actor: AuthUser, id: string, dto: SendToRepairDto): Promise<RepairDto> {
    const repairId = await this.db.withTransaction(async (client) => {
      const asset = await this.lockAsset(client, actor, id, 'repair');
      this.assertFrom(asset, REPAIRABLE_FROM, 'IN_REPAIR');
      const supplierId = dto.supplierId ? (await assertActiveRef(client, 'suppliers', dto.supplierId, 'supplierId')).id : null;

      const { rows } = await client.query<{ id: string; repair_no: string }>(
        `INSERT INTO asset_repairs(repair_no, asset_id, status, problem, vendor_name, supplier_id, is_warranty_claim, status_before, created_by)
         VALUES (fn_next_document_no('RPR', to_char(${TODAY_BKK}, 'YYYYMM')), $1, 'OPEN', $2, $3, $4, $5, $6, $7)
         RETURNING id, repair_no`,
        [id, dto.problem, dto.vendorName ?? null, supplierId, dto.isWarrantyClaim ?? false, asset.status, actor.id],
      );
      const repair = rows[0];
      await this.setStatus(client, asset, 'IN_REPAIR', asset.condition, actor.id);
      await this.history(client, {
        assetId: id,
        eventType: 'REPAIR_SENT',
        fromStatus: asset.status,
        toStatus: 'IN_REPAIR',
        fromWarehouseId: asset.warehouse_id,
        fromLocationId: asset.location_id,
        condition: asset.condition,
        repairId: repair.id,
        details: { repairNo: repair.repair_no, problem: dto.problem, vendorName: dto.vendorName ?? null, isWarrantyClaim: dto.isWarrantyClaim ?? false },
        actorId: actor.id,
      });
      await this.audit.record(
        {
          action: 'ASSET.REPAIR_SEND',
          entityType: 'asset_repairs',
          entityId: repair.id,
          warehouseId: asset.warehouse_id,
          newValues: { repairNo: repair.repair_no, assetCode: asset.asset_code, problem: dto.problem, supplierId, vendorName: dto.vendorName ?? null },
          actorId: actor.id,
        },
        client,
      );
      return repair.id;
    });
    return this.assets.findRepair(repairId);
  }

  async completeRepair(actor: AuthUser, repairId: string, dto: CompleteRepairDto): Promise<RepairDto> {
    await this.db.withTransaction(async (client) => {
      const { asset, repair } = await this.lockRepair(client, actor, repairId);
      const target = statusAfterRepair(dto.conditionAfter);
      await client.query(
        `UPDATE asset_repairs SET status = 'COMPLETED', completed_at = now(), completed_by = $2, cost = $3::numeric,
                                  result = $4, condition_after = $5
          WHERE id = $1`,
        [repair.id, actor.id, dto.cost ?? '0', dto.result ?? null, dto.conditionAfter],
      );
      await this.setStatus(client, asset, target, dto.conditionAfter, actor.id);
      await this.history(client, {
        assetId: asset.id,
        eventType: 'REPAIR_COMPLETED',
        fromStatus: 'IN_REPAIR',
        toStatus: target,
        toWarehouseId: asset.warehouse_id,
        toLocationId: asset.location_id,
        condition: dto.conditionAfter,
        repairId: repair.id,
        details: { repairNo: repair.repair_no, cost: dto.cost ?? '0', result: dto.result ?? null },
        actorId: actor.id,
      });
      await this.audit.record(
        {
          action: 'ASSET.REPAIR_COMPLETE',
          entityType: 'asset_repairs',
          entityId: repair.id,
          warehouseId: asset.warehouse_id,
          newValues: { repairNo: repair.repair_no, assetCode: asset.asset_code, conditionAfter: dto.conditionAfter, status: target, cost: dto.cost ?? '0' },
          actorId: actor.id,
        },
        client,
      );
    });
    return this.assets.findRepair(repairId);
  }

  async cancelRepair(actor: AuthUser, repairId: string, dto: CancelRepairDto): Promise<RepairDto> {
    await this.db.withTransaction(async (client) => {
      const { asset, repair } = await this.lockRepair(client, actor, repairId);
      const target: AssetStatus = repair.status_before ?? 'IN_STOCK';
      await client.query(`UPDATE asset_repairs SET status = 'CANCELLED', result = $2, completed_by = $3 WHERE id = $1`, [repair.id, dto.reason, actor.id]);
      await this.setStatus(client, asset, target, asset.condition, actor.id);
      await this.history(client, {
        assetId: asset.id,
        eventType: 'STATUS_CHANGED',
        fromStatus: 'IN_REPAIR',
        toStatus: target,
        toWarehouseId: asset.warehouse_id,
        toLocationId: asset.location_id,
        condition: asset.condition,
        repairId: repair.id,
        details: { repairNo: repair.repair_no, repairCancelled: true, reason: dto.reason },
        actorId: actor.id,
      });
      await this.audit.record(
        {
          action: 'ASSET.REPAIR_CANCEL',
          entityType: 'asset_repairs',
          entityId: repair.id,
          warehouseId: asset.warehouse_id,
          newValues: { repairNo: repair.repair_no, assetCode: asset.asset_code, status: target, reason: dto.reason },
          actorId: actor.id,
        },
        client,
      );
    });
    return this.assets.findRepair(repairId);
  }

  // -------------------------------------------------------------------------------------------- status

  async changeStatus(actor: AuthUser, id: string, dto: ChangeAssetStatusDto): Promise<AssetDetailDto> {
    await this.db.withTransaction(async (client) => {
      const asset = await this.lockAsset(client, actor, id, 'manage');
      const from: readonly AssetStatus[] = dto.status === 'DAMAGED' ? ['IN_STOCK'] : ['DAMAGED'];
      this.assertFrom(asset, from, dto.status);
      const condition = conditionForStatus(dto.status, dto.condition);
      if (!condition) throw fieldError('condition', `condition ${dto.condition} does not match status ${dto.status}`);
      await this.setStatus(client, asset, dto.status, condition, actor.id);
      await this.history(client, {
        assetId: id,
        eventType: 'STATUS_CHANGED',
        fromStatus: asset.status,
        toStatus: dto.status,
        toWarehouseId: asset.warehouse_id,
        toLocationId: asset.location_id,
        condition,
        details: { reason: dto.reason, previousCondition: asset.condition },
        actorId: actor.id,
      });
      await this.audit.record(
        {
          action: 'ASSET.STATUS_CHANGE',
          entityType: 'assets',
          entityId: id,
          warehouseId: asset.warehouse_id,
          oldValues: { status: asset.status, condition: asset.condition },
          newValues: { status: dto.status, condition, reason: dto.reason },
          actorId: actor.id,
        },
        client,
      );
    });
    return this.assets.findOne(actor, id);
  }

  // ------------------------------------------------------------------------------------------- dispose

  async dispose(actor: AuthUser, id: string, dto: DisposeAssetDto, idempotencyKey: string): Promise<DisposeOutcome> {
    const hash = requestHash('ASSET_DISPOSE', { assetId: id.toLowerCase(), ...dto });
    const outcome = await this.db.withTransaction(async (client) => {
      const replayId = await this.engine.claimIdempotencyKey(client, idempotencyKey, hash, actor.id);
      if (replayId) {
        const { rows } = await client.query<{ transaction_no: string }>('SELECT transaction_no FROM stock_transactions WHERE id = $1', [replayId]);
        return { transactionId: replayId, transactionNo: rows[0].transaction_no, replayed: true };
      }

      // Lock order (same as stock-out): asset, then its balance.
      const asset = await this.lockAsset(client, actor, id, 'dispose');
      this.assertFrom(asset, DISPOSABLE_FROM, 'DISPOSED');
      const warehouseId = asset.warehouse_id!;
      const locationId = asset.location_id!;
      const balances = await this.engine.lockBalances(client, [{ productId: asset.product_id, locationId }]);
      const before = balances.get(`${asset.product_id}:${locationId}`)?.quantity;
      if (!before || before.lessThan(1)) {
        throw new AppException('INSUFFICIENT_STOCK', {
          details: { shortages: [{ lines: [0], productId: asset.product_id, locationId, available: before?.toFixed() ?? '0', requested: '1' }] },
        });
      }

      const { rows: today } = await client.query<{ today: string }>(`SELECT to_char(${TODAY_BKK}, 'YYYY-MM-DD') AS today`);
      const header = await this.engine.createHeader(client, {
        type: 'ADJUSTMENT',
        direction: 'OUT',
        idempotencyKey,
        requestHash: hash,
        transactionDate: today[0].today,
        warehouseId,
        referenceDocNo: asset.asset_code,
        remarks: `DISPOSE ${dto.method}: ${dto.reason}`,
        actorId: actor.id,
      });
      const posted = await this.engine.postLines(
        client,
        header,
        warehouseId,
        actor.id,
        [{ requestIndex: 0, productId: asset.product_id, locationId, quantity: '1', assetId: asset.id, serialNumber: asset.serial_number, remarks: dto.reason }],
        balances,
      );
      await client.query(
        `INSERT INTO stock_adjustments(transaction_id, transaction_item_id, product_id, location_id, asset_id, qty_before, qty_after,
                                       reason_code, reason, created_by)
         VALUES ($1, $2, $3, $4, $5, $6::numeric, $6::numeric - 1, $7, $8, $9)`,
        [
          header.id,
          posted.lines[0].itemId,
          asset.product_id,
          locationId,
          asset.id,
          before.toFixed(4),
          isBadCondition(asset.condition) || asset.status === 'DAMAGED' ? 'DAMAGED' : 'OTHER',
          `${dto.method}: ${dto.reason}`,
          actor.id,
        ],
      );
      await client.query(
        `UPDATE assets SET status = 'DISPOSED', location_id = NULL, disposed_at = now(), disposal_method = $2,
                           disposal_value = $3::numeric, disposal_reason = $4, version = version + 1, updated_by = $5
          WHERE id = $1`,
        [asset.id, dto.method, dto.value ?? '0', dto.reason, actor.id],
      );
      await this.history(client, {
        assetId: asset.id,
        eventType: 'DISPOSED',
        fromStatus: asset.status,
        toStatus: 'DISPOSED',
        fromWarehouseId: warehouseId,
        fromLocationId: locationId,
        condition: asset.condition,
        transactionId: header.id,
        details: { transactionNo: header.transactionNo, method: dto.method, value: dto.value ?? '0', reason: dto.reason, bookValue: posted.totalValue },
        actorId: actor.id,
      });
      await this.audit.record(
        {
          action: 'ASSET.DISPOSE',
          entityType: 'assets',
          entityId: asset.id,
          warehouseId,
          oldValues: { status: asset.status, locationId },
          newValues: {
            status: 'DISPOSED',
            assetCode: asset.asset_code,
            method: dto.method,
            value: dto.value ?? '0',
            reason: dto.reason,
            transactionNo: header.transactionNo,
            bookValue: posted.totalValue,
          },
          actorId: actor.id,
        },
        client,
      );
      return { transactionId: header.id, transactionNo: header.transactionNo, replayed: false };
    });

    return {
      result: { asset: await this.assets.findOne(actor, id), transactionId: outcome.transactionId, transactionNo: outcome.transactionNo },
      replayed: outcome.replayed,
    };
  }

  // ------------------------------------------------------------------------------------------- helpers

  /** Locks the asset row and checks permission + warehouse access for the action. */
  private async lockAsset(client: TxClient, actor: AuthUser, id: string, access: Access): Promise<LockedAsset> {
    const { rows } = await client.query<LockedAsset>(
      `SELECT id, asset_code::text AS asset_code, product_id, serial_number::text AS serial_number, status, condition, warehouse_id,
              location_id, barcode::text AS barcode, to_char(purchase_date, 'YYYY-MM-DD') AS purchase_date,
              to_char(warranty_start, 'YYYY-MM-DD') AS warranty_start, to_char(warranty_end, 'YYYY-MM-DD') AS warranty_end,
              notes, version::text AS version
         FROM assets WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const asset = rows[0];
    if (!asset) throw notFound('Asset', id);
    if (!asset.warehouse_id || !canAccessWarehouse(actor, asset.warehouse_id, 'view')) throw notFound('Asset', id);
    if (!canAccessWarehouse(actor, asset.warehouse_id, ACCESS_LEVEL[access])) throw new AppException('WAREHOUSE_ACCESS_DENIED');
    return asset;
  }

  /** Locks the asset of a repair (asset first: the same order as every other asset change), then the repair. */
  private async lockRepair(
    client: TxClient,
    actor: AuthUser,
    repairId: string,
  ): Promise<{ asset: LockedAsset; repair: { id: string; repair_no: string; status: string; status_before: AssetStatus | null } }> {
    const { rows: ref } = await client.query<{ asset_id: string }>('SELECT asset_id FROM asset_repairs WHERE id = $1', [repairId]);
    if (!ref[0]) throw notFound('Repair', repairId);
    const asset = await this.lockAsset(client, actor, ref[0].asset_id, 'repair');
    const { rows } = await client.query<{ id: string; repair_no: string; status: string; status_before: AssetStatus | null }>(
      'SELECT id, repair_no, status, status_before FROM asset_repairs WHERE id = $1 FOR UPDATE',
      [repairId],
    );
    const repair = rows[0];
    if (repair.status !== 'OPEN' && repair.status !== 'IN_PROGRESS') {
      throw new AppException('REPAIR_NOT_OPEN', { details: { repairNo: repair.repair_no, status: repair.status } });
    }
    if (asset.status !== 'IN_REPAIR') throw new AppException('INVALID_ASSET_TRANSITION', { details: { from: asset.status, to: 'IN_STOCK' } });
    return { asset, repair };
  }

  private assertFrom(asset: LockedAsset, allowed: readonly AssetStatus[], to: AssetStatus): void {
    if (!allowed.includes(asset.status) || !canTransition(asset.status, to)) {
      throw new AppException('INVALID_ASSET_TRANSITION', { details: { assetCode: asset.asset_code, from: asset.status, to } });
    }
  }

  private async setStatus(client: TxClient, asset: LockedAsset, status: AssetStatus, condition: AssetCondition, actorId: string): Promise<void> {
    await client.query(`UPDATE assets SET status = $2, condition = $3, version = version + 1, updated_by = $4 WHERE id = $1`, [
      asset.id,
      status,
      condition,
      actorId,
    ]);
  }

  private async history(client: TxClient, e: HistoryEntry): Promise<void> {
    await client.query(
      `INSERT INTO asset_history(asset_id, event_type, from_status, to_status, from_warehouse_id, to_warehouse_id, from_location_id,
                                 to_location_id, condition, transaction_id, repair_id, details, performed_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13)`,
      [
        e.assetId,
        e.eventType,
        e.fromStatus ?? null,
        e.toStatus ?? null,
        e.fromWarehouseId ?? null,
        e.toWarehouseId ?? null,
        e.fromLocationId ?? null,
        e.toLocationId ?? null,
        e.condition ?? null,
        e.transactionId ?? null,
        e.repairId ?? null,
        JSON.stringify(e.details ?? {}),
        e.actorId,
      ],
    );
  }
}

function camel(key: string): string {
  return key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
}
