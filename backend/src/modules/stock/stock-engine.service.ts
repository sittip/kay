// File: backend/src/modules/stock/stock-engine.service.ts
// The Stock Engine: the only code path that writes stock documents, ledger rows and (through the
// ledger trigger) balances. Every method runs inside the caller's transaction.
//
// A document line is a movement of one product: it leaves a slot (`from`, ledger OUT), enters a slot
// (`to`, ledger IN) or both (transfer: two ledger rows on the same line). V3: quantities only — no
// prices, costs or values. Every document type uses the same protocol:
//
// Posting protocol (one DB transaction, READ COMMITTED):
//   1. claimIdempotencyKey  - advisory lock on the key; an existing document is replayed or refused
//   2. lockBalances         - SELECT ... FOR UPDATE on every touched balance, in (product, location) order
//   3. createHeader         - DRAFT header with the next document number (IN-, OUT-, TRF-, RTN-, ADJ-, CNA-, REV-; yearly PREFIX-YYYY-000001 since V3-D)
//   4. postLines            - stock check -> lots (assignLots) -> lines -> ledger rows in (product, location) order
//                             (trigger fn_ledger_apply keeps balances and refuses negative stock, fn_ledger_lot_apply
//                             keeps lot_balances) -> ledger checked against the plan -> POSTED
//
// Lots (ASSET HUB Phase 3, migration 0025): every ledger row carries a lot. A line takes, in this order:
//   the asset's lot (serialized) -> the lot the caller chose (lotId) -> the lot of the line it references
//   (returns, reversals) -> a new RECEIPT lot (STOCK_IN, one per request line) -> for stock that leaves a
//   slot: FIFO over the lots in that slot (OPENING first, then oldest receipt), splitting the line when
//   it spans several lots -> for stock that only enters a slot: the OPENING lot of the warehouse.
// Locks are always taken in a fixed order (assets by id, then balances by product/location, then
// ledger rows in the same order) so concurrent documents cannot deadlock on each other — also not
// two transfers A->B and B->A running at the same time.
import { Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import { AppException } from '../../common/errors/app-exception';
import type { TxClient } from '../../database/database.service';
import { Balance, issue, receive, ZERO_BALANCE, toBalance } from './balances';

export type EngineDocumentType = 'STOCK_IN' | 'STOCK_OUT' | 'TRANSFER' | 'RETURN' | 'ADJUSTMENT' | 'COUNT_ADJUSTMENT' | 'REVERSAL';
export type EngineDirection = 'IN' | 'OUT';
export type AssetConditionValue = 'NEW' | 'GOOD' | 'FAIR' | 'DAMAGED' | 'BROKEN';

export const DOCUMENT_PREFIX: Record<EngineDocumentType, string> = {
  STOCK_IN: 'IN',
  STOCK_OUT: 'OUT',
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
  /** STOCK_OUT / RETURN of spare parts: the repair request they belong to (migration 0027). */
  repairId?: string | null;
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
  /** Stock leaves this slot (ledger OUT). */
  from?: EngineSide | null;
  /** Stock enters this slot (ledger IN). */
  to?: EngineSide | null;
  assetId?: string | null;
  serialNumber?: string | null;
  referenceItemId?: string | null;
  condition?: AssetConditionValue | null;
  remarks?: string | null;
  /** The lot to move (optional: see "Lots" above). */
  lotId?: string | null;
  /** STOCK_IN only: details of the lot this request line creates (shared by the lines of one request line). */
  newLot?: NewLotInput | null;
}

export interface NewLotInput {
  /** Defaults to "<receipt no>-<request line, 3 digits>". */
  lotNo?: string | null;
  supplierId?: string | null;
  brand?: string | null;
  model?: string | null;
  specification?: string | null;
  warrantyStart?: string | null;
  warrantyEnd?: string | null;
  remarks?: string | null;
}

export interface PostedLine extends EngineLine {
  itemId: string;
  lineNo: number;
  lotId: string;
}

interface LotStock {
  lotId: string;
  lotNo: string;
  kind: 'RECEIPT' | 'OPENING';
  receivedAt: string;
  available: Decimal;
}

export interface CreatedHeader {
  id: string;
  transactionNo: string;
  type: EngineDocumentType;
}

export interface PostedDocument extends CreatedHeader {
  lines: PostedLine[];
  totalQuantity: string;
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
  /** Ledger rows in posting order: (product, location), then line, OUT before IN — with the balance after each. */
  rows: (LedgerRow & { balanceAfter: Decimal })[];
  totalQuantity: Decimal;
}

/**
 * Plans a document exactly like the ledger trigger will post it, in posting order. Pure: used by
 * postLines and by unit tests. Throws INSUFFICIENT_STOCK (409) for the first balance that would go negative.
 *
 * When a document has transfer lines (both `from` and `to`), a (product, slot) may not be both a
 * source and a destination in it, so whether a transfer document fits never depends on the order its
 * lines are posted in. Documents without transfer lines (adjustments, counts) may take out of and put
 * into the same balance.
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

  const running = new Map(balances);
  const planned: PlannedDocument['rows'] = [];
  for (const row of rows) {
    const key = balanceKey(row.productId, row.side.locationId);
    const current = running.get(key) ?? ZERO_BALANCE;
    if (row.direction === 'OUT' && current.quantity.lessThan(row.quantity)) {
      throw new AppException('INSUFFICIENT_STOCK', {
        details: {
          shortages: [
            {
              lines: [byLine.get(row.lineNo)!.requestIndex],
              productId: row.productId,
              locationId: row.side.locationId,
              available: current.quantity.toFixed(),
              requested: new Decimal(row.quantity).toFixed(),
            },
          ],
        },
      });
    }
    const next = row.direction === 'OUT' ? issue(current, row.quantity) : receive(current, row.quantity);
    running.set(key, next);
    planned.push({ ...row, balanceAfter: next.quantity });
  }

  const totalQuantity = lines.reduce((sum, line) => sum.plus(line.quantity), new Decimal(0));
  return { rows: planned, totalQuantity };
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
    const { rows } = await client.query<{ product_id: string; location_id: string; quantity: string }>(
      `SELECT b.product_id, b.location_id, b.quantity::text AS quantity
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
                                      purpose, reference_transaction_id, reversal_of_id, reversal_reason, remarks, created_by, updated_by, repair_id)
       VALUES (fn_next_document_no($1, to_char($5::date, 'YYYY'), 6), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $18, $19)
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
        header.repairId ?? null,
      ],
    );
    return { id: rows[0].id, transactionNo: rows[0].transaction_no, type: header.type };
  }

  /**
   * Writes the lines and their ledger rows, checks the ledger against the plan, then posts the document.
   * `balances` must hold the locked balances of every touched key (see lockBalances / touchedKeys).
   */
  async postLines(
    client: TxClient,
    doc: CreatedHeader,
    actorId: string,
    lines: readonly EngineLine[],
    balances: ReadonlyMap<string, Balance>,
  ): Promise<PostedDocument> {
    if (lines.length === 0) throw new Error('A stock document needs at least one line');
    // Stock check on the lines as requested (same errors whatever the lots), then lots, which may split lines.
    planDocument(lines.map((line, i) => ({ ...line, lineNo: i + 1 })), balances);
    const withLots = await this.assignLots(client, doc, actorId, lines);
    const numbered = withLots.map((line, i) => ({ ...line, lineNo: i + 1 }));
    const plan = planDocument(numbered, balances);

    const { rows: items } = await client.query<{ id: string; line_no: number }>(
      `INSERT INTO stock_transaction_items(transaction_id, line_no, product_id, asset_id, serial_number, from_location_id, to_location_id,
                                           quantity, condition, reference_item_id, remarks)
       SELECT $1, k.line_no, k.product_id, k.asset_id, k.serial_number, k.from_location_id, k.to_location_id,
              k.quantity::numeric, k.condition::asset_condition, k.reference_item_id, k.remarks
         FROM unnest($2::int[], $3::uuid[], $4::uuid[], $5::text[], $6::uuid[], $7::uuid[], $8::text[], $9::text[], $10::uuid[], $11::text[])
              AS k(line_no, product_id, asset_id, serial_number, from_location_id, to_location_id, quantity, condition, reference_item_id, remarks)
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
        numbered.map((l) => l.condition ?? null),
        numbered.map((l) => l.referenceItemId ?? null),
        numbered.map((l) => l.remarks ?? null),
      ],
    );
    const itemIdByLine = new Map(items.map((r) => [r.line_no, r.id]));

    // balance_qty_after is a placeholder: fn_ledger_apply() sets it and updates the balance.
    await client.query(
      `INSERT INTO stock_ledger(transaction_id, transaction_item_id, transaction_type, direction, product_id, warehouse_id, location_id,
                                asset_id, quantity, balance_qty_after, created_by, lot_id)
       SELECT $1, k.item_id, $2::transaction_type, k.direction::ledger_direction, k.product_id, k.warehouse_id, k.location_id, k.asset_id,
              k.quantity::numeric, 0, $3, k.lot_id
         FROM unnest($4::uuid[], $5::text[], $6::uuid[], $7::uuid[], $8::uuid[], $9::uuid[], $10::text[], $11::uuid[]) WITH ORDINALITY
              AS k(item_id, direction, product_id, warehouse_id, location_id, asset_id, quantity, lot_id, ord)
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
        plan.rows.map((r) => numbered[r.lineNo - 1].lotId),
      ],
    );

    // Every ledger row must leave its balance exactly where the plan said: if not, balances moved
    // without our lock and the document is not posted.
    const { rows: check } = await client.query<{ qty: string; mismatched: number }>(
      `SELECT (SELECT COALESCE(sum(quantity), 0) FROM stock_transaction_items WHERE transaction_id = $1)::text AS qty,
              (SELECT count(*) FROM stock_ledger l
                 JOIN unnest($2::uuid[], $3::text[], $4::text[]) AS k(item_id, direction, balance_after)
                   ON l.transaction_item_id = k.item_id AND l.direction = k.direction::ledger_direction
                WHERE l.transaction_id = $1 AND l.balance_qty_after <> k.balance_after::numeric)::int AS mismatched`,
      [
        doc.id,
        plan.rows.map((r) => itemIdByLine.get(r.lineNo)!),
        plan.rows.map((r) => r.direction),
        plan.rows.map((r) => r.balanceAfter.toFixed(4)),
      ],
    );
    const totalQuantity = new Decimal(check[0].qty);
    if (!totalQuantity.equals(plan.totalQuantity) || check[0].mismatched > 0) {
      throw new Error(
        `Stock engine ledger mismatch on ${doc.transactionNo}: ledger ${totalQuantity.toFixed()}, ` +
          `expected ${plan.totalQuantity.toFixed()} (${check[0].mismatched} row(s) differ)`,
      );
    }

    await client.query(
      `UPDATE stock_transactions
          SET status = 'POSTED', posted_at = now(), posted_by = $2, total_quantity = $3, updated_by = $2
        WHERE id = $1 AND status = 'DRAFT'`,
      [doc.id, actorId, totalQuantity.toFixed(4)],
    );

    return {
      ...doc,
      lines: numbered.map((l) => ({ ...l, itemId: itemIdByLine.get(l.lineNo)! })),
      totalQuantity: totalQuantity.toFixed(),
    };
  }

  /**
   * Gives every line a lot (see "Lots" in the header). Lines leaving a slot without a fixed lot are
   * split over the lots of that slot, oldest first. Must run after the balances are locked: the lot
   * balances of a (product, slot) only change under its balance lock, so the FIFO plan cannot go stale.
   */
  async assignLots(client: TxClient, doc: CreatedHeader, actorId: string, lines: readonly EngineLine[]): Promise<(EngineLine & { lotId: string })[]> {
    // Fixed lots: assets, explicit choices, referenced lines.
    const assetIds = [...new Set(lines.map((l) => l.assetId).filter((id): id is string => Boolean(id)))];
    const assetLots = new Map<string, string | null>();
    if (assetIds.length) {
      const { rows } = await client.query<{ id: string; lot_id: string | null }>('SELECT id, lot_id FROM assets WHERE id = ANY($1::uuid[])', [assetIds]);
      for (const r of rows) assetLots.set(r.id, r.lot_id);
    }
    const explicitIds = [...new Set(lines.map((l) => l.lotId?.toLowerCase()).filter((id): id is string => Boolean(id)))];
    const explicit = new Map<string, { product_id: string; lot_no: string }>();
    if (explicitIds.length) {
      const { rows } = await client.query<{ id: string; product_id: string; lot_no: string }>(
        'SELECT id, product_id, lot_no::text AS lot_no FROM lots WHERE id = ANY($1::uuid[])',
        [explicitIds],
      );
      for (const r of rows) explicit.set(r.id, r);
    }
    const refIds = [...new Set(lines.map((l) => l.referenceItemId).filter((id): id is string => Boolean(id)))];
    const refLots = new Map<string, string>();
    if (refIds.length) {
      const { rows } = await client.query<{ transaction_item_id: string; lot_id: string }>(
        `SELECT DISTINCT ON (transaction_item_id) transaction_item_id, lot_id
           FROM stock_ledger WHERE transaction_item_id = ANY($1::uuid[]) AND lot_id IS NOT NULL
          ORDER BY transaction_item_id, entry_no`,
        [refIds],
      );
      for (const r of rows) refLots.set(r.transaction_item_id, r.lot_id);
    }

    const fixed: (string | null)[] = lines.map((line) => {
      const field = `lines.${line.requestIndex}.lotId`;
      const chosen = line.lotId?.toLowerCase() ?? null;
      if (chosen) {
        const lot = explicit.get(chosen);
        if (!lot) throw new AppException('LOT_NOT_FOUND', { details: [{ field, messages: ['lot not found'] }] });
        if (lot.product_id !== line.productId) throw new AppException('LOT_PRODUCT_MISMATCH', { details: [{ field, messages: [`lot ${lot.lot_no} is not a lot of this product`] }] });
      }
      const assetLot = line.assetId ? (assetLots.get(line.assetId) ?? null) : null;
      if (assetLot && chosen && assetLot !== chosen) {
        throw new AppException('LOT_ASSET_MISMATCH', { details: [{ field, messages: ['a serialized item always moves with its own lot'] }] });
      }
      return assetLot ?? chosen ?? (line.referenceItemId ? (refLots.get(line.referenceItemId) ?? null) : null);
    });

    // New receipt lots: one per request line of a STOCK_IN.
    const receiptLots = new Map<number, string>();
    if (doc.type === 'STOCK_IN') {
      const groups = new Map<number, EngineLine[]>();
      lines.forEach((line, i) => {
        if (fixed[i] || line.from || !line.to) return;
        groups.set(line.requestIndex, [...(groups.get(line.requestIndex) ?? []), line]);
      });
      for (const [requestIndex, group] of [...groups].sort((a, b) => a[0] - b[0])) {
        const first = group[0];
        const lot = first.newLot ?? {};
        const quantity = group.reduce((sum, l) => sum.plus(l.quantity), new Decimal(0));
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO lots(product_id, warehouse_id, lot_no, kind, receipt_transaction_id, supplier_id, received_quantity,
                            brand, model, specification, warranty_start, warranty_end, remarks, created_by, updated_by)
           SELECT p.id, $2, $3, 'RECEIPT', $4, $5, $6::numeric, COALESCE($7, p.brand), COALESCE($8, p.model), $9,
                  COALESCE($10::date, CASE WHEN p.warranty_months IS NULL AND $11::date IS NULL THEN NULL ELSE t.transaction_date END),
                  COALESCE($11::date, CASE WHEN p.warranty_months IS NULL THEN NULL
                                           ELSE (COALESCE($10::date, t.transaction_date) + make_interval(months => p.warranty_months))::date END),
                  $12, $13, $13
             FROM products p, stock_transactions t WHERE p.id = $1 AND t.id = $4
           RETURNING id`,
          [
            first.productId,
            first.to!.warehouseId,
            lot.lotNo?.trim() || `${doc.transactionNo}-${String(requestIndex + 1).padStart(3, '0')}`,
            doc.id,
            lot.supplierId ?? null,
            quantity.toFixed(4),
            lot.brand ?? null,
            lot.model ?? null,
            lot.specification ?? null,
            lot.warrantyStart ?? null,
            lot.warrantyEnd ?? null,
            lot.remarks ?? null,
            actorId,
          ],
        );
        receiptLots.set(requestIndex, rows[0].id);
      }
    }

    // Stock per lot in every slot stock leaves, locked in a fixed order.
    const outKeys = new Map<string, { productId: string; locationId: string }>();
    for (const line of lines) if (line.from) outKeys.set(balanceKey(line.productId, line.from.locationId), { productId: line.productId, locationId: line.from.locationId });
    const stock = new Map<string, LotStock[]>(); // balanceKey -> lots, FIFO order
    if (outKeys.size) {
      const keys = [...outKeys.values()];
      const { rows } = await client.query<{ lot_id: string; product_id: string; location_id: string; quantity: string; lot_no: string; kind: LotStock['kind']; received_at: Date }>(
        `SELECT lb.lot_id, lb.product_id, lb.location_id, lb.quantity::text AS quantity, l.lot_no::text AS lot_no, l.kind, l.received_at
           FROM lot_balances lb
           JOIN lots l ON l.id = lb.lot_id
           JOIN unnest($1::uuid[], $2::uuid[]) AS k(product_id, location_id) ON lb.product_id = k.product_id AND lb.location_id = k.location_id
          ORDER BY lb.product_id, lb.location_id, lb.lot_id
            FOR UPDATE OF lb`,
        [keys.map((k) => k.productId), keys.map((k) => k.locationId)],
      );
      for (const r of rows) {
        const key = balanceKey(r.product_id, r.location_id);
        stock.set(key, [...(stock.get(key) ?? []), { lotId: r.lot_id, lotNo: r.lot_no, kind: r.kind, receivedAt: r.received_at.toISOString(), available: new Decimal(r.quantity) }]);
      }
      for (const list of stock.values()) {
        list.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'OPENING' ? -1 : 1) || cmp(a.receivedAt, b.receivedAt) || cmp(a.lotNo, b.lotNo));
      }
    }
    const lotStock = (key: string, lotId: string): LotStock | undefined => stock.get(key)?.find((s) => s.lotId === lotId);

    const out: (EngineLine & { lotId: string })[] = [];
    const openingLots = new Map<string, string>();
    for (const [i, line] of lines.entries()) {
      let lotId = fixed[i] ?? receiptLots.get(line.requestIndex) ?? null;
      if (lotId && line.from) {
        const key = balanceKey(line.productId, line.from.locationId);
        const entry = lotStock(key, lotId);
        const available = entry?.available ?? new Decimal(0);
        if (available.lessThan(line.quantity)) {
          throw new AppException('INSUFFICIENT_LOT_STOCK', {
            details: {
              shortages: [{ lines: [line.requestIndex], productId: line.productId, locationId: line.from.locationId, lotId, lotNo: entry?.lotNo ?? null, available: available.toFixed(), requested: new Decimal(line.quantity).toFixed() }],
            },
          });
        }
        entry!.available = available.minus(line.quantity);
      }
      if (lotId) {
        out.push({ ...line, lotId });
        continue;
      }
      if (line.from) {
        // FIFO: split over the lots of the source slot.
        const key = balanceKey(line.productId, line.from.locationId);
        let remaining = new Decimal(line.quantity);
        for (const entry of stock.get(key) ?? []) {
          if (remaining.isZero()) break;
          if (entry.available.lessThanOrEqualTo(0)) continue;
          const take = Decimal.min(entry.available, remaining);
          entry.available = entry.available.minus(take);
          remaining = remaining.minus(take);
          out.push({ ...line, quantity: take.toFixed(), lotId: entry.lotId });
        }
        if (!remaining.isZero()) {
          throw new AppException('INSUFFICIENT_LOT_STOCK', {
            details: { shortages: [{ lines: [line.requestIndex], productId: line.productId, locationId: line.from.locationId, lotId: null, lotNo: null, available: new Decimal(line.quantity).minus(remaining).toFixed(), requested: new Decimal(line.quantity).toFixed() }] },
          });
        }
        continue;
      }
      // Stock that only enters a slot and is not traced to a receipt: the OPENING lot of the warehouse.
      const openingKey = `${line.productId}:${line.to!.warehouseId}`;
      lotId = openingLots.get(openingKey) ?? null;
      if (!lotId) {
        const { rows } = await client.query<{ id: string }>('SELECT fn_opening_lot($1, $2) AS id', [line.productId, line.to!.warehouseId]);
        lotId = rows[0].id;
        openingLots.set(openingKey, lotId);
      }
      out.push({ ...line, lotId });
    }
    return out;
  }
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
