// File: backend/src/modules/stock/stock-engine.service.ts
// The Stock Engine: the only code path that writes stock documents, ledger rows and (through the
// ledger trigger) balances. Every method runs inside the caller's transaction.
//
// A document line is a movement of one product: it leaves a slot (`from`, ledger OUT), enters a slot
// (`to`, ledger IN) or both (transfer: two ledger rows on the same line, the IN side valued at the
// cost that left the source). Every document type uses the same protocol:
//
// Posting protocol (one DB transaction, READ COMMITTED):
//   1. claimIdempotencyKey  - advisory lock on the key; an existing document is replayed or refused
//   2. lockBalances         - SELECT ... FOR UPDATE on every touched balance, in (product, location) order
//   3. createHeader         - DRAFT header with the next document number (RCV-, ISS-, TRF-, RTN-, ADJ-, CNA-, REV-)
//   4. postLines            - lines -> ledger rows in (product, location) order (trigger fn_ledger_apply keeps
//                             balances and refuses negative stock) -> totals read back from the ledger -> POSTED
// Locks are always taken in a fixed order (assets by id, then balances by product/location, then
// ledger rows in the same order) so concurrent documents cannot deadlock on each other — also not
// two transfers A->B and B->A running at the same time.
import { Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import { AppException } from '../../common/errors/app-exception';
import type { TxClient } from '../../database/database.service';
import { Balance, issue, receive, ZERO_BALANCE, toBalance } from './costing';

export type EngineDocumentType = 'STOCK_IN' | 'STOCK_OUT' | 'TRANSFER' | 'RETURN' | 'ADJUSTMENT' | 'COUNT_ADJUSTMENT' | 'REVERSAL';
export type EngineDirection = 'IN' | 'OUT';
export type AssetConditionValue = 'NEW' | 'GOOD' | 'FAIR' | 'DAMAGED' | 'BROKEN';

export const DOCUMENT_PREFIX: Record<EngineDocumentType, string> = {
  STOCK_IN: 'RCV',
  STOCK_OUT: 'ISS',
  TRANSFER: 'TRF',
  RETURN: 'RTN',
  ADJUSTMENT: 'ADJ',
  COUNT_ADJUSTMENT: 'CNA',
  REVERSAL: 'REV',
};

export interface EngineHeader {
  type: EngineDocumentType;
  /** Null for documents that are idempotent by other means (count posting). */
  idempotencyKey: string | null;
  requestHash: string | null;
  transactionDate: string;
  /** Main / source warehouse. */
  warehouseId: string;
  /** TRANSFER only: destination warehouse (may equal warehouseId for slot-to-slot moves). */
  toWarehouseId?: string | null;
  supplierId?: string | null;
  referenceDocNo?: string | null;
  requesterId?: string | null;
  departmentId?: string | null;
  issuedBy?: string | null;
  purpose?: string | null;
  referenceTransactionId?: string | null;
  reversalOfId?: string | null;
  reversalReason?: string | null;
  remarks?: string | null;
  actorId: string;
}

export interface EngineSide {
  warehouseId: string;
  /** A SLOT of warehouseId. */
  locationId: string;
}

export interface EngineLine {
  /** Index of the request line this document line came from (error reporting). */
  requestIndex: number;
  productId: string;
  quantity: string;
  /** Stock leaves this slot (ledger OUT, costed at the moving average). */
  from?: EngineSide | null;
  /** Stock enters this slot (ledger IN). */
  to?: EngineSide | null;
  /** Lines with only `to`: cost per unit. Lines with `from` and `to` take the cost that left `from`. */
  unitCost?: string;
  assetId?: string | null;
  serialNumber?: string | null;
  referenceItemId?: string | null;
  condition?: AssetConditionValue | null;
  remarks?: string | null;
}

export interface PostedLine extends EngineLine {
  itemId: string;
  lineNo: number;
  /** Cost per unit of the line (OUT side when it has one). */
  unitCost: string;
}

export interface CreatedHeader {
  id: string;
  transactionNo: string;
  type: EngineDocumentType;
}

export interface PostedDocument extends CreatedHeader {
  lines: PostedLine[];
  totalQuantity: string;
  totalValue: string;
}

export const balanceKey = (productId: string, locationId: string) => `${productId}:${locationId}`;

/** Every balance a set of lines touches (both sides). */
export function touchedKeys(lines: readonly EngineLine[]): { productId: string; locationId: string }[] {
  const keys: { productId: string; locationId: string }[] = [];
  for (const line of lines) {
    if (line.from) keys.push({ productId: line.productId, locationId: line.from.locationId });
    if (line.to) keys.push({ productId: line.productId, locationId: line.to.locationId });
  }
  return keys;
}

interface LedgerRow {
  lineNo: number;
  direction: EngineDirection;
  productId: string;
  side: EngineSide;
  assetId: string | null;
  quantity: string;
}

export interface PlannedDocument {
  /** Ledger rows in posting order: (product, location), then line, OUT before IN. */
  rows: (LedgerRow & { unitCost: Decimal; valueChange: Decimal })[];
  /** Cost per unit of each line (OUT side when present). */
  lineUnitCost: Map<number, Decimal>;
  totalQuantity: Decimal;
  totalValue: Decimal;
}

/**
 * Costs a document exactly like the ledger trigger will, in posting order. Pure: used by postLines and
 * by unit tests. Throws INSUFFICIENT_STOCK (409) for the first balance that would go negative.
 *
 * When a document has transfer lines (both `from` and `to`), a (product, slot) may not be both a
 * source and a destination in it: the IN cost of a transfer line is the OUT cost of its source, and
 * keeping the two sets of balances apart makes that cost independent of the posting order. Documents
 * without transfer lines (adjustments, counts) may take out of and put into the same balance.
 */
export function planDocument(lines: readonly (EngineLine & { lineNo: number })[], balances: ReadonlyMap<string, Balance>): PlannedDocument {
  const outKeys = new Set<string>();
  const inKeys = new Set<string>();
  let hasTransfer = false;
  for (const line of lines) {
    if (!line.from && !line.to) throw new Error(`Line ${line.lineNo} moves nothing`);
    if (line.from) outKeys.add(balanceKey(line.productId, line.from.locationId));
    if (line.to) inKeys.add(balanceKey(line.productId, line.to.locationId));
    if (line.from && line.to) hasTransfer = true;
  }
  if (hasTransfer) {
    for (const key of outKeys) {
      if (inKeys.has(key)) throw new Error(`Balance ${key} is both a source and a destination in one transfer document`);
    }
  }

  const rows: LedgerRow[] = [];
  for (const line of lines) {
    if (line.from) rows.push({ lineNo: line.lineNo, direction: 'OUT', productId: line.productId, side: line.from, assetId: line.assetId ?? null, quantity: line.quantity });
    if (line.to) rows.push({ lineNo: line.lineNo, direction: 'IN', productId: line.productId, side: line.to, assetId: line.assetId ?? null, quantity: line.quantity });
  }
  rows.sort(
    (a, b) =>
      cmp(a.productId, b.productId) ||
      cmp(a.side.locationId, b.side.locationId) ||
      a.lineNo - b.lineNo ||
      (a.direction === b.direction ? 0 : a.direction === 'OUT' ? -1 : 1),
  );
  const byLine = new Map(lines.map((l) => [l.lineNo, l]));

  const shortage = (row: LedgerRow, available: Decimal): never => {
    throw new AppException('INSUFFICIENT_STOCK', {
      details: {
        shortages: [
          {
            lines: [byLine.get(row.lineNo)!.requestIndex],
            productId: row.productId,
            locationId: row.side.locationId,
            available: available.toFixed(),
            requested: new Decimal(row.quantity).toFixed(),
          },
        ],
      },
    });
  };

  // Transfer documents: OUT costs first (sources are never destinations, so they only depend on
  // the OUT rows of their own balance) — the IN side of a line needs the cost its source gave up.
  const transferOutCost = new Map<number, Decimal>();
  if (hasTransfer) {
    const running = new Map(balances);
    for (const row of rows) {
      if (row.direction !== 'OUT') continue;
      const key = balanceKey(row.productId, row.side.locationId);
      const current = running.get(key) ?? ZERO_BALANCE;
      if (current.quantity.lessThan(row.quantity)) shortage(row, current.quantity);
      const movement = issue(current, row.quantity);
      running.set(key, movement.after);
      transferOutCost.set(row.lineNo, movement.unitCost);
    }
  }

  const running = new Map(balances);
  const planned: PlannedDocument['rows'] = [];
  const outValue = new Map<number, Decimal>();
  const inValue = new Map<number, Decimal>();
  const lineUnitCost = new Map<number, Decimal>();
  for (const row of rows) {
    const key = balanceKey(row.productId, row.side.locationId);
    const current = running.get(key) ?? ZERO_BALANCE;
    const line = byLine.get(row.lineNo)!;
    let movement;
    if (row.direction === 'OUT') {
      if (current.quantity.lessThan(row.quantity)) shortage(row, current.quantity);
      movement = issue(current, row.quantity);
      outValue.set(row.lineNo, movement.valueChange.abs());
      lineUnitCost.set(row.lineNo, movement.unitCost);
    } else {
      const cost = line.from ? transferOutCost.get(row.lineNo)! : new Decimal(line.unitCost ?? '0');
      movement = receive(current, row.quantity, cost);
      inValue.set(row.lineNo, movement.valueChange);
      if (!line.from) lineUnitCost.set(row.lineNo, movement.unitCost);
    }
    running.set(key, movement.after);
    planned.push({ ...row, unitCost: movement.unitCost, valueChange: movement.valueChange });
  }

  let totalQuantity = new Decimal(0);
  let totalValue = new Decimal(0);
  for (const line of lines) {
    totalQuantity = totalQuantity.plus(line.quantity);
    totalValue = totalValue.plus(outValue.get(line.lineNo) ?? inValue.get(line.lineNo)!);
  }
  return { rows: planned, lineUnitCost, totalQuantity, totalValue };
}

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
    const { rows } = await client.query<{ id: string; transaction_no: string }>(
      `INSERT INTO stock_transactions(transaction_no, transaction_type, idempotency_key, request_hash, transaction_date, warehouse_id,
                                      to_warehouse_id, supplier_id, reference_doc_no, requester_id, requester_department_id, issued_by,
                                      purpose, reference_transaction_id, reversal_of_id, reversal_reason, remarks, created_by, updated_by)
       VALUES (fn_next_document_no($1, to_char($5::date, 'YYYYMM')), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $18)
       RETURNING id, transaction_no`,
      [
        DOCUMENT_PREFIX[header.type],
        header.type,
        header.idempotencyKey,
        header.requestHash,
        header.transactionDate,
        header.warehouseId,
        header.toWarehouseId ?? null,
        header.supplierId ?? null,
        header.referenceDocNo ?? null,
        header.requesterId ?? null,
        header.departmentId ?? null,
        header.issuedBy ?? null,
        header.purpose ?? null,
        header.referenceTransactionId ?? null,
        header.reversalOfId ?? null,
        header.reversalReason ?? null,
        header.remarks ?? null,
        header.actorId,
      ],
    );
    return { id: rows[0].id, transactionNo: rows[0].transaction_no, type: header.type };
  }

  /**
   * Writes the lines and their ledger rows, then posts the document with totals read back from the
   * ledger. `balances` must hold the locked balances of every touched key (see lockBalances / touchedKeys).
   */
  async postLines(
    client: TxClient,
    doc: CreatedHeader,
    actorId: string,
    lines: readonly EngineLine[],
    balances: ReadonlyMap<string, Balance>,
  ): Promise<PostedDocument> {
    if (lines.length === 0) throw new Error('A stock document needs at least one line');
    const numbered = lines.map((line, i) => ({ ...line, lineNo: i + 1 }));
    const plan = planDocument(numbered, balances);

    const { rows: items } = await client.query<{ id: string; line_no: number }>(
      `INSERT INTO stock_transaction_items(transaction_id, line_no, product_id, asset_id, serial_number, from_location_id, to_location_id,
                                           quantity, unit_cost, condition, reference_item_id, remarks)
       SELECT $1, k.line_no, k.product_id, k.asset_id, k.serial_number, k.from_location_id, k.to_location_id,
              k.quantity::numeric, k.unit_cost::numeric, k.condition::asset_condition, k.reference_item_id, k.remarks
         FROM unnest($2::int[], $3::uuid[], $4::uuid[], $5::text[], $6::uuid[], $7::uuid[], $8::text[], $9::text[], $10::text[], $11::uuid[], $12::text[])
              AS k(line_no, product_id, asset_id, serial_number, from_location_id, to_location_id, quantity, unit_cost, condition, reference_item_id, remarks)
       RETURNING id, line_no`,
      [
        doc.id,
        numbered.map((l) => l.lineNo),
        numbered.map((l) => l.productId),
        numbered.map((l) => l.assetId ?? null),
        numbered.map((l) => l.serialNumber ?? null),
        numbered.map((l) => l.from?.locationId ?? null),
        numbered.map((l) => l.to?.locationId ?? null),
        numbered.map((l) => l.quantity),
        numbered.map((l) => plan.lineUnitCost.get(l.lineNo)!.toFixed(4)),
        numbered.map((l) => l.condition ?? null),
        numbered.map((l) => l.referenceItemId ?? null),
        numbered.map((l) => l.remarks ?? null),
      ],
    );
    const itemIdByLine = new Map(items.map((r) => [r.line_no, r.id]));

    // value_change and balance_* are placeholders: fn_ledger_apply() computes them and updates the balance.
    await client.query(
      `INSERT INTO stock_ledger(transaction_id, transaction_item_id, transaction_type, direction, product_id, warehouse_id, location_id,
                                asset_id, quantity, unit_cost, value_change, balance_qty_after, balance_value_after, avg_cost_after, created_by)
       SELECT $1, k.item_id, $2::transaction_type, k.direction::ledger_direction, k.product_id, k.warehouse_id, k.location_id, k.asset_id,
              k.quantity::numeric, k.unit_cost::numeric, 0, 0, 0, 0, $3
         FROM unnest($4::uuid[], $5::text[], $6::uuid[], $7::uuid[], $8::uuid[], $9::uuid[], $10::text[], $11::text[]) WITH ORDINALITY
              AS k(item_id, direction, product_id, warehouse_id, location_id, asset_id, quantity, unit_cost, ord)
        ORDER BY k.ord`,
      [
        doc.id,
        doc.type,
        actorId,
        plan.rows.map((r) => itemIdByLine.get(r.lineNo)!),
        plan.rows.map((r) => r.direction),
        plan.rows.map((r) => r.productId),
        plan.rows.map((r) => r.side.warehouseId),
        plan.rows.map((r) => r.side.locationId),
        plan.rows.map((r) => r.assetId),
        plan.rows.map((r) => r.quantity),
        plan.rows.map((r) => r.unitCost.toFixed(4)),
      ],
    );

    // Document totals: quantity of every line; value of the OUT side when a line has one, else the IN side.
    const { rows: totals } = await client.query<{ qty: string; value: string }>(
      `SELECT COALESCE(sum(i.quantity), 0)::text AS qty,
              COALESCE(sum(COALESCE(
                (SELECT abs(l.value_change) FROM stock_ledger l WHERE l.transaction_item_id = i.id AND l.direction = 'OUT'),
                (SELECT l.value_change FROM stock_ledger l WHERE l.transaction_item_id = i.id AND l.direction = 'IN'))), 0)::text AS value
         FROM stock_transaction_items i WHERE i.transaction_id = $1`,
      [doc.id],
    );
    const totalQuantity = new Decimal(totals[0].qty);
    const totalValue = new Decimal(totals[0].value);
    const { rows: mismatch } = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n
         FROM stock_ledger l
         JOIN unnest($2::uuid[], $3::text[], $4::text[]) AS k(item_id, direction, value_change)
           ON l.transaction_item_id = k.item_id AND l.direction = k.direction::ledger_direction
        WHERE l.transaction_id = $1 AND l.value_change <> k.value_change::numeric`,
      [doc.id, plan.rows.map((r) => itemIdByLine.get(r.lineNo)!), plan.rows.map((r) => r.direction), plan.rows.map((r) => r.valueChange.toFixed(4))],
    );
    if (!totalQuantity.equals(plan.totalQuantity) || !totalValue.equals(plan.totalValue) || mismatch[0].n > 0) {
      // Balances moved without our lock: never post a document whose costing we cannot explain.
      throw new Error(
        `Stock engine costing mismatch on ${doc.transactionNo}: ledger ${totalQuantity.toFixed()}/${totalValue.toFixed()}, ` +
          `expected ${plan.totalQuantity.toFixed()}/${plan.totalValue.toFixed()} (${mismatch[0].n} row(s) differ)`,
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
      lines: numbered.map((l) => ({ ...l, itemId: itemIdByLine.get(l.lineNo)!, unitCost: plan.lineUnitCost.get(l.lineNo)!.toFixed(4) })),
      totalQuantity: totalQuantity.toFixed(),
      totalValue: totalValue.toFixed(),
    };
  }
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
