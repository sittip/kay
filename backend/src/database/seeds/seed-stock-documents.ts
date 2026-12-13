// File: backend/src/database/seeds/seed-stock-documents.ts
// Posts seed STOCK_IN / STOCK_OUT documents exactly the way the Stock Engine will (Phase 6):
// DRAFT header + lines -> POSTED -> ledger rows (trigger updates balances) -> asset side effects
// -> asset_history -> audit_logs. Each document is skipped if its idempotency key already exists.
import Decimal from 'decimal.js';
import type { TxClient } from '../database.service';
import { STOCK_IN_DOCUMENTS, STOCK_OUT_DOCUMENTS, StockInSeed, StockOutSeed } from './data/stock-documents';
import { locationKey, MasterDataIds, requireId } from './seed-master-data';

interface ProductInfo {
  id: string;
  tracking_type: 'QUANTITY' | 'SERIALIZED';
  allow_decimal: boolean;
}

/** Posted-at timestamp for a seed document: 09:00 Bangkok time on its transaction date. */
const POSTED_AT_SQL = `(($1::date + time '09:00') AT TIME ZONE 'Asia/Bangkok')`;

async function documentExists(client: TxClient, key: string): Promise<boolean> {
  const { rowCount } = await client.query('SELECT 1 FROM stock_transactions WHERE idempotency_key = $1', [key]);
  return (rowCount ?? 0) > 0;
}

async function productInfo(client: TxClient, ids: MasterDataIds, sku: string): Promise<ProductInfo> {
  const { rows } = await client.query<ProductInfo>(
    `SELECT p.id, p.tracking_type, u.allow_decimal FROM products p JOIN units u ON u.id = p.unit_id WHERE p.id = $1`,
    [requireId(ids.products, sku, 'product')],
  );
  return rows[0];
}

function assertQuantity(sku: string, qty: Decimal, product: ProductInfo): void {
  if (qty.lte(0)) throw new Error(`${sku}: quantity must be > 0`);
  if ((!product.allow_decimal || product.tracking_type === 'SERIALIZED') && !qty.isInteger()) {
    throw new Error(`${sku}: unit does not allow decimal quantity (${qty.toString()})`);
  }
}

async function insertHeader(
  client: TxClient,
  values: {
    prefix: string;
    type: 'STOCK_IN' | 'STOCK_OUT';
    key: string;
    date: string;
    warehouseId: string;
    supplierId?: string | null;
    referenceDocNo?: string | null;
    requesterId?: string | null;
    departmentId?: string | null;
    issuedBy?: string | null;
    purpose?: string | null;
    remarks?: string | null;
    createdBy: string;
  },
): Promise<{ id: string; transactionNo: string }> {
  const { rows } = await client.query<{ id: string; transaction_no: string }>(
    `INSERT INTO stock_transactions(transaction_no, transaction_type, idempotency_key, transaction_date, warehouse_id,
                                    supplier_id, reference_doc_no, requester_id, requester_department_id, issued_by,
                                    purpose, remarks, created_by)
     VALUES (fn_next_document_no($1, to_char($4::date, 'YYYY'), 6), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     RETURNING id, transaction_no`,
    [
      values.prefix,
      values.type,
      values.key,
      values.date,
      values.warehouseId,
      values.supplierId ?? null,
      values.referenceDocNo ?? null,
      values.requesterId ?? null,
      values.departmentId ?? null,
      values.issuedBy ?? null,
      values.purpose ?? null,
      values.remarks ?? null,
      values.createdBy,
    ],
  );
  return { id: rows[0].id, transactionNo: rows[0].transaction_no };
}

async function postHeader(client: TxClient, txId: string, date: string, postedBy: string, totalQty: Decimal): Promise<void> {
  await client.query(
    `UPDATE stock_transactions
        SET status = 'POSTED', posted_at = ${POSTED_AT_SQL.replace('$1', '$2')}, posted_by = $3,
            total_quantity = $4, updated_by = $3
      WHERE id = $1 AND status = 'DRAFT'`,
    [txId, date, postedBy, totalQty.toFixed(4)],
  );
}

