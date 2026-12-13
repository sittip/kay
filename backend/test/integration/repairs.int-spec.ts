// File: backend/test/integration/repairs.int-spec.ts
// V3 Repair Management through the real HTTP pipeline: the full workflow (REP-YYYY-###### numbers,
// SLA due time, status history, asset status in step), assigned assets returning to their holder,
// NOT_REPAIRED outcomes, cancellation by the reporter, who may report / read / act (employee own
// assets only, warehouse scope, technician vs asset officer), in-app notifications, logs with parts
// (no price), overdue + stats, the transfer override for assets in repair, and races on duplicate
// requests and concurrent workflow steps. Stock invariants are checked after every test.
import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { DatabaseService } from '../../src/database/database.service';
import { checkIntegrity } from '../../src/database/integrity';
import { SEED_ADMIN_EMAIL } from '../../src/database/seeds/data/users';
import { runSeed } from '../../src/database/seeds/seed';
import { createTestApp, createTokenFactory } from '../helpers/test-app';
import { createDatabaseService, createTestDatabase, TestDatabase } from '../helpers/test-db';

const ADMIN = SEED_ADMIN_EMAIL;
const INV_ADMIN = 'inventory.admin@example.com';
const STAFF_BKK = 'staff.bkk@example.com';
const STAFF_CNX = 'staff.cnx@example.com';
const VIEWER = 'viewer@example.com';
const OFFICER = 'asset.officer@example.com';
const TECHNICIAN = 'technician@example.com';
const SOMCHAI = 'somchai@example.com';
const SUDA = 'suda@example.com';

type Body = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const status =
  (expected: number) =>
  <R extends { status: number; body: unknown }>(res: R): R => {
    if (res.status !== expected) throw new Error(`expected ${expected}, got ${res.status}: ${JSON.stringify(res.body)}`);
    return res;
  };

