// File: backend/src/modules/stock/stock-reversal.service.ts
// Reversal of a POSTED document: a REVERSAL document (REV-...) moves every line back the other way and
// the original becomes REVERSED (the only change the posted-document trigger allows). Lock order:
// original header -> assets (by id) -> lines (by id) -> asset assignments -> balances (product, location).
//
// What can be reversed (otherwise 409 REVERSAL_NOT_ALLOWED with details.reason):
//   STOCK_IN          the received stock must still be there (else INSUFFICIENT_STOCK); its assets must be
//                     IN_STOCK / DAMAGED in their receipt slot (ASSET_MOVED). The assets are voided (DISPOSED +
//                     voided_at) so the same serial numbers can be received again.
//   STOCK_OUT         nothing returned yet (HAS_RETURNS: reverse the returns first); assets still held
//                     under this issue (ASSET_MOVED). The assignment is closed by the reversal. Serialized spare
//                     parts of a repair must still be RETIRED as USED_IN_REPAIR; they go back to their slot.
//   TRANSFER          assets still in the destination slot, IN_STOCK, DAMAGED or REPAIRED (ASSET_MOVED; an asset in
//                     repair is moved back only after its repair).
//   RETURN            returned assets still IN_STOCK / DAMAGED in the return slot (ASSET_MOVED). The assignment is
//                     re-opened and the asset gets back the condition it had before the return; DAMAGED -> ASSIGNED
//                     is allowed by the database only inside this reversal (setting iams.return_reversal).
//                     An unused spare part of a repair goes back to RETIRED (USED_IN_REPAIR).
//   ADJUSTMENT,       lost / retired assets still RETIRED (DISPOSED: ASSET_DISPOSED — disposals are final),
//   COUNT_ADJUSTMENT  found assets still IN_STOCK / DAMAGED in the slot they were put into (ASSET_MOVED).
//   REVERSAL          never (IS_REVERSAL). A REVERSED document: 409 ALREADY_REVERSED.
import { SHELF_ASSET_STATUSES, shelfStatus, USED_IN_REPAIR } from '../assets/asset-rules';
import { Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser, canAccessWarehouse, hasPermission } from '../../common/auth/auth-user';
import { AppException } from '../../common/errors/app-exception';
import { DatabaseService, TxClient } from '../../database/database.service';
import { notFound } from '../master-data/shared';
import { ReverseDocumentDto } from './dto/stock-movement.dto';
import { CreateResult, StockDocumentsService } from './stock-documents.service';
import { EngineLine, StockEngine, touchedKeys } from './stock-engine.service';
import { loadStockSettings, requestHash } from './stock-rules';
import { AssetHistoryEntry, LockedAsset, StockSupport } from './stock-support.service';

export type ReversalRefusal = 'IS_REVERSAL' | 'NOT_POSTED' | 'HAS_RETURNS' | 'ASSET_MOVED' | 'ASSET_STATE' | 'ASSET_DISPOSED';

interface OriginalHeader {
  id: string;
  transaction_no: string;
  transaction_type: 'STOCK_IN' | 'STOCK_OUT' | 'TRANSFER' | 'RETURN' | 'ADJUSTMENT' | 'COUNT_ADJUSTMENT' | 'REVERSAL';
  status: string;
  warehouse_id: string;
  to_warehouse_id: string | null;
  requester_id: string | null;
  requester_department_id: string | null;
  created_by: string;
  /** Spare parts documents of a repair: serialized parts are RETIRED (USED_IN_REPAIR), not assigned. */
  repair_id: string | null;
}

interface OriginalItem {
  id: string;
  line_no: number;
  product_id: string;
  asset_id: string | null;
  serial_number: string | null;
  quantity: string;
  returned_quantity: string;
  reference_item_id: string | null;
  from_location_id: string | null;
  to_location_id: string | null;
  out_warehouse_id: string | null;
  in_warehouse_id: string | null;
  remarks: string | null;
}

const SHELF_STATUSES: readonly string[] = SHELF_ASSET_STATUSES;

