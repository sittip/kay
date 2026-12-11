// File: backend/src/modules/assets/asset-history.ts
// One row of the asset timeline (asset_history is append-only). Shared by asset and repair changes.
import type { Queryable } from '../stock/stock-rules';
import type { AssetCondition, AssetEventType, AssetStatus } from './asset-rules';

export interface AssetHistoryEntry {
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

export async function insertAssetHistory(client: Queryable, e: AssetHistoryEntry): Promise<void> {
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
