// File: backend/src/modules/stock/stock-engine.service.ts
// The Stock Engine: the only code path that writes stock documents, ledger rows and (through the
// ledger trigger) balances. Every method runs inside the caller's transaction.
//
// Posting protocol (one DB transaction, READ COMMITTED):
//   1. claimIdempotencyKey  - advisory lock on the key; an existing document is replayed or refused
//   2. lockBalances         - SELECT ... FOR UPDATE on every touched balance, in (product, location) order
//   3. createHeader         - DRAFT header with the next document number (RCV-YYYYMM-NNNNN, ISS-..., ADJ-...)
//   4. postLines            - lines -> ledger rows (trigger fn_ledger_apply keeps balances, refuses
//                             negative stock) -> totals read back from the ledger -> POSTED
// Locks are always taken in a fixed order (assets by id, then balances by product/location, then
// ledger rows in the same order) so concurrent documents cannot deadlock on each other.
import { Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import { AppException } from '../../common/errors/app-exception';
import type { TxClient } from '../../database/database.service';
import { Balance, simulate, toBalance } from './costing';

export type EngineDocumentType = 'STOCK_IN' | 'STOCK_OUT' | 'ADJUSTMENT';
export type EngineDirection = 'IN' | 'OUT';

const PREFIX: Record<EngineDocumentType, string> = { STOCK_IN: 'RCV', STOCK_OUT: 'ISS', ADJUSTMENT: 'ADJ' };
const DEFAULT_DIRECTION: Partial<Record<EngineDocumentType, EngineDirection>> = { STOCK_IN: 'IN', STOCK_OUT: 'OUT' };

export interface EngineHeader {
  type: EngineDocumentType;
  /** Required for ADJUSTMENT (one direction per document); implied for STOCK_IN / STOCK_OUT. */
  direction?: EngineDirection;
  idempotencyKey: string;
  requestHash: string;
  transactionDate: string;
  warehouseId: string;
  supplierId?: string | null;
  referenceDocNo?: string | null;
  requesterId?: string | null;
  departmentId?: string | null;
  issuedBy?: string | null;
  purpose?: string | null;
  remarks?: string | null;
  actorId: string;
}

export interface EngineLine {
  /** Index of the request line this document line came from (error reporting). */
  requestIndex: number;
  productId: string;
  /** The SLOT the stock enters (STOCK_IN) or leaves (STOCK_OUT). */
  locationId: string;
  quantity: string;
  /** IN lines only: cost per unit. OUT lines are costed at the moving average. */
  unitCost?: string;
  assetId?: string | null;
  serialNumber?: string | null;
  remarks?: string | null;
}

export interface PostedLine extends EngineLine {
  itemId: string;
  lineNo: number;
  unitCost: string;
}

export interface CreatedHeader {
  id: string;
  transactionNo: string;
  type: EngineDocumentType;
  direction: EngineDirection;
}

export interface PostedDocument extends CreatedHeader {
  lines: PostedLine[];
  totalQuantity: string;
  totalValue: string;
}

export const balanceKey = (productId: string, locationId: string) => `${productId}:${locationId}`;

@Injectable()
export class StockEngine {
  /**
   * Serialises requests that share an Idempotency-Key and looks for a document already created with
   * it. Returns that document's id when it was created by the same user from the same request body
   * (a replay); refuses a different body or user with 409 IDEMPOTENCY_KEY_REUSED; null when unused.
   */
  async claimIdempotencyKey(client: TxClient, key: string, requestHash: string, actorId: string): Promise<string | null> {
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('stock-idempotency:' || $1, 0))`, [key]);
    const { rows } = await client.query<{ id: string; request_hash: string | null; created_by: string; transaction_no: string }>(
      'SELECT id, request_hash, created_by, transaction_no FROM stock_transactions WHERE idempotency_key = $1',
      [key],
    );
    const existing = rows[0];
    if (!existing) return null;
    if (existing.created_by !== actorId || existing.request_hash !== requestHash) {
      throw new AppException('IDEMPOTENCY_KEY_REUSED', { details: { transactionNo: existing.created_by === actorId ? existing.transaction_no : undefined } });
    }
    return existing.id;
  }

  /** Locks (FOR UPDATE, fixed order) and returns the current balances; missing ones are absent. */
  async lockBalances(client: TxClient, keys: ReadonlyArray<{ productId: string; locationId: string }>): Promise<Map<string, Balance>> {
    const unique = new Map(keys.map((k) => [balanceKey(k.productId, k.locationId), k]));
    if (unique.size === 0) return new Map();
    const list = [...unique.values()];
    const { rows } = await client.query<{ product_id: string; location_id: string; quantity: string; total_value: string; avg_cost: string }>(
      `SELECT b.product_id, b.location_id, b.quantity::text AS quantity, b.total_value::text AS total_value, b.avg_cost::text AS avg_cost
         FROM stock_balances b
         JOIN unnest($1::uuid[], $2::uuid[]) AS k(product_id, location_id)
           ON b.product_id = k.product_id AND b.location_id = k.location_id
        ORDER BY b.product_id, b.location_id
          FOR UPDATE OF b`,
      [list.map((k) => k.productId), list.map((k) => k.locationId)],
    );
    return new Map(rows.map((r) => [balanceKey(r.product_id, r.location_id), toBalance(r)]));
  }

  async createHeader(client: TxClient, header: EngineHeader): Promise<CreatedHeader> {
    const direction = header.direction ?? DEFAULT_DIRECTION[header.type];
    if (!direction) throw new Error(`A ${header.type} document needs an explicit direction`);
    const { rows } = await client.query<{ id: string; transaction_no: string }>(
      `INSERT INTO stock_transactions(transaction_no, transaction_type, idempotency_key, request_hash, transaction_date, warehouse_id,
                                      supplier_id, reference_doc_no, requester_id, requester_department_id, issued_by,
                                      purpose, remarks, created_by, updated_by)
       VALUES (fn_next_document_no($1, to_char($5::date, 'YYYYMM')), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14)
       RETURNING id, transaction_no`,
      [
        PREFIX[header.type],
        header.type,
        header.idempotencyKey,
        header.requestHash,
        header.transactionDate,
        header.warehouseId,
        header.supplierId ?? null,
        header.referenceDocNo ?? null,
        header.requesterId ?? null,
        header.departmentId ?? null,
        header.issuedBy ?? null,
        header.purpose ?? null,
        header.remarks ?? null,
        header.actorId,
      ],
    );
    return { id: rows[0].id, transactionNo: rows[0].transaction_no, type: header.type, direction };
  }

  /**
   * Writes the lines and their ledger rows, then posts the document with totals read back from the
   * ledger. `balances` must hold the locked balances of every OUT key (see lockBalances).
   */
  async postLines(
    client: TxClient,
    doc: CreatedHeader,
    warehouseId: string,
    actorId: string,
    lines: readonly EngineLine[],
    balances: ReadonlyMap<string, Balance>,
  ): Promise<PostedDocument> {
    if (lines.length === 0) throw new Error('A stock document needs at least one line');
    const direction = doc.direction;

    // Ledger order: (product, location, line) — the same order lockBalances uses.
    const numbered = lines.map((line, i) => ({ ...line, lineNo: i + 1 }));
    const ordered = [...numbered].sort(
      (a, b) => cmp(a.productId, b.productId) || cmp(a.locationId, b.locationId) || a.lineNo - b.lineNo,
    );

    // Cost every line exactly like the trigger will (issue lines take the running average).
    const simulation = simulate(
      balances,
      ordered.map((l) => ({ key: balanceKey(l.productId, l.locationId), direction, quantity: l.quantity, unitCost: l.unitCost ?? '0' })),
    );
    if (simulation.shortfall) {
      const line = ordered[simulation.shortfall.index];
      throw new AppException('INSUFFICIENT_STOCK', {
        details: {
          shortages: [
            {
              lines: [line.requestIndex],
              productId: line.productId,
              locationId: line.locationId,
              available: simulation.shortfall.available.toFixed(),
              requested: simulation.shortfall.requested.toFixed(),
            },
          ],
        },
      });
    }
    const unitCostByLine = new Map(ordered.map((l, i) => [l.lineNo, simulation.movements[i].unitCost.toFixed(4)]));

    const { rows: items } = await client.query<{ id: string; line_no: number }>(
      `INSERT INTO stock_transaction_items(transaction_id, line_no, product_id, asset_id, serial_number, from_location_id, to_location_id,
                                           quantity, unit_cost, remarks)
       SELECT $1, k.line_no, k.product_id, k.asset_id, k.serial_number,
              CASE WHEN $2 = 'OUT' THEN k.location_id END, CASE WHEN $2 = 'IN' THEN k.location_id END,
              k.quantity::numeric, k.unit_cost::numeric, k.remarks
         FROM unnest($3::int[], $4::uuid[], $5::uuid[], $6::text[], $7::uuid[], $8::text[], $9::text[], $10::text[])
              AS k(line_no, product_id, asset_id, serial_number, location_id, quantity, unit_cost, remarks)
       RETURNING id, line_no`,
      [
        doc.id,
        direction,
        numbered.map((l) => l.lineNo),
        numbered.map((l) => l.productId),
        numbered.map((l) => l.assetId ?? null),
        numbered.map((l) => l.serialNumber ?? null),
        numbered.map((l) => l.locationId),
        numbered.map((l) => l.quantity),
        numbered.map((l) => unitCostByLine.get(l.lineNo)!),
        numbered.map((l) => l.remarks ?? null),
      ],
    );
    const itemIdByLine = new Map(items.map((r) => [r.line_no, r.id]));

    // value_change and balance_* are placeholders: fn_ledger_apply() computes them and updates the balance.
    await client.query(
      `INSERT INTO stock_ledger(transaction_id, transaction_item_id, transaction_type, direction, product_id, warehouse_id, location_id,
                                asset_id, quantity, unit_cost, value_change, balance_qty_after, balance_value_after, avg_cost_after, created_by)
       SELECT $1, k.item_id, $2::transaction_type, $3::ledger_direction, k.product_id, $4, k.location_id, k.asset_id,
              k.quantity::numeric, k.unit_cost::numeric, 0, 0, 0, 0, $5
         FROM unnest($6::uuid[], $7::uuid[], $8::uuid[], $9::uuid[], $10::text[], $11::text[]) WITH ORDINALITY
              AS k(item_id, product_id, location_id, asset_id, quantity, unit_cost, ord)
        ORDER BY k.ord`,
      [
        doc.id,
        doc.type,
        direction,
        warehouseId,
        actorId,
        ordered.map((l) => itemIdByLine.get(l.lineNo)!),
        ordered.map((l) => l.productId),
        ordered.map((l) => l.locationId),
        ordered.map((l) => l.assetId ?? null),
        ordered.map((l) => l.quantity),
        ordered.map((l) => unitCostByLine.get(l.lineNo)!),
      ],
    );

    const { rows: totals } = await client.query<{ qty: string; value: string }>(
      `SELECT COALESCE(sum(quantity), 0)::text AS qty, COALESCE(sum(abs(value_change)), 0)::text AS value
         FROM stock_ledger WHERE transaction_id = $1`,
      [doc.id],
    );
    const totalQuantity = new Decimal(totals[0].qty);
    const totalValue = new Decimal(totals[0].value);
    if (!totalQuantity.equals(simulation.totalQuantity) || !totalValue.equals(simulation.totalValue)) {
      // Balances moved without our lock: never post a document whose costing we cannot explain.
      throw new Error(
        `Stock engine costing mismatch on ${doc.transactionNo}: ledger ${totalQuantity.toFixed()}/${totalValue.toFixed()}, ` +
          `expected ${simulation.totalQuantity.toFixed()}/${simulation.totalValue.toFixed()}`,
      );
    }

    await client.query(
      `UPDATE stock_transactions
          SET status = 'POSTED', posted_at = now(), posted_by = $2, total_quantity = $3, total_value = $4, updated_by = $2
        WHERE id = $1 AND status = 'DRAFT'`,
      [doc.id, actorId, totalQuantity.toFixed(4), totalValue.toFixed(4)],
    );

    return {
      ...doc,
      lines: numbered.map((l) => ({ ...l, itemId: itemIdByLine.get(l.lineNo)!, unitCost: unitCostByLine.get(l.lineNo)! })),
      totalQuantity: totalQuantity.toFixed(),
      totalValue: totalValue.toFixed(),
    };
  }
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