/** An assignment a reversal re-opens (RETURN) or closes (STOCK_OUT); RETURN also carries the pre-return condition. */
interface ReopenedAssignment {
  id: string;
  assignee_id: string;
  department_id: string | null;
  previous_condition?: string;
}
const TRANSFER_BACK = ['IN_STOCK', 'DAMAGED', 'REPAIRED'];

function refuse(reason: ReversalRefusal, extra: Record<string, unknown> = {}): never {
  throw new AppException('REVERSAL_NOT_ALLOWED', { details: { reason, ...extra } });
}

@Injectable()
export class StockReversalService {
  constructor(
    private readonly db: DatabaseService,
    private readonly engine: StockEngine,
    private readonly support: StockSupport,
    private readonly audit: AuditService,
    private readonly documents: StockDocumentsService,
  ) {}

  async reverse(actor: AuthUser, id: string, dto: ReverseDocumentDto, idempotencyKey: string): Promise<CreateResult> {
    const hash = requestHash('REVERSAL', { transactionId: id.toLowerCase(), ...dto });

    const outcome = await this.db.withTransaction(async (client) => {
      const replayId = await this.engine.claimIdempotencyKey(client, idempotencyKey, hash, actor.id);
      if (replayId) return { id: replayId, replayed: true };

      const { rows: headers } = await client.query<OriginalHeader>(
        `SELECT id, transaction_no, transaction_type, status, warehouse_id, to_warehouse_id, requester_id, requester_department_id, created_by, repair_id
           FROM stock_transactions WHERE id = $1 FOR UPDATE`,
        [id],
      );
      const original = headers[0];
      const visible =
        original &&
        (original.created_by === actor.id ||
          (hasPermission(actor, 'warehouse.read') &&
            (canAccessWarehouse(actor, original.warehouse_id, 'view') || (original.to_warehouse_id !== null && canAccessWarehouse(actor, original.to_warehouse_id, 'view')))));
      if (!original || !visible) throw notFound('stock_transaction', id);
      if (!canAccessWarehouse(actor, original.warehouse_id, 'adjust') || (original.to_warehouse_id && !canAccessWarehouse(actor, original.to_warehouse_id, 'adjust'))) {
        throw new AppException('WAREHOUSE_ACCESS_DENIED');
      }
      if (original.transaction_type === 'REVERSAL') refuse('IS_REVERSAL');
      if (original.status === 'REVERSED') throw new AppException('ALREADY_REVERSED');
      if (original.status !== 'POSTED') refuse('NOT_POSTED', { status: original.status });

      const settings = await loadStockSettings(client);
      const transactionDate = await this.support.resolveDate(client, dto.transactionDate, settings);
      await this.support.lockWarehouses(client, [
        { id: original.warehouse_id, field: 'warehouseId' },
        ...(original.to_warehouse_id ? [{ id: original.to_warehouse_id, field: 'toWarehouseId' }] : []),
      ]);

      const items = await this.loadItems(client, original.id);
      const assets = await this.support.lockAssets(client, items.map((i) => i.asset_id).filter((a): a is string => Boolean(a)));
      // Own lines (returned quantities) and, for returns, the issued lines they reduced.
      const lineIds = [...items.map((i) => i.id), ...items.map((i) => i.reference_item_id).filter((r): r is string => Boolean(r))].sort();
      await client.query('SELECT id FROM stock_transaction_items WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [lineIds]);
      const fresh = await this.loadItems(client, original.id);

      const { assignments, usedParts } = await this.checkAssets(client, original, fresh, assets);

      // Every line goes back: what entered leaves, what left comes back.
      const inactive = await client.query<{ id: string; full_code: string }>(
        `SELECT id, full_code::text AS full_code FROM warehouse_locations WHERE id = ANY($1::uuid[]) AND NOT is_active`,
        [fresh.map((i) => i.from_location_id).filter(Boolean)],
      );
      if (inactive.rows.length) {
        throw new AppException('LOCATION_INACTIVE', {
          details: inactive.rows.map((r) => ({ field: 'locationId', messages: [`location ${r.full_code} is inactive: activate it to reverse this document`] })),
        });
      }
      const lines: EngineLine[] = fresh.map((item, i) => ({
        requestIndex: i,
        productId: item.product_id,
        quantity: item.quantity,
        from: item.to_location_id ? { warehouseId: item.in_warehouse_id!, locationId: item.to_location_id } : null,
        to: item.from_location_id ? { warehouseId: item.out_warehouse_id!, locationId: item.from_location_id } : null,
        assetId: item.asset_id,
        serialNumber: item.serial_number,
        referenceItemId: item.id,
        remarks: dto.reason,
      }));
      const balances = await this.engine.lockBalances(client, touchedKeys(lines));
      this.support.assertAvailable(lines, balances);

      const header = await this.engine.createHeader(client, {
        type: 'REVERSAL',
        idempotencyKey,
        requestHash: hash,
        transactionDate,
        warehouseId: original.warehouse_id,
        toWarehouseId: original.to_warehouse_id,
        requesterId: original.requester_id,
        departmentId: original.requester_department_id,
        referenceDocNo: original.transaction_no,
        reversalOfId: original.id,
        reversalReason: dto.reason,
        actorId: actor.id,
      });
      const posted = await this.engine.postLines(client, header, actor.id, lines, balances);
      await client.query(`UPDATE stock_transactions SET status = 'REVERSED', updated_by = $2 WHERE id = $1`, [original.id, actor.id]);

      if (original.transaction_type === 'RETURN') {
        for (const item of fresh) {
          await client.query('UPDATE stock_transaction_items SET returned_quantity = returned_quantity - $2::numeric WHERE id = $1', [item.reference_item_id, item.quantity]);
        }
      }
      const history = await this.applyAssetEffects(client, actor, original, fresh, assets, assignments, usedParts, header, dto.reason);
      await this.support.assetHistory(client, actor.id, history);

      await this.audit.record(
        {
          action: 'STOCK_TRANSACTION.REVERSE',
          entityType: 'stock_transactions',
          entityId: original.id,
          warehouseId: original.warehouse_id,
          oldValues: { status: 'POSTED' },
          newValues: {
            status: 'REVERSED',
            transactionNo: original.transaction_no,
            type: original.transaction_type,
            reversalId: header.id,
            reversalNo: header.transactionNo,
            reason: dto.reason,
            lines: posted.lines.length,
            assets: history.length,
          },
          actorId: actor.id,
        },
        client,
      );
      return { id: header.id, replayed: false };
    });

    return { document: await this.documents.findOne(actor, outcome.id), replayed: outcome.replayed };
  }

  private async loadItems(client: TxClient, transactionId: string): Promise<OriginalItem[]> {
    const { rows } = await client.query<OriginalItem>(
      `SELECT i.id, i.line_no, i.product_id, i.asset_id, i.serial_number::text AS serial_number, i.quantity::text AS quantity,
              i.returned_quantity::text AS returned_quantity, i.reference_item_id,
              i.from_location_id, i.to_location_id, i.remarks,
              (SELECT l.warehouse_id FROM stock_ledger l WHERE l.transaction_item_id = i.id AND l.direction = 'OUT') AS out_warehouse_id,
              (SELECT l.warehouse_id FROM stock_ledger l WHERE l.transaction_item_id = i.id AND l.direction = 'IN') AS in_warehouse_id
         FROM stock_transaction_items i
        WHERE i.transaction_id = $1
        ORDER BY i.line_no`,
      [transactionId],
    );
    return rows;
  }

  /**
   * Validates the assets of the document against the type rules; returns the assignments involved and the
   * serialized spare parts of a repair (asset id -> the condition to restore).
   */
  private async checkAssets(
    client: TxClient,
    original: OriginalHeader,
    items: readonly OriginalItem[],
    assets: Map<string, LockedAsset>,
  ): Promise<{ assignments: Map<string, ReopenedAssignment>; usedParts: Map<string, string> }> {
    const assignments = new Map<string, ReopenedAssignment>();
    const usedParts = new Map<string, string>();
    if (original.transaction_type === 'STOCK_OUT') {
      const returned = items.filter((i) => new Decimal(i.returned_quantity).greaterThan(0));
      if (returned.length) refuse('HAS_RETURNS', { lines: returned.map((i) => i.line_no) });
    }
    for (const item of items) {
      if (!item.asset_id) continue;
      const asset = assets.get(item.asset_id)!;
      const at = (warehouseId: string | null, locationId: string | null) => asset.warehouse_id === warehouseId && asset.location_id === locationId;
      const moved = () => refuse('ASSET_MOVED', { line: item.line_no, assetCode: asset.asset_code, status: asset.status });
      switch (original.transaction_type) {
        case 'STOCK_IN':
          if (!SHELF_STATUSES.includes(asset.status) || !at(item.in_warehouse_id, item.to_location_id)) moved();
          break;
        case 'TRANSFER':
          if (!TRANSFER_BACK.includes(asset.status) || !at(item.in_warehouse_id, item.to_location_id)) moved();
          break;
        case 'STOCK_OUT': {
          if (original.repair_id) {
            // A serialized spare part: still retired as used in this repair.
            if (asset.status !== 'RETIRED' || asset.retirement_code !== USED_IN_REPAIR) moved();
            usedParts.set(asset.id, asset.condition);
            break;
          }
          const { rows } = await client.query<{ id: string; assignee_id: string; department_id: string | null }>(
            `SELECT id, assignee_id, department_id FROM asset_assignments WHERE asset_id = $1 AND issue_item_id = $2 AND returned_at IS NULL FOR UPDATE`,
            [asset.id, item.id],
          );
          if (asset.status !== 'ASSIGNED' || !rows[0]) moved();
          assignments.set(asset.id, rows[0]);
          break;
        }
        case 'RETURN': {
          if (original.repair_id && !asset.current_holder_id) {
            const { rows: part } = await client.query<{ previous_condition: string | null }>(
              `SELECT h.details->>'previousCondition' AS previous_condition FROM asset_history h
                WHERE h.asset_id = $1 AND h.transaction_id = $2 AND h.event_type = 'RETURNED' AND h.from_status = 'RETIRED' LIMIT 1`,
              [asset.id, original.id],
            );
            if (part[0]) {
              // An unused serialized spare part that came back: it goes back to "used in the repair".
              if (!SHELF_STATUSES.includes(asset.status) || !at(item.in_warehouse_id, item.to_location_id)) moved();
              usedParts.set(asset.id, part[0].previous_condition ?? asset.condition);
              break;
            }
          }
          const { rows } = await client.query<{ id: string; assignee_id: string; department_id: string | null; previous_condition: string }>(
            `SELECT a.id, a.assignee_id, a.department_id,
                    COALESCE((SELECT h.details->>'previousCondition' FROM asset_history h
                               WHERE h.asset_id = a.asset_id AND h.transaction_id = $2 AND h.event_type = 'RETURNED' LIMIT 1),
                             a.condition_on_issue::text) AS previous_condition
               FROM asset_assignments a WHERE a.asset_id = $1 AND a.return_transaction_id = $2 FOR UPDATE OF a`,
            [asset.id, original.id],
          );
          if (!SHELF_STATUSES.includes(asset.status) || !at(item.in_warehouse_id, item.to_location_id) || !rows[0]) moved();
          assignments.set(asset.id, rows[0]);
          break;
        }
        case 'ADJUSTMENT':
        case 'COUNT_ADJUSTMENT':
          if (item.from_location_id) {
            if (asset.status === 'DISPOSED') refuse('ASSET_DISPOSED', { line: item.line_no, assetCode: asset.asset_code });
            if (asset.status !== 'RETIRED') moved();
          } else if (!SHELF_STATUSES.includes(asset.status) || !at(item.in_warehouse_id, item.to_location_id)) {
            moved();
          }
          break;
        default:
          break;
      }
    }
    return { assignments, usedParts };
  }

  private async applyAssetEffects(
    client: TxClient,
    actor: AuthUser,
    original: OriginalHeader,
    items: readonly OriginalItem[],
    assets: Map<string, LockedAsset>,
    assignments: Map<string, ReopenedAssignment>,
    usedParts: Map<string, string>,
    reversal: { id: string; transactionNo: string },
    reason: string,
  ): Promise<AssetHistoryEntry[]> {
    const history: AssetHistoryEntry[] = [];
    const details = { transactionNo: reversal.transactionNo, reversalOf: original.transaction_no, reason };
    for (const item of items) {
      if (!item.asset_id) continue;
      const asset = assets.get(item.asset_id)!;
      const base = { assetId: asset.id, transactionId: reversal.id, condition: asset.condition, details };
      switch (original.transaction_type) {
        case 'STOCK_IN':
          await client.query(
            `UPDATE assets SET status = 'DISPOSED', location_id = NULL, disposed_at = now(), voided_at = now(), disposal_method = 'WRITTEN_OFF',
                               disposal_reason = $2, version = version + 1, updated_by = $3
              WHERE id = $1`,
            [asset.id, `Receipt ${original.transaction_no} reversed by ${reversal.transactionNo}: ${reason}`, actor.id],
          );
          history.push({ ...base, eventType: 'DISPOSED', fromStatus: asset.status, toStatus: 'DISPOSED', fromWarehouseId: asset.warehouse_id, fromLocationId: asset.location_id });
          break;
        case 'STOCK_OUT': {
          if (usedParts.has(asset.id)) {
            // A serialized spare part: back from "used in the repair" to the slot it was taken from.
            await client.query(
              `UPDATE assets SET status = $5, warehouse_id = $2, location_id = $3, retired_at = NULL, retirement_code = NULL, retirement_note = NULL,
                                 version = version + 1, updated_by = $4
                WHERE id = $1`,
              [asset.id, item.out_warehouse_id, item.from_location_id, actor.id, shelfStatus(asset.condition)],
            );
            history.push({
              ...base,
              eventType: 'RETURNED',
              fromStatus: 'RETIRED',
              toStatus: shelfStatus(asset.condition),
              toWarehouseId: item.out_warehouse_id,
              toLocationId: item.from_location_id,
            });
            break;
          }
          const assignment = assignments.get(asset.id)!;
          await client.query(
            `UPDATE asset_assignments SET returned_at = now(), return_transaction_id = $2, received_by = $3, condition_on_return = $4 WHERE id = $1`,
            [assignment.id, reversal.id, actor.id, asset.condition],
          );
          await client.query(
            `UPDATE assets SET status = $5, warehouse_id = $2, location_id = $3, current_holder_id = NULL, current_department_id = NULL,
                               version = version + 1, updated_by = $4
              WHERE id = $1`,
            [asset.id, item.out_warehouse_id, item.from_location_id, actor.id, shelfStatus(asset.condition)],
          );
          history.push({
            ...base,
            eventType: 'RETURNED',
            fromStatus: 'ASSIGNED',
            toStatus: shelfStatus(asset.condition),
            fromHolderId: asset.current_holder_id,
            toWarehouseId: item.out_warehouse_id,
            toLocationId: item.from_location_id,
            assignmentId: assignment.id,
          });
          break;
        }
        case 'TRANSFER':
          await client.query(`UPDATE assets SET warehouse_id = $2, location_id = $3, version = version + 1, updated_by = $4 WHERE id = $1`, [
            asset.id,
            item.out_warehouse_id,
            item.from_location_id,
            actor.id,
          ]);
          history.push({
            ...base,
            eventType: 'TRANSFERRED',
            fromStatus: asset.status,
            toStatus: asset.status,
            fromWarehouseId: asset.warehouse_id,
            fromLocationId: asset.location_id,
            toWarehouseId: item.out_warehouse_id,
            toLocationId: item.from_location_id,
          });
          break;
        case 'RETURN': {
          if (usedParts.has(asset.id)) {
            // The unused part was returned in error: it is back in the repair, in its earlier condition.
            const { rows: repair } = await client.query<{ repair_no: string }>(
              `SELECT r.repair_no::text AS repair_no FROM stock_transaction_items i JOIN stock_transactions t ON t.id = i.transaction_id
                 JOIN repair_requests r ON r.id = t.repair_id WHERE i.id = $1`,
              [item.reference_item_id],
            );
            const condition = usedParts.get(asset.id)!;
            await client.query(
              `UPDATE assets SET status = 'RETIRED', condition = $4::asset_condition, location_id = NULL, retired_at = now(), retirement_code = 'USED_IN_REPAIR',
                                 retirement_note = $3, version = version + 1, updated_by = $2
                WHERE id = $1`,
              [asset.id, actor.id, repair[0]?.repair_no ?? null, condition],
            );
            history.push({
              ...base,
              condition,
              eventType: 'RETIRED',
              fromStatus: asset.status,
              toStatus: 'RETIRED',
              fromWarehouseId: asset.warehouse_id,
              fromLocationId: asset.location_id,
              details: { ...base.details, retirementCode: USED_IN_REPAIR },
            });
            break;
          }
          const assignment = assignments.get(asset.id)!;
          await client.query(
            `UPDATE asset_assignments SET returned_at = NULL, return_transaction_id = NULL, received_by = NULL, condition_on_return = NULL WHERE id = $1`,
            [assignment.id],
          );
          // Returned DAMAGED / BROKEN: the state machine lets DAMAGED -> ASSIGNED through only for this reversal.
          if (asset.status === 'DAMAGED') await client.query(`SELECT set_config('iams.return_reversal', 'on', true)`);
          await client.query(
            `UPDATE assets SET status = 'ASSIGNED', condition = $5::asset_condition, location_id = NULL, current_holder_id = $2, current_department_id = $3,
                               version = version + 1, updated_by = $4
              WHERE id = $1`,
            [asset.id, assignment.assignee_id, assignment.department_id, actor.id, assignment.previous_condition ?? asset.condition],
          );
          if (asset.status === 'DAMAGED') await client.query(`SELECT set_config('iams.return_reversal', 'off', true)`);
          history.push({
            ...base,
            condition: assignment.previous_condition ?? asset.condition,
            eventType: 'ASSIGNED',
            fromStatus: asset.status,
            toStatus: 'ASSIGNED',
            fromWarehouseId: asset.warehouse_id,
            fromLocationId: asset.location_id,
            toHolderId: assignment.assignee_id,
            assignmentId: assignment.id,
          });
          break;
        }
        case 'ADJUSTMENT':
        case 'COUNT_ADJUSTMENT':
          if (item.from_location_id) {
            await client.query(
              `UPDATE assets SET status = $5, warehouse_id = $2, location_id = $3, retired_at = NULL, retirement_code = NULL, retirement_note = NULL,
                                 version = version + 1, updated_by = $4
                WHERE id = $1`,
              [asset.id, item.out_warehouse_id, item.from_location_id, actor.id, shelfStatus(asset.condition)],
            );
            history.push({ ...base, eventType: 'ADJUSTED', fromStatus: 'RETIRED', toStatus: shelfStatus(asset.condition), toWarehouseId: item.out_warehouse_id, toLocationId: item.from_location_id });
          } else {
            await client.query(
              `UPDATE assets SET status = 'RETIRED', location_id = NULL, retired_at = now(), retirement_code = 'LOST', retirement_note = $3,
                                 version = version + 1, updated_by = $2
                WHERE id = $1`,
              [asset.id, actor.id, `Reversal of ${original.transaction_no}`],
            );
            history.push({ ...base, eventType: 'ADJUSTED', fromStatus: asset.status, toStatus: 'RETIRED', fromWarehouseId: asset.warehouse_id, fromLocationId: asset.location_id });
          }
          break;
        default:
          break;
      }
    }
    return history;
  }
}
