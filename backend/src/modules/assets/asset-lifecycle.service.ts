// File: backend/src/modules/assets/asset-lifecycle.service.ts
// Write side of asset management. Every change locks the asset row first (FOR UPDATE), checks the
// state machine (asset-rules.ts; the trigger of migration 0021 enforces it again), writes
// asset_history and the audit log in the same transaction.
//
//   update   barcode / dates / notes / condition       (on a store slot the condition decides the status:
//            IN_STOCK <-> DAMAGED, e.g. a damaged unit inspected and found usable goes back to IN_STOCK)
//   retire   IN_STOCK / DAMAGED -> RETIRED   (ADJUSTMENT OUT through the Stock Engine: lost, unrepairable, obsolete)
//   dispose  IN_STOCK / DAMAGED -> DISPOSED  (ADJUSTMENT OUT) or RETIRED -> DISPOSED (already off the books)
// Issuing and returning assets happen only through stock documents (stock-out / returns), repairs
// through repair requests (modules/repairs).
import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser, canAccessWarehouse } from '../../common/auth/auth-user';
import { AppException } from '../../common/errors/app-exception';
import { assertVersion } from '../../common/http/etag';
import { DatabaseService, TxClient } from '../../database/database.service';
import { fieldError, notFound } from '../master-data/shared';
import { StockEngine } from '../stock/stock-engine.service';
import { requestHash } from '../stock/stock-rules';
import { insertAssetHistory } from './asset-history';
import { canTransition, DISPOSABLE_FROM, isBadCondition, RETIRABLE_FROM, SHELF_ASSET_STATUSES, shelfStatus, USED_IN_REPAIR, type AssetCondition, type AssetStatus, type RetirementCode } from './asset-rules';
import { AssetsService, TODAY_BKK } from './assets.service';
import { AssetDetailDto, DisposeAssetDto, DisposeResultDto, RetireAssetDto, UpdateAssetDto } from './dto/asset.dto';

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
  retirement_code: string | null;
  retirement_note: string | null;
}

export interface DisposeOutcome {
  result: DisposeResultDto;
  replayed: boolean;
}

type Access = 'manage' | 'dispose';

const ACCESS_LEVEL = { manage: 'operate', dispose: 'adjust' } as const;

/** Adjustment reason code recorded for the stock that leaves with a retired asset. */
const RETIRE_REASON: Record<RetirementCode, 'LOST' | 'DAMAGED' | 'OTHER'> = { LOST: 'LOST', UNREPAIRABLE: 'DAMAGED', OBSOLETE: 'OTHER', OTHER: 'OTHER' };