async function insertLedger(
  client: TxClient,
  row: {
    txId: string;
    itemId: string;
    type: 'STOCK_IN' | 'STOCK_OUT';
    direction: 'IN' | 'OUT';
    productId: string;
    warehouseId: string;
    locationId: string;
    assetId: string | null;
    lotId?: string | null;
    quantity: string;
    date: string;
    createdBy: string;
  },
): Promise<void> {
  // balance_qty_after is computed by trigger fn_ledger_apply().
  await client.query(
    `INSERT INTO stock_ledger(transaction_id, transaction_item_id, transaction_type, direction, product_id, warehouse_id,
                              location_id, asset_id, lot_id, quantity, balance_qty_after, posted_at, created_by)
     VALUES ($2, $3, $4, $5, $6, $7, $8, $9, $12, $10, 0, ${POSTED_AT_SQL}, $11)`,
    [row.date, row.txId, row.itemId, row.type, row.direction, row.productId, row.warehouseId, row.locationId, row.assetId, row.quantity, row.createdBy, row.lotId ?? null],
  );
}

/**
 * One RECEIPT lot per receipt line, as the stock engine creates it: number "<receipt no>-<line>",
 * brand / model from the product, warranty from the receipt date. Issues of seed stock without a lot
 * fall back to FIFO in the database (trigger fn_ledger_lot_apply).
 */
async function insertReceiptLot(
  client: TxClient,
  lot: { productId: string; warehouseId: string; lotNo: string; txId: string; supplierId: string; quantity: string; date: string; createdBy: string },
): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO lots(product_id, warehouse_id, lot_no, kind, receipt_transaction_id, supplier_id, received_at, received_quantity,
                      brand, model, warranty_start, warranty_end, created_by, updated_by)
     SELECT p.id, $2, $3, 'RECEIPT', $4, $5, ${POSTED_AT_SQL}, $6::numeric, p.brand, p.model,
            CASE WHEN p.warranty_months IS NULL THEN NULL ELSE $1::date END,
            CASE WHEN p.warranty_months IS NULL THEN NULL ELSE ($1::date + make_interval(months => p.warranty_months))::date END,
            $8, $8
       FROM products p WHERE p.id = $7
     RETURNING id`,
    [lot.date, lot.warehouseId, lot.lotNo, lot.txId, lot.supplierId, lot.quantity, lot.productId, lot.createdBy],
  );
  return rows[0].id;
}

async function audit(client: TxClient, actorId: string, action: string, entityId: string, warehouseId: string, newValues: unknown): Promise<void> {
  await client.query(
    `INSERT INTO audit_logs(actor_id, actor_email, action, entity_type, entity_id, warehouse_id, new_values, request_id)
     SELECT $1, email, $2, 'stock_transactions', $3, $4, $5::jsonb, 'seed' FROM users WHERE id = $1`,
    [actorId, action, entityId, warehouseId, JSON.stringify(newValues)],
  );
}

export async function postSeedStockIn(client: TxClient, ids: MasterDataIds, doc: StockInSeed): Promise<string | null> {
  if (await documentExists(client, doc.key)) return null;
  const warehouseId = requireId(ids.warehouses, doc.warehouseCode, 'warehouse');
  const actor = ids.adminId;
  const header = await insertHeader(client, {
    prefix: 'IN',
    type: 'STOCK_IN',
    key: doc.key,
    date: doc.transactionDate,
    warehouseId,
    supplierId: requireId(ids.suppliers, doc.supplierCode, 'supplier'),
    referenceDocNo: doc.referenceDocNo,
    remarks: doc.remarks,
    createdBy: actor,
  });

  const ledgerRows: Parameters<typeof insertLedger>[1][] = [];
  const assetIds: { assetId: string; locationId: string }[] = [];
  let lineNo = 0;
  let totalQty = new Decimal(0);

  for (const line of doc.lines) {
    const product = await productInfo(client, ids, line.sku);
    const qty = new Decimal(line.quantity);
    assertQuantity(line.sku, qty, product);
    const locationId = requireId(ids.locations, locationKey(doc.warehouseCode, line.slot), 'location');
    totalQty = totalQty.plus(qty);
    const lotId = await insertReceiptLot(client, {
      productId: product.id,
      warehouseId,
      lotNo: `${header.transactionNo}-${String(doc.lines.indexOf(line) + 1).padStart(3, '0')}`,
      txId: header.id,
      supplierId: requireId(ids.suppliers, doc.supplierCode, 'supplier'),
      quantity: qty.toFixed(4),
      date: doc.transactionDate,
      createdBy: actor,
    });

    if (product.tracking_type === 'SERIALIZED') {
      const serials = line.serials ?? [];
      if (!qty.equals(serials.length)) {
        throw new Error(`${line.sku}: ${serials.length} serials given for quantity ${qty.toString()}`);
      }
      for (const serial of serials) {
        const { rows: assetRows } = await client.query<{ id: string }>(
          `INSERT INTO assets(asset_code, product_id, serial_number, qr_code, status, condition, warehouse_id, location_id,
                              supplier_id, receipt_transaction_id, lot_id, purchase_date,
                              warranty_start, warranty_end, created_by, updated_by)
           SELECT c.code, p.id, $2, 'AST:' || c.code, 'IN_STOCK', 'NEW', $3, $4, $5, $6, $9, $7::date,
                  $7::date, CASE WHEN p.warranty_months IS NULL THEN NULL
                                 ELSE ($7::date + make_interval(months => p.warranty_months))::date END,
                  $8, $8
             FROM products p, (SELECT fn_next_document_no('AST', '') AS code) c
            WHERE p.id = $1
           RETURNING id`,
          [product.id, serial, warehouseId, locationId, requireId(ids.suppliers, doc.supplierCode, 'supplier'), header.id, doc.transactionDate, actor, lotId],
        );
        const assetId = assetRows[0].id;
        assetIds.push({ assetId, locationId });
        const { rows: itemRows } = await client.query<{ id: string }>(
          `INSERT INTO stock_transaction_items(transaction_id, line_no, product_id, asset_id, serial_number, to_location_id, quantity)
           VALUES ($1, $2, $3, $4, $5, $6, 1) RETURNING id`,
          [header.id, ++lineNo, product.id, assetId, serial, locationId],
        );
        ledgerRows.push({ txId: header.id, itemId: itemRows[0].id, type: 'STOCK_IN', direction: 'IN', productId: product.id, warehouseId, locationId, assetId, lotId, quantity: '1', date: doc.transactionDate, createdBy: actor });
      }
    } else {
      const { rows: itemRows } = await client.query<{ id: string }>(
        `INSERT INTO stock_transaction_items(transaction_id, line_no, product_id, to_location_id, quantity)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [header.id, ++lineNo, product.id, locationId, qty.toFixed(4)],
      );
      ledgerRows.push({ txId: header.id, itemId: itemRows[0].id, type: 'STOCK_IN', direction: 'IN', productId: product.id, warehouseId, locationId, assetId: null, lotId, quantity: qty.toFixed(4), date: doc.transactionDate, createdBy: actor });
    }
  }

  await postHeader(client, header.id, doc.transactionDate, actor, totalQty);
  for (const row of ledgerRows) await insertLedger(client, row);
  for (const a of assetIds) {
    await client.query(
      `INSERT INTO asset_history(asset_id, event_type, to_status, to_warehouse_id, to_location_id, condition, transaction_id,
                                 details, occurred_at, performed_by)
       VALUES ($1, 'RECEIVED', 'IN_STOCK', $2, $3, 'NEW', $4, $5::jsonb, ${POSTED_AT_SQL.replace('$1', '$6')}, $7)`,
      [a.assetId, warehouseId, a.locationId, header.id, JSON.stringify({ transactionNo: header.transactionNo }), doc.transactionDate, actor],
    );
  }
  await audit(client, actor, 'STOCK_IN.POST', header.id, warehouseId, {
    transactionNo: header.transactionNo,
    lines: lineNo,
    totalQuantity: totalQty.toFixed(4),
  });
  return header.transactionNo;
}