describe('HTTP: repair management', () => {
  let db: TestDatabase;
  let service: DatabaseService;
  let app: INestApplication;
  const tokenFor = createTokenFactory();
  const http = () => request(app.getHttpServer());
  const as = async (email: string) => ({ Authorization: `Bearer ${await tokenFor(email)}` });
  const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await service.query(sql, params)).rows[0] as T;
  const userId = async (email: string) => (await one<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [email])).id;

  let hq: string;
  let cnx: string;
  let slot: string;
  let cnxSlot: string;
  let notebook: string;
  let somchai: string;
  let technician: string;

  const assetRow = (id: string) =>
    one<{ status: string; condition: string; location_id: string | null; current_holder_id: string | null; warehouse_id: string }>(
      'SELECT status, condition, location_id, current_holder_id, warehouse_id FROM assets WHERE id = $1',
      [id],
    );

  const receive = async (n: number, warehouseId = hq, toLocationId = slot): Promise<string[]> => {
    const serials = Array.from({ length: n }, () => `RP-${randomUUID().slice(0, 12)}`);
    const res = await http()
      .post('/api/v1/stock-in')
      .set(await as(ADMIN))
      .set('Idempotency-Key', randomUUID())
      .send({ warehouseId, lines: [{ productId: notebook, toLocationId, quantity: String(n), serialNumbers: serials }] })
      .then(status(201));
    return (res.body.items as { assetId: string }[]).map((i) => i.assetId);
  };
  const issue = async (assetId: string, requesterId: string) =>
    http()
      .post('/api/v1/stock-out')
      .set(await as(ADMIN))
      .set('Idempotency-Key', randomUUID())
      .send({ warehouseId: hq, requesterId, purpose: 'ใช้งาน', lines: [{ productId: notebook, assetId }] })
      .then(status(201));
  const report = async (assetId: string, email = STAFF_BKK, body: Body = {}) =>
    http()
      .post('/api/v1/repairs')
      .set(await as(email))
      .send({ assetId, problemType: 'HARDWARE_FAILURE', problemDetail: 'เปิดไม่ติด ไฟไม่เข้า', ...body });
  const act = async (id: string, action: string, email = TECHNICIAN, body: Body = {}) =>
    http().post(`/api/v1/repairs/${id}/${action}`).set(await as(email)).send(body);
  const detail = async (id: string, email = ADMIN) => http().get(`/api/v1/repairs/${id}`).set(await as(email));
  const unread = async (email: string) =>
    (await http().get('/api/v1/notifications/unread-count').set(await as(email)).then(status(200))).body.unread as number;

  beforeAll(async () => {
    db = await createTestDatabase('repairs');
    service = createDatabaseService(db.url, 10);
    await service.withTransaction((c) => runSeed(c), { maxRetries: 0 });
    app = await createTestApp(db.url, { DATABASE_POOL_MAX: '30' });

    hq = (await one<{ id: string }>(`SELECT id FROM warehouses WHERE code = 'WH-BKK-HQ'`)).id;
    cnx = (await one<{ id: string }>(`SELECT id FROM warehouses WHERE code = 'WH-CNX'`)).id;
    const emptySlot = async (wh: string) =>
      (
        await one<{ id: string }>(
          `SELECT l.id FROM warehouse_locations l
            WHERE l.warehouse_id = $1 AND l.level = 'SLOT' AND l.is_active AND l.capacity IS NULL
              AND NOT EXISTS (SELECT 1 FROM stock_balances b WHERE b.location_id = l.id)
            ORDER BY l.full_code LIMIT 1`,
          [wh],
        )
      ).id;
    slot = await emptySlot(hq);
    cnxSlot = await emptySlot(cnx);
    notebook = (await one<{ id: string }>(`SELECT id FROM products WHERE sku = 'NB-DELL-5440'`)).id;
    somchai = await userId(SOMCHAI);
    technician = await userId(TECHNICIAN);
  });

  afterEach(async () => {
    expect(await service.withTransaction((c) => checkIntegrity(c))).toEqual({
      reconciliationMismatches: 0,
      assetBalanceMismatches: 0,
      negativeBalances: 0,
      openAssignmentsWithoutHolder: 0,
      repairStatusMismatches: 0,
      lotMismatches: 0,
    });
  });

  afterAll(async () => {
    await app.close();
    await service.onModuleDestroy();
    await db.drop();
  });

  describe('workflow', () => {
    it('runs a shelf asset through request → receive → start → wait parts → complete → close', async () => {
      const [a] = await receive(1);
      const year = new Date().toLocaleString('en-CA', { timeZone: 'Asia/Bangkok' }).slice(0, 4);
      const created = await report(a, STAFF_BKK, { priority: 'URGENT' }).then(status(201));
      const id = created.body.id as string;
      expect(created.body).toMatchObject({
        repairNo: expect.stringMatching(new RegExp(`^REP-${year}-\\d{6}$`)),
        status: 'REPAIR_REQUESTED',
        priority: 'URGENT',
        problemType: 'HARDWARE_FAILURE',
        assetId: a,
        assetStatus: 'REPAIR_REQUESTED',
        warehouseId: hq,
        technicianId: null,
        overdue: false,
        legacyNo: null,
      });
      const slaHours = (new Date(created.body.dueAt).getTime() - new Date(created.body.reportedAt).getTime()) / 3_600_000;
      expect(Math.round(slaHours)).toBe(24); // URGENT
      expect(await assetRow(a)).toMatchObject({ status: 'REPAIR_REQUESTED', location_id: slot });
      expect(created.headers.etag).toBeDefined();

      // A second request for the same asset is refused while this one is open.
      const dup = await report(a, ADMIN).then(status(409));
      expect(dup.body.code).toBe('REPAIR_ALREADY_OPEN');

      const received = await act(id, 'receive').then(status(200));
      expect(received.body).toMatchObject({ status: 'RECEIVED', technicianId: technician, assetStatus: 'REPAIR_REQUESTED' });
      expect(received.body.receivedAt).not.toBeNull();

      const started = await act(id, 'start', TECHNICIAN, { vendorName: 'ศูนย์บริการ Dell', isWarrantyClaim: true }).then(status(200));
      expect(started.body).toMatchObject({ status: 'UNDER_REPAIR', assetStatus: 'UNDER_REPAIR', vendorName: 'ศูนย์บริการ Dell', isWarrantyClaim: true });

      await act(id, 'wait-parts', TECHNICIAN, { remark: 'รอบอร์ดจากศูนย์' }).then(status(200));
      expect(await assetRow(a)).toMatchObject({ status: 'WAITING_PARTS' });
      await act(id, 'close').then(status(409)); // not completed yet

      const logged = await http()
        .post(`/api/v1/repairs/${id}/logs`)
        .set(await as(TECHNICIAN))
        .send({ findings: 'บอร์ดไหม้', actionTaken: 'เปลี่ยนบอร์ด' })
        .then(status(201));
      expect(logged.body.logs).toHaveLength(1);
      expect(logged.body.logs[0]).toMatchObject({ findings: 'บอร์ดไหม้', actionTaken: 'เปลี่ยนบอร์ด', parts: [] });
      await http().post(`/api/v1/repairs/${id}/logs`).set(await as(TECHNICIAN)).send({}).then(status(400));
      // Parts are no longer typed into a log: they are issued from stock (POST /repairs/{id}/parts).
      const typed = await http()
        .post(`/api/v1/repairs/${id}/logs`)
        .set(await as(TECHNICIAN))
        .send({ findings: 'x', parts: [{ partName: 'Mainboard', quantity: '1' }] })
        .then(status(400));
      expect(typed.body.details).toEqual([expect.objectContaining({ field: 'parts' })]);

      const completed = await act(id, 'complete', TECHNICIAN, { outcome: 'REPAIRED', result: 'เปลี่ยนบอร์ดแล้วใช้งานได้', conditionAfter: 'GOOD' }).then(status(200));
      expect(completed.body).toMatchObject({ status: 'COMPLETED', outcome: 'REPAIRED', conditionAfter: 'GOOD', assetStatus: 'REPAIRED' });
      expect(await assetRow(a)).toMatchObject({ status: 'REPAIRED', condition: 'GOOD', location_id: slot });

      const closed = await act(id, 'close', OFFICER, { remark: 'ตรวจรับแล้ว' }).then(status(200));
      expect(closed.body).toMatchObject({ status: 'CLOSED', assetStatus: 'IN_STOCK', closedByName: expect.any(String) });
      expect(closed.body.actions).toEqual({
        receive: false, assign: false, diagnose: false, start: false, waitParts: false, complete: false, close: false, cancel: false, log: false, attach: false,
        issueParts: false, returnParts: false,
      });
      expect(closed.body.statusHistory.map((h: Body) => `${h.fromStatus ?? ''}>${h.toStatus}`)).toEqual([
        '>REPAIR_REQUESTED',
        'REPAIR_REQUESTED>RECEIVED',
        'RECEIVED>UNDER_REPAIR',
        'UNDER_REPAIR>WAITING_PARTS',
        'WAITING_PARTS>COMPLETED',
        'COMPLETED>CLOSED',
      ]);
      expect(await assetRow(a)).toMatchObject({ status: 'IN_STOCK', location_id: slot });
      await act(id, 'cancel', ADMIN, { reason: 'สาย' }).then(status(409));
      await http().post(`/api/v1/repairs/${id}/logs`).set(await as(TECHNICIAN)).send({ findings: 'x' }).then(status(409));

      // Asset side: history and repairs of the asset
      const history = await http().get(`/api/v1/assets/${a}/history`).set(await as(ADMIN)).then(status(200));
      expect(history.body.map((h: Body) => h.eventType)).toEqual(
        expect.arrayContaining(['REPAIR_REQUESTED', 'REPAIR_UPDATED', 'REPAIR_COMPLETED', 'REPAIR_CLOSED']),
      );
      const assetRepairs = await http().get(`/api/v1/assets/${a}/repairs`).set(await as(ADMIN)).then(status(200));
      expect(assetRepairs.body).toEqual([expect.objectContaining({ id, repairNo: created.body.repairNo, status: 'CLOSED', outcome: 'REPAIRED' })]);
      const assetDetail = await http().get(`/api/v1/assets/${a}`).set(await as(ADMIN)).then(status(200));
      expect(assetDetail.body.activeRepair).toBeNull();

      // A new request can be opened after closing.
      const again = await report(a).then(status(201));
      expect(again.body.repairNo).not.toBe(created.body.repairNo);
      await act(again.body.id, 'cancel', STAFF_BKK, { reason: 'แจ้งซ้ำ' }).then(status(200));
    });

    it('returns an assigned asset to its holder, including a NOT_REPAIRED outcome', async () => {
      const [a] = await receive(1);
      await issue(a, somchai);
      const created = await report(a, SOMCHAI, { problemType: 'SOFTWARE_PROBLEM', problemDetail: 'Windows บูตไม่ขึ้น', priority: 'LOW' }).then(status(201));
      expect(created.body).toMatchObject({ reporterId: somchai, assetStatus: 'REPAIR_REQUESTED', priority: 'LOW' });
      expect(await assetRow(a)).toMatchObject({ status: 'REPAIR_REQUESTED', current_holder_id: somchai, location_id: null });
      const assetDetail = await http().get(`/api/v1/assets/${a}`).set(await as(SOMCHAI)).then(status(200));
      expect(assetDetail.body.activeRepair).toMatchObject({ id: created.body.id, status: 'REPAIR_REQUESTED' });

      await act(created.body.id, 'receive', OFFICER, { technicianId: technician }).then(status(200));
      await act(created.body.id, 'start').then(status(200));
      const done = await act(created.body.id, 'complete', TECHNICIAN, { outcome: 'NOT_REPAIRED', result: 'ฮาร์ดดิสก์เสียต้องเปลี่ยนเครื่อง', conditionAfter: 'BROKEN' }).then(status(200));
      expect(done.body).toMatchObject({ status: 'UNREPAIRABLE', outcome: 'NOT_REPAIRED', assetStatus: 'ASSIGNED' });
      expect(await assetRow(a)).toMatchObject({ status: 'ASSIGNED', condition: 'BROKEN', current_holder_id: somchai });
      const closed = await act(created.body.id, 'close', TECHNICIAN).then(status(200));
      expect(closed.body.statusHistory.map((h: Body) => h.toStatus)).toEqual(['REPAIR_REQUESTED', 'RECEIVED', 'UNDER_REPAIR', 'UNREPAIRABLE', 'CLOSED']);
      expect(await assetRow(a)).toMatchObject({ status: 'ASSIGNED', current_holder_id: somchai });
    });

    it('repairs a DAMAGED shelf asset: repaired goes back IN_STOCK, not repaired or cancelled back to DAMAGED', async () => {
      const [a, b, c] = await receive(3);
      for (const id of [a, b, c]) await http().patch(`/api/v1/assets/${id}`).set(await as(ADMIN)).send({ condition: 'BROKEN' }).then(status(200));
      expect(await assetRow(a)).toMatchObject({ status: 'DAMAGED' });

      const fixed = await report(a).then(status(201));
      expect(fixed.body.assetStatus).toBe('REPAIR_REQUESTED');
      const before = await one<{ asset_status_before: string }>(`SELECT asset_status_before FROM repair_requests WHERE id = $1`, [fixed.body.id]);
      expect(before.asset_status_before).toBe('DAMAGED');
      await act(fixed.body.id, 'receive', OFFICER, { technicianId: technician }).then(status(200));
      await act(fixed.body.id, 'start').then(status(200));
      await act(fixed.body.id, 'complete', TECHNICIAN, { outcome: 'REPAIRED', result: 'เปลี่ยนจอ', conditionAfter: 'GOOD' }).then(status(200));
      expect(await assetRow(a)).toMatchObject({ status: 'REPAIRED', condition: 'GOOD' });
      const closed = await act(fixed.body.id, 'close', TECHNICIAN).then(status(200));
      expect(closed.body.assetStatus).toBe('IN_STOCK');
      expect(await assetRow(a)).toMatchObject({ status: 'IN_STOCK', condition: 'GOOD', location_id: slot });

      const notFixed = await report(b).then(status(201));
      await act(notFixed.body.id, 'receive', OFFICER, { technicianId: technician }).then(status(200));
      await act(notFixed.body.id, 'start').then(status(200));
      const done = await act(notFixed.body.id, 'complete', TECHNICIAN, { outcome: 'NOT_REPAIRED', result: 'ซ่อมไม่ได้', conditionAfter: 'BROKEN' }).then(status(200));
      expect(done.body).toMatchObject({ status: 'UNREPAIRABLE', assetStatus: 'DAMAGED' });
      expect(await assetRow(b)).toMatchObject({ status: 'DAMAGED', condition: 'BROKEN', location_id: slot });

      const cancelled = await report(c).then(status(201));
      const back = await act(cancelled.body.id, 'cancel', STAFF_BKK, { reason: 'แจ้งผิดเครื่อง' }).then(status(200));
      expect(back.body.assetStatus).toBe('DAMAGED');
      expect(await assetRow(c)).toMatchObject({ status: 'DAMAGED' });
    });

    it('lets the reporter cancel only while the request is new', async () => {
      const [a, b] = await receive(2);
      await issue(a, somchai);
      await issue(b, somchai);
      const first = await report(a, SOMCHAI).then(status(201));
      expect(first.body.actions).toMatchObject({ cancel: true, attach: true, receive: false, log: false });
      const cancelled = await act(first.body.id, 'cancel', SOMCHAI, { reason: 'ใช้งานได้แล้ว' }).then(status(200));
      expect(cancelled.body).toMatchObject({ status: 'CANCELLED', cancelReason: 'ใช้งานได้แล้ว', assetStatus: 'ASSIGNED' });
      await act(first.body.id, 'cancel', SOMCHAI, { reason: 'x' }).then(status(400)); // reason too short

      const second = await report(b, SOMCHAI).then(status(201));
      await act(second.body.id, 'receive').then(status(200));
      await act(second.body.id, 'cancel', SOMCHAI, { reason: 'ไม่ต้องซ่อมแล้ว' }).then(status(403));
      await act(second.body.id, 'cancel', TECHNICIAN, { reason: 'ผู้ใช้ขอยกเลิก' }).then(status(200));
      expect(await assetRow(b)).toMatchObject({ status: 'ASSIGNED', current_holder_id: somchai });
    });

    it('assigns technicians and validates them', async () => {
      const [a] = await receive(1);
      const created = await report(a).then(status(201));
      const technicians = await http().get('/api/v1/repairs/technicians').query({ warehouseId: hq }).set(await as(OFFICER)).then(status(200));
      expect(technicians.body.map((t: Body) => t.id)).toContain(technician);
      expect(technicians.body.map((t: Body) => t.id)).not.toContain(somchai);
      const bad = await act(created.body.id, 'assign', OFFICER, { technicianId: somchai });
      expect([400, 404, 409]).toContain(bad.status);
      await act(created.body.id, 'assign', TECHNICIAN, { technicianId: technician }).then(status(403)); // no repair.assign
      const assigned = await act(created.body.id, 'assign', OFFICER, { technicianId: technician }).then(status(200));
      expect(assigned.body).toMatchObject({ technicianId: technician, status: 'REPAIR_REQUESTED' });
      const mine = await http().get('/api/v1/repairs').query({ assignedToMe: true }).set(await as(TECHNICIAN)).then(status(200));
      expect(mine.body.data.map((r: Body) => r.id)).toContain(created.body.id);
      await act(created.body.id, 'cancel', OFFICER, { reason: 'ทดสอบเสร็จ' }).then(status(200));
    });
  });

  describe('diagnosis and spare parts (business rule 12)', () => {
    let ram: string;
    let partsSlot: string;
    const qtyAt = async (productId: string, locationId: string) =>
      (await one<{ q: string } | undefined>(`SELECT trim_scale(quantity)::text AS q FROM stock_balances WHERE product_id = $1 AND location_id = $2`, [productId, locationId]))?.q ?? '0';
    const lotQty = async (lotNo: string) =>
      (
        await one<{ q: string } | undefined>(
          `SELECT trim_scale(sum(b.quantity))::text AS q FROM lot_balances b JOIN lots l ON l.id = b.lot_id WHERE l.lot_no = $1 AND l.product_id = $2`,
          [lotNo, ram],
        )
      )?.q ?? '0';
    const issueParts = async (id: string, body: Body, email = ADMIN, key = randomUUID()) =>
      http().post(`/api/v1/repairs/${id}/parts`).set(await as(email)).set('Idempotency-Key', key).send(body);
    const returnParts = async (id: string, body: Body, email = ADMIN) =>
      http().post(`/api/v1/repairs/${id}/parts/return`).set(await as(email)).set('Idempotency-Key', randomUUID()).send(body);
    const ramLine = (quantity: string, extra: Body = {}) => ({ productId: ram, fromLocationId: partsSlot, quantity, ...extra });

    beforeAll(async () => {
      ram = (await one<{ id: string }>(`SELECT id FROM products WHERE sku = 'SP-RAM-16G'`)).id;
      partsSlot = (
        await one<{ id: string }>(
          `SELECT l.id FROM warehouse_locations l
            WHERE l.warehouse_id = $1 AND l.level = 'SLOT' AND l.is_active AND l.capacity IS NULL AND l.id <> $2
              AND NOT EXISTS (SELECT 1 FROM stock_balances b WHERE b.location_id = l.id)
            ORDER BY l.full_code LIMIT 1`,
          [hq, slot],
        )
      ).id;
      for (const [lotNo, quantity] of [['RAM-A', '3'], ['RAM-B', '5']]) {
        await http()
          .post('/api/v1/stock-in')
          .set(await as(ADMIN))
          .set('Idempotency-Key', randomUUID())
          .send({ warehouseId: hq, lines: [{ productId: ram, toLocationId: partsSlot, quantity, lotNo }] })
          .then(status(201));
      }
    });

    it('diagnoses, issues parts from stock by lot (FIFO), returns the unused ones and counts what was used', async () => {
      const [a] = await receive(1);
      const created = await report(a).then(status(201));
      const id = created.body.id as string;
      await act(id, 'diagnose').then(status(409)); // must be received first
      await act(id, 'receive', OFFICER, { technicianId: technician }).then(status(200));
      const diagnosing = await act(id, 'diagnose', TECHNICIAN, { remark: 'ตรวจพบแรมเสีย' }).then(status(200));
      expect(diagnosing.body).toMatchObject({ status: 'DIAGNOSING', assetStatus: 'UNDER_REPAIR', diagnosedAt: expect.any(String) });
      expect(await assetRow(a)).toMatchObject({ status: 'UNDER_REPAIR' });
      // the assigned technician may issue parts (repair.parts.issue), but only from a warehouse they operate (WH-BKK-IT)
      expect(diagnosing.body.actions).toMatchObject({ start: true, waitParts: true, complete: true, issueParts: true });
      expect((await detail(id, ADMIN)).body.actions).toMatchObject({ issueParts: true, returnParts: false });

      const noAccess = await issueParts(id, { warehouseId: hq, lines: [ramLine('1')] }, TECHNICIAN).then(status(403));
      expect(noAccess.body.code).toBe('WAREHOUSE_ACCESS_DENIED');
      const bad = await issueParts(id, { warehouseId: hq, lines: [ramLine('1'), { productId: notebook, fromLocationId: slot, quantity: '1' }] }).then(status(400));
      // a serialized product is issued by asset (decision A), not by slot + quantity
      expect(bad.body.details).toEqual([expect.objectContaining({ field: 'lines.1.assetId' })]);
      const tooMany = await issueParts(id, { warehouseId: hq, lines: [ramLine('99')] }).then(status(409));
      expect(tooMany.body.code).toBe('INSUFFICIENT_STOCK');
      expect(await qtyAt(ram, partsSlot)).toBe('8');

      const key = randomUUID();
      const issued = await issueParts(id, { warehouseId: hq, remarks: 'เปลี่ยนแรม', lines: [ramLine('4')] }, ADMIN, key).then(status(201));
      expect(issued.body.transactionNo).toMatch(/^OUT-\d{4}-\d{6}$/);
      const replay = await issueParts(id, { warehouseId: hq, remarks: 'เปลี่ยนแรม', lines: [ramLine('4')] }, ADMIN, key).then(status(200));
      expect(replay.headers['idempotent-replay']).toBe('true');
      expect(replay.body.transactionId).toBe(issued.body.transactionId);
      expect(await qtyAt(ram, partsSlot)).toBe('4');
      expect([await lotQty('RAM-A'), await lotQty('RAM-B')]).toEqual(['0', '4']); // oldest lot first
      const doc = await one<{ repair_id: string; requester_id: string; reference_doc_no: string; purpose: string }>(
        'SELECT repair_id, requester_id, reference_doc_no, purpose FROM stock_transactions WHERE id = $1',
        [issued.body.transactionId],
      );
      expect(doc).toEqual({ repair_id: id, requester_id: technician, reference_doc_no: created.body.repairNo, purpose: `อะไหล่ซ่อม ${created.body.repairNo}` });

      const parts = issued.body.repair.parts as Body[];
      expect(parts.map((p) => [p.lotNo, p.quantity, p.usedQuantity])).toEqual([['RAM-A', '3', '3'], ['RAM-B', '1', '1']]);
      expect(parts[0]).toMatchObject({ sku: 'SP-RAM-16G', transactionNo: issued.body.transactionNo, documentStatus: 'POSTED', returnedQuantity: '0' });
      for (const part of parts) expect(Object.keys(part).some((k) => /price|cost|amount/i.test(k))).toBe(false);
      expect(issued.body.repair.actions).toMatchObject({ returnParts: true });

      // Return one unused module from lot RAM-A: stock and lot balance come back, "used" goes down.
      await returnParts(id, { warehouseId: hq, lines: [{ referenceItemId: randomUUID(), toLocationId: partsSlot, quantity: '1' }] }).then(status(400));
      await returnParts(id, { warehouseId: hq, lines: [{ referenceItemId: parts[0].itemId, toLocationId: partsSlot, quantity: '4' }] }).then(status(409));
      const back = await returnParts(id, { warehouseId: hq, lines: [{ referenceItemId: parts[0].itemId, toLocationId: partsSlot, quantity: '1' }] }).then(status(201));
      expect(back.body.transactionNo).toMatch(/^RTN-\d{4}-\d{6}$/);
      expect(await qtyAt(ram, partsSlot)).toBe('5');
      expect(await lotQty('RAM-A')).toBe('1');
      expect(back.body.repair.parts.map((p: Body) => [p.lotNo, p.returnedQuantity, p.usedQuantity])).toEqual([['RAM-A', '1', '2'], ['RAM-B', '0', '1']]);
      expect(back.body.repair.partDocuments.map((d: Body) => d.type)).toEqual(['STOCK_OUT', 'RETURN']);

      // Unrepairable: no more parts can be issued, unused ones can still come back, then close.
      const done = await act(id, 'complete', TECHNICIAN, { outcome: 'NOT_REPAIRED', result: 'บอร์ดเสียเพิ่ม ซ่อมไม่คุ้ม', conditionAfter: 'BROKEN' }).then(status(200));
      expect(done.body).toMatchObject({ status: 'UNREPAIRABLE', outcome: 'NOT_REPAIRED', assetStatus: 'DAMAGED' });
      const late = await issueParts(id, { warehouseId: hq, lines: [ramLine('1')] }).then(status(409));
      expect(late.body.code).toBe('REPAIR_INVALID_STATUS');
      await returnParts(id, { warehouseId: hq, lines: [{ referenceItemId: parts[1].itemId, toLocationId: partsSlot, quantity: '1' }] }).then(status(201));
      const closed = await act(id, 'close', TECHNICIAN).then(status(200));
      expect(closed.body.statusHistory.map((h: Body) => h.toStatus)).toEqual(['REPAIR_REQUESTED', 'RECEIVED', 'DIAGNOSING', 'UNREPAIRABLE', 'CLOSED']);
      expect(closed.body.parts.map((p: Body) => p.usedQuantity)).toEqual(['2', '0']);
      expect(await qtyAt(ram, partsSlot)).toBe('6');

      // The database itself refuses parts for a closed request and links of other document types.
      const adminId = await userId(ADMIN);
      await expect(
        service.query(
          `INSERT INTO stock_transactions (transaction_no, transaction_type, warehouse_id, created_by, repair_id) VALUES ('OUT-TEST-1', 'STOCK_OUT', $1, $2, $3)`,
          [hq, adminId, id],
        ),
      ).rejects.toMatchObject({ hint: 'REPAIR_INVALID_STATUS' });
      await expect(
        service.query(
          `INSERT INTO stock_transactions (transaction_no, transaction_type, warehouse_id, created_by, repair_id) VALUES ('IN-TEST-1', 'STOCK_IN', $1, $2, $3)`,
          [hq, adminId, id],
        ),
      ).rejects.toMatchObject({ constraint: 'chk_tx_repair_type' });
    });

    it('lets warehouse staff issue parts, keeps other warehouses out and refuses requests that are not being worked on', async () => {
      const [a] = await receive(1);
      const created = await report(a).then(status(201));
      const id = created.body.id as string;
      const fresh = await issueParts(id, { warehouseId: hq, lines: [ramLine('1')] }).then(status(409)); // REPAIR_REQUESTED
      expect(fresh.body.code).toBe('REPAIR_INVALID_STATUS');
      await act(id, 'receive', OFFICER, { technicianId: technician }).then(status(200));
      await issueParts(id, { warehouseId: hq, lines: [ramLine('1')] }, STAFF_CNX).then(status(404)); // cannot see the request
      const byStaff = await issueParts(id, { warehouseId: hq, lines: [ramLine('1')] }, STAFF_BKK).then(status(201));
      expect(byStaff.body.repair).toMatchObject({ status: 'RECEIVED' });
      expect(byStaff.body.repair.parts).toHaveLength(1);
      await act(id, 'cancel', OFFICER, { reason: 'ทดสอบเสร็จ' }).then(status(200));
      await issueParts(id, { warehouseId: hq, lines: [ramLine('1')] }).then(status(409));
      // A cancelled request keeps its parts history; the unused module can still come back.
      await returnParts(id, { warehouseId: hq, lines: [{ referenceItemId: byStaff.body.repair.parts[0].itemId, toLocationId: partsSlot, quantity: '1' }] }, STAFF_BKK).then(status(201));
    });
    it('lets the assigned technician issue and return their own parts, and nothing more (repair.parts.issue)', async () => {
      const it_ = (await one<{ id: string }>(`SELECT id FROM warehouses WHERE code = 'WH-BKK-IT'`)).id;
      const itSlot = (
        await one<{ id: string }>(
          `SELECT l.id FROM warehouse_locations l
            WHERE l.warehouse_id = $1 AND l.level = 'SLOT' AND l.is_active
              AND NOT EXISTS (SELECT 1 FROM stock_balances b WHERE b.location_id = l.id)
            ORDER BY l.full_code DESC LIMIT 1`,
          [it_],
        )
      ).id;
      await http()
        .post('/api/v1/stock-in')
        .set(await as(ADMIN))
        .set('Idempotency-Key', randomUUID())
        .send({ warehouseId: it_, lines: [{ productId: ram, toLocationId: itSlot, quantity: '5', lotNo: 'RAM-T' }] })
        .then(status(201));
      const itLine = (quantity: string) => ({ productId: ram, fromLocationId: itSlot, quantity });

      // Not assigned to the technician: refused, and the button is hidden.
      const [a, b] = await receive(2);
      const other = (await report(a).then(status(201))).body.id as string;
      await act(other, 'receive', OFFICER).then(status(200));
      expect((await detail(other, TECHNICIAN)).body.actions).toMatchObject({ issueParts: false, returnParts: false });
      const notMine = await issueParts(other, { warehouseId: it_, lines: [itLine('1')] }, TECHNICIAN).then(status(403));
      expect(notMine.body.details).toMatchObject({ reason: 'NOT_ASSIGNED_TECHNICIAN' });
      // Parts issued by the admin (to the admin) on that request cannot be returned by the technician once assigned.
      const byAdmin = await issueParts(other, { warehouseId: it_, lines: [itLine('1')] }).then(status(201));
      await act(other, 'assign', OFFICER, { technicianId: technician }).then(status(200));
      expect((await detail(other, TECHNICIAN)).body.actions).toMatchObject({ issueParts: true, returnParts: false });
      const notHolder = await returnParts(other, { warehouseId: it_, lines: [{ referenceItemId: byAdmin.body.repair.parts[0].itemId, toLocationId: itSlot, quantity: '1' }] }, TECHNICIAN).then(status(403));
      expect(notHolder.body.details).toMatchObject({ reason: 'NOT_PARTS_HOLDER' });
      await returnParts(other, { warehouseId: it_, lines: [{ referenceItemId: byAdmin.body.repair.parts[0].itemId, toLocationId: itSlot, quantity: '1' }] }).then(status(201));

      // Assigned: the technician issues to themselves, even with employee self-service switched off.
      const mine = (await report(b).then(status(201))).body.id as string;
      await act(mine, 'receive', OFFICER, { technicianId: technician }).then(status(200));
      await service.query(`UPDATE system_settings SET value = 'false'::jsonb WHERE key = 'stock.employee_self_service'`);
      try {
        const issued = await issueParts(mine, { warehouseId: it_, lines: [itLine('2')] }, TECHNICIAN).then(status(201));
        const doc = await one<{ requester_id: string; created_by: string; repair_id: string }>(
          'SELECT requester_id, created_by, repair_id FROM stock_transactions WHERE id = $1',
          [issued.body.transactionId],
        );
        expect(doc).toEqual({ requester_id: technician, created_by: technician, repair_id: mine });
        expect(issued.body.repair.parts[0]).toMatchObject({ issuedToId: technician, quantity: '2' });
        expect(issued.body.repair.actions).toMatchObject({ returnParts: true });
        const back = await returnParts(mine, { warehouseId: it_, lines: [{ referenceItemId: issued.body.repair.parts[0].itemId, toLocationId: itSlot, quantity: '1' }] }, TECHNICIAN).then(status(201));
        expect(back.body.repair.parts[0]).toMatchObject({ returnedQuantity: '1', usedQuantity: '1' });
      } finally {
        await service.query(`UPDATE system_settings SET value = 'true'::jsonb WHERE key = 'stock.employee_self_service'`);
      }
      expect(await qtyAt(ram, itSlot)).toBe('4');

      // Reassigned away: the technician can no longer issue for the request.
      await service.query('UPDATE repair_requests SET assigned_technician_id = NULL WHERE id = $1', [mine]);
      await issueParts(mine, { warehouseId: it_, lines: [itLine('1')] }, TECHNICIAN).then(status(403));

      // It may look up where a part is (slot / lot) to pick it, but not read the stock otherwise.
      const avail = await http().get('/api/v1/inventory/availability').query({ productId: ram, warehouseId: it_ }).set(await as(TECHNICIAN)).then(status(200));
      expect(avail.body.slots.map((x: Body) => x.locationId)).toContain(itSlot);
      await http().get('/api/v1/inventory/lot-balances').query({ productId: ram, warehouseId: it_ }).set(await as(TECHNICIAN)).then(status(200));
      await http().get('/api/v1/inventory/balances').set(await as(TECHNICIAN)).then(status(403));
      await http().get('/api/v1/inventory/ledger').set(await as(TECHNICIAN)).then(status(403));

      // repair.parts.issue opens no other stock document.
      await http()
        .post('/api/v1/stock-out')
        .set(await as(TECHNICIAN))
        .set('Idempotency-Key', randomUUID())
        .send({ warehouseId: it_, purpose: 'x', lines: [itLine('1')] })
        .then(status(403));
      await http()
        .post('/api/v1/stock-in')
        .set(await as(TECHNICIAN))
        .set('Idempotency-Key', randomUUID())
        .send({ warehouseId: it_, lines: [{ productId: ram, toLocationId: itSlot, quantity: '1' }] })
        .then(status(403));
      await act(other, 'cancel', OFFICER, { reason: 'ทดสอบเสร็จ' }).then(status(200));
      await act(mine, 'cancel', OFFICER, { reason: 'ทดสอบเสร็จ' }).then(status(200));
    });
  });

  describe('serialized spare parts (decision A: retired as used in the repair)', () => {
    const issueParts = async (id: string, body: Body, email = ADMIN) =>
      http().post(`/api/v1/repairs/${id}/parts`).set(await as(email)).set('Idempotency-Key', randomUUID()).send(body);
    const returnParts = async (id: string, body: Body, email = ADMIN) =>
      http().post(`/api/v1/repairs/${id}/parts/return`).set(await as(email)).set('Idempotency-Key', randomUUID()).send(body);
    const reverse = async (txId: string) =>
      http().post(`/api/v1/stock-transactions/${txId}/reverse`).set(await as(ADMIN)).set('Idempotency-Key', randomUUID()).send({ reason: 'บันทึกผิด' });
    const partRow = (id: string) =>
      one<{ status: string; condition: string; location_id: string | null; current_holder_id: string | null; retirement_code: string | null; retirement_note: string | null }>(
        'SELECT status, condition, location_id, current_holder_id, retirement_code, retirement_note FROM assets WHERE id = $1',
        [id],
      );

    it('issues a serialized part off the books, returns it unused, and reverses both ways', async () => {
      const [a, part] = await receive(2);
      const created = await report(a).then(status(201));
      const id = created.body.id as string;
      await act(id, 'receive', OFFICER, { technicianId: technician }).then(status(200));
      const before = await partRow(part);

      const noAsset = await issueParts(id, { warehouseId: hq, lines: [{ productId: notebook, fromLocationId: slot, quantity: '1' }] }).then(status(400));
      expect(noAsset.body.details).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'lines.0.assetId' })]));
      const itself = await issueParts(id, { warehouseId: hq, lines: [{ productId: notebook, assetId: a }] }).then(status(409));
      expect(itself.body.code).toBe('ASSET_NOT_AVAILABLE'); // the asset under repair is not on the shelf

      const issued = await issueParts(id, { warehouseId: hq, lines: [{ productId: notebook, assetId: part }] }).then(status(201));
      expect(await partRow(part)).toMatchObject({ status: 'RETIRED', retirement_code: 'USED_IN_REPAIR', retirement_note: created.body.repairNo, location_id: null, current_holder_id: null });
      expect((await one<{ n: number }>('SELECT count(*)::int AS n FROM asset_assignments WHERE asset_id = $1', [part])).n).toBe(0);
      const line = issued.body.repair.parts[0];
      expect(line).toMatchObject({ assetId: part, quantity: '1', usedQuantity: '1', serialNumber: expect.any(String), assetCode: expect.stringMatching(/^AST-/) });
      const history = await one<{ event_type: string; to_status: string; details: Body }>(
        `SELECT event_type, to_status, details FROM asset_history WHERE asset_id = $1 AND transaction_id = $2`,
        [part, issued.body.transactionId],
      );
      expect(history).toMatchObject({ event_type: 'RETIRED', to_status: 'RETIRED', details: { retirementCode: 'USED_IN_REPAIR', repairNo: created.body.repairNo } });

      // A part inside another asset is not disposed of, and cannot be retired by hand with that code.
      const dispose = await http().post(`/api/v1/assets/${part}/dispose`).set(await as(ADMIN)).set('Idempotency-Key', randomUUID()).send({ method: 'SCRAPPED', reason: 'ทิ้ง' }).then(status(409));
      expect(dispose.body.code).toBe('ASSET_USED_IN_REPAIR');
      expect((await http().get(`/api/v1/assets/${part}`).set(await as(ADMIN)).then(status(200))).body).toMatchObject({ retirementCode: 'USED_IN_REPAIR', actions: { dispose: false } });
      await http().post(`/api/v1/assets/${a}/retire`).set(await as(ADMIN)).set('Idempotency-Key', randomUUID()).send({ code: 'USED_IN_REPAIR', reason: 'ใช้เป็นอะไหล่' }).then(status(400));

      // Not needed after all: it comes back to the shelf in the condition it left with.
      const back = await returnParts(id, { warehouseId: hq, lines: [{ referenceItemId: line.itemId, toLocationId: slot }] }).then(status(201));
      expect(await partRow(part)).toMatchObject({ status: 'IN_STOCK', condition: before.condition, location_id: slot, retirement_code: null, retirement_note: null });
      expect(back.body.repair.parts[0]).toMatchObject({ returnedQuantity: '1', usedQuantity: '0' });
      await returnParts(id, { warehouseId: hq, lines: [{ referenceItemId: line.itemId, toLocationId: slot }] }).then(status(409));

      // The return was a mistake: reversing it puts the part back into the repair.
      await reverse(back.body.transactionId).then(status(201));
      expect(await partRow(part)).toMatchObject({ status: 'RETIRED', retirement_code: 'USED_IN_REPAIR', retirement_note: created.body.repairNo, location_id: null });
      // The issue itself was a mistake: reversing it puts the part back on its slot.
      await reverse(issued.body.transactionId).then(status(201));
      expect(await partRow(part)).toMatchObject({ status: 'IN_STOCK', location_id: slot, retirement_code: null });
      await act(id, 'cancel', OFFICER, { reason: 'ทดสอบเสร็จ' }).then(status(200));
    });
  });

  describe('who may report, read and act', () => {
    it('lets employees report and see only their own requests', async () => {
      const [mine, shelf] = await receive(2);
      await issue(mine, somchai);
      await report(shelf, SOMCHAI).then(status(404)); // not their asset
      const own = await report(mine, SOMCHAI).then(status(201));
      await detail(own.body.id, SOMCHAI).then(status(200));
      await detail(own.body.id, SUDA).then(status(404));
      const list = await http().get('/api/v1/repairs').set(await as(SUDA)).then(status(200));
      expect(list.body.data.map((r: Body) => r.id)).not.toContain(own.body.id);
      const somchaiList = await http().get('/api/v1/repairs').query({ mine: true }).set(await as(SOMCHAI)).then(status(200));
      expect(somchaiList.body.data.map((r: Body) => r.id)).toContain(own.body.id);
      await http().get('/api/v1/repairs/stats').set(await as(SOMCHAI)).then(status(403));
      await act(own.body.id, 'receive', SOMCHAI).then(status(403));
      await act(own.body.id, 'cancel', SOMCHAI, { reason: 'ทดสอบเสร็จ' }).then(status(200));
    });

    it('scopes warehouse staff by warehouse and keeps the viewer read-only', async () => {
      const [a] = await receive(1);
      await report(a, STAFF_CNX).then(status(404)); // HQ is outside their warehouses
      const created = await report(a, STAFF_BKK).then(status(201));
      await detail(created.body.id, STAFF_CNX).then(status(404));
      const cnxList = await http().get('/api/v1/repairs').set(await as(STAFF_CNX)).then(status(200));
      expect(cnxList.body.data.map((r: Body) => r.id)).not.toContain(created.body.id);
      await detail(created.body.id, VIEWER).then(status(200));
      await report(a, VIEWER).then(status(403));
      await act(created.body.id, 'receive', VIEWER).then(status(403));
      await act(created.body.id, 'receive', STAFF_BKK).then(status(403)); // staff report, technicians work
      const tech = await detail(created.body.id, TECHNICIAN).then(status(200));
      expect(tech.body.actions).toMatchObject({ receive: true, start: false, assign: false, log: true });
      await act(created.body.id, 'cancel', INV_ADMIN, { reason: 'ทดสอบเสร็จ' }).then(status(200));
    });

    it('refuses repair requests for assets that are not in service', async () => {
      const [a] = await receive(1);
      await http().post(`/api/v1/assets/${a}/retire`).set(await as(ADMIN)).set('Idempotency-Key', randomUUID()).send({ code: 'OBSOLETE', reason: 'ตกรุ่น' }).then(status(201));
      const res = await report(a, ADMIN).then(status(409));
      expect(res.body.code).toBe('INVALID_ASSET_TRANSITION');
      await report(randomUUID(), ADMIN).then(status(404));
      await report(a, ADMIN, { problemDetail: 'x' }).then(status(400));
      await report(a, ADMIN, { problemType: 'ALIENS' }).then(status(400));
    });
  });

  describe('notifications', () => {
    it('notifies managers on a new request, the reporter on progress and closers on completion', async () => {
      const [a] = await receive(1);
      await issue(a, somchai);
      const before = { tech: await unread(TECHNICIAN), officer: await unread(OFFICER), somchai: await unread(SOMCHAI) };
      const created = await report(a, SOMCHAI).then(status(201));
      expect(await unread(TECHNICIAN)).toBe(before.tech + 1);
      expect(await unread(OFFICER)).toBe(before.officer + 1);
      expect(await unread(SOMCHAI)).toBe(before.somchai); // never notified of their own action

      await act(created.body.id, 'receive').then(status(200));
      expect(await unread(SOMCHAI)).toBe(before.somchai + 1);
      await act(created.body.id, 'start').then(status(200));
      const officerBefore = await unread(OFFICER);
      await act(created.body.id, 'complete', TECHNICIAN, { outcome: 'REPAIRED', result: 'ล้างเครื่องใหม่', conditionAfter: 'GOOD' }).then(status(200));
      expect(await unread(OFFICER)).toBe(officerBefore + 1);

      const list = await http().get('/api/v1/notifications').set(await as(SOMCHAI)).then(status(200));
      const latest = list.body.data[0];
      expect(latest).toMatchObject({ type: 'REPAIR_STATUS', link: `/repairs/${created.body.id}`, entityId: created.body.id, readAt: null });
      const read = await http().post(`/api/v1/notifications/${latest.id}/read`).set(await as(SOMCHAI)).then(status(200));
      expect(read.body.readAt).not.toBeNull();
      await http().post(`/api/v1/notifications/${latest.id}/read`).set(await as(SUDA)).then(status(404));
      await http().post('/api/v1/notifications/read-all').set(await as(SOMCHAI)).then(status(204));
      expect(await unread(SOMCHAI)).toBe(0);
      await act(created.body.id, 'close', OFFICER).then(status(200));
    });
  });

  describe('overdue and stats', () => {
    it('flags overdue requests and reports stats', async () => {
      const [a] = await receive(1);
      const created = await report(a, ADMIN, { priority: 'HIGH' }).then(status(201));
      await service.query(`UPDATE repair_requests SET due_at = now() - interval '1 hour', reported_at = now() - interval '2 days' WHERE id = $1`, [created.body.id]);
      const overdue = await http().get('/api/v1/repairs').query({ overdue: true }).set(await as(OFFICER)).then(status(200));
      expect(overdue.body.data.map((r: Body) => r.id)).toContain(created.body.id);
      expect(overdue.body.data.every((r: Body) => r.overdue)).toBe(true);
      const stats = await http().get('/api/v1/repairs/stats').set(await as(OFFICER)).then(status(200));
      expect(stats.body.overdue).toBeGreaterThanOrEqual(1);
      expect(stats.body.byStatus.REPAIR_REQUESTED).toBeGreaterThanOrEqual(1);
      expect(stats.body.total).toBe(Object.values(stats.body.byStatus as Record<string, number>).reduce((n, c) => n + c, 0));
      expect(stats.body.mostRepaired.length).toBeGreaterThan(0);
      await act(created.body.id, 'cancel', ADMIN, { reason: 'ทดสอบเสร็จ' }).then(status(200));
      const after = await http().get('/api/v1/repairs').query({ overdue: true }).set(await as(OFFICER)).then(status(200));
      expect(after.body.data.map((r: Body) => r.id)).not.toContain(created.body.id);
    });
  });

  describe('stock while in repair', () => {
    it('blocks issuing and moving an asset in repair unless an override reason is given', async () => {
      const [a] = await receive(1);
      const created = await report(a).then(status(201));
      const issued = await http()
        .post('/api/v1/stock-out')
        .set(await as(ADMIN))
        .set('Idempotency-Key', randomUUID())
        .send({ warehouseId: hq, requesterId: somchai, purpose: 'ใช้งาน', lines: [{ productId: notebook, assetId: a }] });
      expect(issued.status).toBe(409);

      const transfer = (email: string, extra: Body = {}) =>
        as(email).then((h) =>
          http()
            .post('/api/v1/transfers')
            .set(h)
            .set('Idempotency-Key', randomUUID())
            .send({ fromWarehouseId: hq, toWarehouseId: cnx, lines: [{ productId: notebook, assetId: a, toLocationId: cnxSlot }], ...extra }),
        );
      const forIssue = await http().get('/api/v1/inventory/availability').query({ productId: notebook, warehouseId: hq }).set(await as(ADMIN)).then(status(200));
      expect(forIssue.body.assets.map((x: Body) => x.id)).not.toContain(a);
      const forTransfer = await http()
        .get('/api/v1/inventory/availability')
        .query({ productId: notebook, warehouseId: hq, purpose: 'transfer' })
        .set(await as(ADMIN))
        .then(status(200));
      expect(forTransfer.body.assets).toEqual(expect.arrayContaining([expect.objectContaining({ id: a, status: 'REPAIR_REQUESTED' })]));
      const blocked = await transfer(ADMIN).then(status(409));
      expect(blocked.body.code).toBe('ASSET_IN_REPAIR');
      await transfer(STAFF_BKK, { overrideReason: 'ส่งไปศูนย์ซ่อมเหนือ' }).then(status(403)); // no asset.override
      await transfer(ADMIN, { overrideReason: 'ส่งไปศูนย์ซ่อมเหนือ' }).then(status(201));
      expect(await assetRow(a)).toMatchObject({ status: 'REPAIR_REQUESTED', warehouse_id: cnx, location_id: cnxSlot });
      const moved = await detail(created.body.id).then(status(200));
      expect(moved.body.warehouseId).toBe(cnx);
      await act(created.body.id, 'cancel', ADMIN, { reason: 'ทดสอบเสร็จ' }).then(status(200));
      expect(await assetRow(a)).toMatchObject({ status: 'IN_STOCK', warehouse_id: cnx });
    });
  });

  describe('hardening (V3-E)', () => {
    it('lets nobody work on a request outside their warehouses, even the staff member who reported it', async () => {
      // A Chiang Mai staff member holds a Bangkok asset and reports it: they may follow and cancel it,
      // but even with repair.manage they may not work on it, because HQ is outside their warehouses.
      const [a] = await receive(1);
      const cnxStaff = await userId(STAFF_CNX);
      await issue(a, cnxStaff);
      const created = await report(a, STAFF_CNX).then(status(201));
      await detail(created.body.id, STAFF_CNX).then(status(200));
      const extra = ['repair.manage', 'repair.assign'];
      await service.query(
        `INSERT INTO role_permissions(role_id, permission_code) SELECT (SELECT id FROM roles WHERE code = 'WAREHOUSE_STAFF'), unnest($1::text[])`,
        [extra],
      );
      try {
        const view = await detail(created.body.id, STAFF_CNX).then(status(200));
        expect(view.body.actions).toMatchObject({ receive: false, start: false, assign: false, log: false, cancel: true });
        for (const action of ['receive', 'start']) {
          const res = await act(created.body.id, action, STAFF_CNX).then(status(403));
          expect(res.body.code).toBe('WAREHOUSE_ACCESS_DENIED');
        }
        const assign = await act(created.body.id, 'assign', STAFF_CNX, { technicianId: technician }).then(status(403));
        expect(assign.body.code).toBe('WAREHOUSE_ACCESS_DENIED');
        const log = await act(created.body.id, 'logs', STAFF_CNX, { findings: 'ลองดูเอง' }).then(status(403));
        expect(log.body.code).toBe('WAREHOUSE_ACCESS_DENIED');
      } finally {
        await service.query(
          `DELETE FROM role_permissions WHERE role_id = (SELECT id FROM roles WHERE code = 'WAREHOUSE_STAFF') AND permission_code = ANY($1::text[])`,
          [extra],
        );
      }
      const after = await detail(created.body.id).then(status(200));
      expect(after.body.status).toBe('REPAIR_REQUESTED');
      await act(created.body.id, 'cancel', STAFF_CNX, { reason: 'ทดสอบเสร็จ' }).then(status(200));
    });

    it("keeps another employee out of a request's files and notifications", async () => {
      const [a] = await receive(1);
      await issue(a, somchai);
      const created = await report(a, SOMCHAI).then(status(201));
      await http().get(`/api/v1/repairs/${created.body.id}/attachments`).set(await as(SOMCHAI)).then(status(200));
      await http().get(`/api/v1/repairs/${created.body.id}/attachments`).set(await as(SUDA)).then(status(404));
      await http()
        .post(`/api/v1/repairs/${created.body.id}/attachments/upload-url`)
        .set(await as(SUDA))
        .send({ fileName: 'x.jpg', mimeType: 'image/jpeg', sizeBytes: 1000, kind: 'BEFORE' })
        .then((r) => expect([400, 404]).toContain(r.status));
      await act(created.body.id, 'cancel', SUDA, { reason: 'ไม่ใช่ของฉัน' }).then(status(404));
      // Another user's notification can be neither listed nor marked read.
      const managerNotes = await http().get('/api/v1/notifications').set(await as(INV_ADMIN)).then(status(200));
      const note = (managerNotes.body.data as Body[]).find((n) => n.entityId === created.body.id);
      expect(note).toBeDefined();
      const sudaNotes = await http().get('/api/v1/notifications').query({ pageSize: 100 }).set(await as(SUDA)).then(status(200));
      expect((sudaNotes.body.data as Body[]).map((n) => n.id)).not.toContain(note!.id);
      await http().post(`/api/v1/notifications/${note!.id}/read`).set(await as(SUDA)).then(status(404));
      await http().post('/api/v1/notifications/not-a-uuid/read').set(await as(SUDA)).then(status(400));
      await act(created.body.id, 'cancel', SOMCHAI, { reason: 'ทดสอบเสร็จ' }).then(status(200));
    });

    it('numbers concurrent requests uniquely and consecutively within the year', async () => {
      const assets = await receive(12);
      const results = await Promise.all(assets.map((a) => report(a, ADMIN)));
      expect(results.every((r) => r.status === 201)).toBe(true);
      const numbers = results.map((r) => r.body.repairNo as string).sort();
      expect(new Set(numbers).size).toBe(12);
      const seq = numbers.map((n) => Number(n.slice(-6)));
      expect(seq[seq.length - 1] - seq[0]).toBe(11); // no gaps: one sequence row per (prefix, year)
      for (const r of results) await act(r.body.id, 'cancel', ADMIN, { reason: 'ทดสอบเสร็จ' }).then(status(200));
    });
  });

  describe('concurrency', () => {
    it('opens exactly one request when the same asset is reported 10 times at once', async () => {
      const [a] = await receive(1);
      const results = await Promise.all(Array.from({ length: 10 }, () => report(a, ADMIN)));
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      for (const r of results.filter((x) => x.status !== 201)) {
        expect(r.status).toBe(409);
        expect(['REPAIR_ALREADY_OPEN', 'INVALID_ASSET_TRANSITION']).toContain(r.body.code);
      }
      const n = await one<{ n: number }>(`SELECT count(*)::int AS n FROM repair_requests WHERE asset_id = $1`, [a]);
      expect(n.n).toBe(1);
      const winner = results.find((r) => r.status === 201)!;
      await act(winner.body.id, 'cancel', ADMIN, { reason: 'ทดสอบเสร็จ' }).then(status(200));
    });

    it('applies a workflow step once under concurrent requests', async () => {
      const [a] = await receive(1);
      const created = await report(a).then(status(201));
      const results = await Promise.all(Array.from({ length: 8 }, () => act(created.body.id, 'receive')));
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      for (const r of results.filter((x) => x.status !== 200)) {
        expect(r.status).toBe(409);
        expect(r.body.code).toBe('REPAIR_INVALID_STATUS');
      }
      const final = await detail(created.body.id).then(status(200));
      expect(final.body.statusHistory).toHaveLength(2);
      await act(created.body.id, 'cancel', ADMIN, { reason: 'ทดสอบเสร็จ' }).then(status(200));
    });
  });
});