interface Adjusted {
  transactionId: string;
  transactionNo: string;
}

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
        condition: dto.condition ?? asset.condition,
      };
      if (next.warranty_start && next.warranty_end && next.warranty_end < next.warranty_start) {
        throw fieldError('warrantyEnd', 'warrantyEnd must not be before warrantyStart');
      }
      const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => next[k] !== asset[k]);
      if (!changed.length) return;
      // On a store slot the condition decides between IN_STOCK and DAMAGED (DAMAGED cannot be issued).
      const status: AssetStatus = SHELF_ASSET_STATUSES.includes(asset.status) ? shelfStatus(next.condition) : asset.status;

      await client.query(
        `UPDATE assets SET barcode = $2, purchase_date = $3::date, warranty_start = $4::date, warranty_end = $5::date, notes = $6,
                           condition = $7, status = $9, version = version + 1, updated_by = $8
          WHERE id = $1`,
        [id, next.barcode, next.purchase_date, next.warranty_start, next.warranty_end, next.notes, next.condition, actor.id, status],
      );
      const oldValues: Record<string, unknown> = Object.fromEntries(changed.map((k) => [camel(k), asset[k]]));
      const newValues: Record<string, unknown> = Object.fromEntries(changed.map((k) => [camel(k), next[k]]));
      if (status !== asset.status) {
        oldValues.status = asset.status;
        newValues.status = status;
      }
      await insertAssetHistory(client, {
        assetId: id,
        eventType: status !== asset.status ? 'STATUS_CHANGED' : 'UPDATED',
        fromStatus: status !== asset.status ? asset.status : null,
        toStatus: status !== asset.status ? status : null,
        toWarehouseId: status !== asset.status ? asset.warehouse_id : null,
        toLocationId: status !== asset.status ? asset.location_id : null,
        condition: next.condition,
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

  // -------------------------------------------------------------------------------------------- retire

  async retire(actor: AuthUser, id: string, dto: RetireAssetDto, idempotencyKey: string): Promise<DisposeOutcome> {
    const hash = requestHash('ASSET_RETIRE', { assetId: id.toLowerCase(), ...dto });
    const outcome = await this.db.withTransaction(async (client) => {
      const replay = await this.replay(client, idempotencyKey, hash, actor.id);
      if (replay) return replay;

      const asset = await this.lockAsset(client, actor, id, 'dispose');
      this.assertFrom(asset, RETIRABLE_FROM, 'RETIRED');
      const note = dto.note ? `${dto.reason}\n${dto.note}` : dto.reason;
      const adjusted = await this.adjustOut(client, actor, asset, {
        idempotencyKey,
        hash,
        reasonCode: RETIRE_REASON[dto.code],
        remarks: `RETIRE ${dto.code}: ${dto.reason}`,
        reason: `${dto.code}: ${dto.reason}`,
      });
      await client.query(
        `UPDATE assets SET status = 'RETIRED', location_id = NULL, retired_at = now(), retirement_code = $2, retirement_note = $3,
                           version = version + 1, updated_by = $4
          WHERE id = $1`,
        [asset.id, dto.code, note, actor.id],
      );
      await insertAssetHistory(client, {
        assetId: asset.id,
        eventType: 'RETIRED',
        fromStatus: asset.status,
        toStatus: 'RETIRED',
        fromWarehouseId: asset.warehouse_id,
        fromLocationId: asset.location_id,
        condition: asset.condition,
        transactionId: adjusted.transactionId,
        details: { transactionNo: adjusted.transactionNo, code: dto.code, reason: dto.reason, note: dto.note ?? null },
        actorId: actor.id,
      });
      await this.audit.record(
        {
          action: 'ASSET.RETIRE',
          entityType: 'assets',
          entityId: asset.id,
          warehouseId: asset.warehouse_id,
          oldValues: { status: asset.status, locationId: asset.location_id },
          newValues: { status: 'RETIRED', assetCode: asset.asset_code, code: dto.code, reason: dto.reason, transactionNo: adjusted.transactionNo },
          actorId: actor.id,
        },
        client,
      );
      return { ...adjusted, replayed: false };
    });
    return {
      result: { asset: await this.assets.findOne(actor, id), transactionId: outcome.transactionId, transactionNo: outcome.transactionNo },
      replayed: outcome.replayed,
    };
  }

  // ------------------------------------------------------------------------------------------- dispose

  async dispose(actor: AuthUser, id: string, dto: DisposeAssetDto, idempotencyKey: string): Promise<DisposeOutcome> {
    const hash = requestHash('ASSET_DISPOSE', { assetId: id.toLowerCase(), ...dto });
    const outcome = await this.db.withTransaction(async (client) => {
      const replay = await this.replay(client, idempotencyKey, hash, actor.id);
      if (replay) return replay;

      const asset = await this.lockAsset(client, actor, id, 'dispose');
      // A retired asset already left the stock: a second call with the same key is a replay.
      if (asset.status === 'DISPOSED') {
        const { rows } = await client.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM asset_history
            WHERE asset_id = $1 AND event_type = 'DISPOSED' AND performed_by = $2 AND details->>'idempotencyKey' = $3 AND details->>'requestHash' = $4`,
          [asset.id, actor.id, idempotencyKey, hash],
        );
        if (rows[0].n) return { transactionId: null, transactionNo: null, replayed: true };
      }
      // A spare part inside another asset goes back (return / reversal of the repair issue), not to disposal.
      if (asset.status === 'RETIRED' && asset.retirement_code === USED_IN_REPAIR) {
        throw new AppException('ASSET_USED_IN_REPAIR', { params: { repairNo: asset.retirement_note ?? '' }, details: { assetId: asset.id, retirementNote: asset.retirement_note } });
      }
      this.assertFrom(asset, DISPOSABLE_FROM, 'DISPOSED');
      const adjusted: Adjusted | null =
        asset.status === 'RETIRED'
          ? null
          : await this.adjustOut(client, actor, asset, {
              idempotencyKey,
              hash,
              reasonCode: isBadCondition(asset.condition) ? 'DAMAGED' : 'OTHER',
              remarks: `DISPOSE ${dto.method}: ${dto.reason}`,
              reason: `${dto.method}: ${dto.reason}`,
            });
      await client.query(
        `UPDATE assets SET status = 'DISPOSED', location_id = NULL, disposed_at = now(), disposal_method = $2,
                           disposal_reason = $3, version = version + 1, updated_by = $4
          WHERE id = $1`,
        [asset.id, dto.method, dto.reason, actor.id],
      );
      await insertAssetHistory(client, {
        assetId: asset.id,
        eventType: 'DISPOSED',
        fromStatus: asset.status,
        toStatus: 'DISPOSED',
        fromWarehouseId: asset.warehouse_id,
        fromLocationId: asset.location_id,
        condition: asset.condition,
        transactionId: adjusted?.transactionId ?? null,
        details: {
          transactionNo: adjusted?.transactionNo ?? null,
          method: dto.method,
          reason: dto.reason,
          ...(adjusted ? {} : { idempotencyKey, requestHash: hash }),
        },
        actorId: actor.id,
      });
      await this.audit.record(
        {
          action: 'ASSET.DISPOSE',
          entityType: 'assets',
          entityId: asset.id,
          warehouseId: asset.warehouse_id,
          oldValues: { status: asset.status, locationId: asset.location_id },
          newValues: {
            status: 'DISPOSED',
            assetCode: asset.asset_code,
            method: dto.method,
            reason: dto.reason,
            transactionNo: adjusted?.transactionNo ?? null,
          },
          actorId: actor.id,
        },
        client,
      );
      return { transactionId: adjusted?.transactionId ?? null, transactionNo: adjusted?.transactionNo ?? null, replayed: false };
    });

    return {
      result: { asset: await this.assets.findOne(actor, id), transactionId: outcome.transactionId, transactionNo: outcome.transactionNo },
      replayed: outcome.replayed,
    };
  }

  // ------------------------------------------------------------------------------------------- helpers

  /** The ADJUSTMENT OUT already posted with this key (same actor and request), if any. */
  private async replay(client: TxClient, key: string, hash: string, actorId: string): Promise<(Adjusted & { replayed: true }) | null> {
    const replayId = await this.engine.claimIdempotencyKey(client, key, hash, actorId);
    if (!replayId) return null;
    const { rows } = await client.query<{ transaction_no: string }>('SELECT transaction_no FROM stock_transactions WHERE id = $1', [replayId]);
    return { transactionId: replayId, transactionNo: rows[0].transaction_no, replayed: true };
  }

  /** Takes the asset's unit off its slot with an ADJUSTMENT OUT document (lock order: asset, then balance). */
  private async adjustOut(
    client: TxClient,
    actor: AuthUser,
    asset: LockedAsset,
    o: { idempotencyKey: string; hash: string; reasonCode: 'LOST' | 'DAMAGED' | 'OTHER'; remarks: string; reason: string },
  ): Promise<Adjusted> {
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
      idempotencyKey: o.idempotencyKey,
      requestHash: o.hash,
      transactionDate: today[0].today,
      warehouseId,
      referenceDocNo: asset.asset_code,
      remarks: o.remarks,
      actorId: actor.id,
    });
    const posted = await this.engine.postLines(
      client,
      header,
      actor.id,
      [{ requestIndex: 0, productId: asset.product_id, from: { warehouseId, locationId }, quantity: '1', assetId: asset.id, serialNumber: asset.serial_number, remarks: o.reason }],
      balances,
    );
    await client.query(
      `INSERT INTO stock_adjustments(transaction_id, transaction_item_id, product_id, location_id, asset_id, qty_before, qty_after,
                                     reason_code, reason, created_by)
       VALUES ($1, $2, $3, $4, $5, $6::numeric, $6::numeric - 1, $7, $8, $9)`,
      [header.id, posted.lines[0].itemId, asset.product_id, locationId, asset.id, before.toFixed(4), o.reasonCode, o.reason, actor.id],
    );
    return { transactionId: header.id, transactionNo: header.transactionNo };
  }

  /** Locks the asset row and checks warehouse access for the action. */
  private async lockAsset(client: TxClient, actor: AuthUser, id: string, access: Access): Promise<LockedAsset> {
    const { rows } = await client.query<LockedAsset>(
      `SELECT id, asset_code::text AS asset_code, product_id, serial_number::text AS serial_number, status, condition, warehouse_id,
              location_id, barcode::text AS barcode, to_char(purchase_date, 'YYYY-MM-DD') AS purchase_date,
              to_char(warranty_start, 'YYYY-MM-DD') AS warranty_start, to_char(warranty_end, 'YYYY-MM-DD') AS warranty_end,
              notes, version::text AS version, retirement_code::text AS retirement_code, retirement_note
         FROM assets WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const asset = rows[0];
    if (!asset) throw notFound('Asset', id);
    if (!asset.warehouse_id || !canAccessWarehouse(actor, asset.warehouse_id, 'view')) throw notFound('Asset', id);
    if (!canAccessWarehouse(actor, asset.warehouse_id, ACCESS_LEVEL[access])) throw new AppException('WAREHOUSE_ACCESS_DENIED');
    return asset;
  }

  private assertFrom(asset: LockedAsset, allowed: readonly AssetStatus[], to: AssetStatus): void {
    if (!allowed.includes(asset.status) || !canTransition(asset.status, to)) {
      throw new AppException('INVALID_ASSET_TRANSITION', { details: { assetCode: asset.asset_code, from: asset.status, to } });
    }
  }
}

function camel(key: string): string {
  return key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
}