export async function postSeedStockOut(client: TxClient, ids: MasterDataIds, doc: StockOutSeed): Promise<string | null> {
  if (await documentExists(client, doc.key)) return null;
  const warehouseId = requireId(ids.warehouses, doc.warehouseCode, 'warehouse');
  const requesterId = requireId(ids.users, doc.requesterEmail, 'user');
  const issuedBy = requireId(ids.users, doc.issuedByEmail, 'user');
  const { rows: reqRows } = await client.query<{ department_id: string | null }>('SELECT department_id FROM users WHERE id = $1', [requesterId]);
  const departmentId = reqRows[0].department_id;

  const header = await insertHeader(client, {
    prefix: 'OUT',
    type: 'STOCK_OUT',
    key: doc.key,
    date: doc.transactionDate,
    warehouseId,
    requesterId,
    departmentId,
    issuedBy,
    purpose: doc.purpose,
    createdBy: issuedBy,
  });

  const ledgerRows: Parameters<typeof insertLedger>[1][] = [];
  const assigned: { assetId: string; locationId: string; itemId: string }[] = [];
  let lineNo = 0;
  let totalQty = new Decimal(0);

  for (const line of doc.lines) {
    const product = await productInfo(client, ids, line.sku);
    let locationId: string;
    let assetId: string | null = null;
    let qty: Decimal;

    if (product.tracking_type === 'SERIALIZED') {
      if (!line.serial) throw new Error(`${line.sku}: serial required`);
      const { rows } = await client.query<{ id: string; location_id: string | null; status: string; warehouse_id: string }>(
        'SELECT id, location_id, status, warehouse_id FROM assets WHERE product_id = $1 AND serial_number = $2 FOR UPDATE',
        [product.id, line.serial],
      );
      const asset = rows[0];
      if (!asset || asset.status !== 'IN_STOCK' || asset.warehouse_id !== warehouseId || !asset.location_id) {
        throw new Error(`${line.sku} ${line.serial}: asset not available in ${doc.warehouseCode}`);
      }
      assetId = asset.id;
      locationId = asset.location_id;
      qty = new Decimal(1);
    } else {
      if (!line.slot || !line.quantity) throw new Error(`${line.sku}: slot and quantity required`);
      locationId = requireId(ids.locations, locationKey(doc.warehouseCode, line.slot), 'location');
      qty = new Decimal(line.quantity);
      assertQuantity(line.sku, qty, product);
    }

    // Lock the balance row (same as the Stock Engine).
    const { rows: balRows } = await client.query<{ quantity: string }>(
      'SELECT quantity FROM stock_balances WHERE product_id = $1 AND location_id = $2 FOR UPDATE',
      [product.id, locationId],
    );
    const available = new Decimal(balRows[0]?.quantity ?? 0);
    if (available.lt(qty)) {
      throw new Error(`${line.sku}: insufficient stock (${available.toString()} < ${qty.toString()})`);
    }

    const { rows: itemRows } = await client.query<{ id: string }>(
      `INSERT INTO stock_transaction_items(transaction_id, line_no, product_id, asset_id, serial_number, from_location_id, quantity)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [header.id, ++lineNo, product.id, assetId, line.serial ?? null, locationId, qty.toFixed(4)],
    );
    totalQty = totalQty.plus(qty);
    ledgerRows.push({ txId: header.id, itemId: itemRows[0].id, type: 'STOCK_OUT', direction: 'OUT', productId: product.id, warehouseId, locationId, assetId, quantity: qty.toFixed(4), date: doc.transactionDate, createdBy: issuedBy });
    if (assetId) assigned.push({ assetId, locationId, itemId: itemRows[0].id });
  }

  await postHeader(client, header.id, doc.transactionDate, issuedBy, totalQty);
  for (const row of ledgerRows) await insertLedger(client, row);

  for (const a of assigned) {
    await client.query(
      `UPDATE assets SET status = 'ASSIGNED', location_id = NULL, current_holder_id = $2, current_department_id = $3,
                         version = version + 1, updated_by = $4
        WHERE id = $1`,
      [a.assetId, requesterId, departmentId, issuedBy],
    );
    const { rows: asgRows } = await client.query<{ id: string }>(
      `INSERT INTO asset_assignments(asset_id, assignee_id, department_id, issue_transaction_id, issue_item_id,
                                     assigned_at, assigned_by, condition_on_issue)
       SELECT $1, $2, $3, $4, $5, ${POSTED_AT_SQL.replace('$1', '$6')}, $7, condition FROM assets WHERE id = $1
       RETURNING id`,
      [a.assetId, requesterId, departmentId, header.id, a.itemId, doc.transactionDate, issuedBy],
    );
    await client.query(
      `INSERT INTO asset_history(asset_id, event_type, from_status, to_status, from_warehouse_id, from_location_id,
                                 to_holder_id, transaction_id, assignment_id, details, occurred_at, performed_by)
       VALUES ($1, 'ASSIGNED', 'IN_STOCK', 'ASSIGNED', $2, $3, $4, $5, $6, $7::jsonb, ${POSTED_AT_SQL.replace('$1', '$8')}, $9)`,
      [a.assetId, warehouseId, a.locationId, requesterId, header.id, asgRows[0].id, JSON.stringify({ transactionNo: header.transactionNo, purpose: doc.purpose }), doc.transactionDate, issuedBy],
    );
  }

  await audit(client, issuedBy, 'STOCK_OUT.POST', header.id, warehouseId, {
    transactionNo: header.transactionNo,
    requesterId,
    purpose: doc.purpose,
    lines: lineNo,
    totalQuantity: totalQty.toFixed(4),
  });
  return header.transactionNo;
}

export async function seedStockDocuments(client: TxClient, ids: MasterDataIds): Promise<string[]> {
  const posted: string[] = [];
  for (const doc of STOCK_IN_DOCUMENTS) {
    const no = await postSeedStockIn(client, ids, doc);
    if (no) posted.push(no);
  }
  for (const doc of STOCK_OUT_DOCUMENTS) {
    const no = await postSeedStockOut(client, ids, doc);
    if (no) posted.push(no);
  }
  return posted;
}
