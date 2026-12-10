// File: backend/src/database/seeds/data/seed-data.spec.ts
// Static consistency of seed data: catches broken references before touching a database.
import Decimal from 'decimal.js';
import { buildLocationTree } from '../locations';
import { CATEGORIES, DEPARTMENTS, SUPPLIERS, UNITS } from './master-data';
import { PRODUCTS } from './products';
import { STOCK_IN_DOCUMENTS, STOCK_OUT_DOCUMENTS } from './stock-documents';
import { USERS } from './users';
import { WAREHOUSES } from './warehouses';

const codes = <T>(items: readonly T[], key: (t: T) => string) => items.map(key);
const unique = (values: string[]) => new Set(values.map((v) => v.toLowerCase())).size === values.length;

describe('seed data consistency', () => {
  const categoryCodes = new Set(codes(CATEGORIES, (c) => c.code));
  const unitByCode = new Map(UNITS.map((u) => [u.code, u]));
  const supplierCodes = new Set(codes(SUPPLIERS, (s) => s.code));
  const productBySku = new Map(PRODUCTS.map((p) => [p.sku, p]));
  const userEmails = new Set(codes(USERS, (u) => u.email));
  const slotsByWarehouse = new Map(
    WAREHOUSES.map((w) => [w.code, new Map(buildLocationTree(w.code, w.zones).filter((n) => n.level === 'SLOT').map((n) => [n.fullCode, n]))]),
  );

  it('has unique natural keys (case-insensitive, like citext)', () => {
    expect(unique(codes(DEPARTMENTS, (d) => d.code))).toBe(true);
    expect(unique(codes(UNITS, (u) => u.code))).toBe(true);
    expect(unique(codes(CATEGORIES, (c) => c.code))).toBe(true);
    expect(unique(codes(SUPPLIERS, (s) => s.code))).toBe(true);
    expect(unique(codes(PRODUCTS, (p) => p.sku))).toBe(true);
    expect(unique(PRODUCTS.filter((p) => p.barcode).map((p) => p.barcode as string))).toBe(true);
    expect(unique(codes(USERS, (u) => u.email))).toBe(true);
    expect(unique(codes(USERS, (u) => u.employeeCode))).toBe(true);
    expect(unique(codes(WAREHOUSES, (w) => w.code))).toBe(true);
  });

  it('covers all 5 product groups with root categories', () => {
    const roots = CATEGORIES.filter((c) => !c.parentCode).map((c) => c.itemType).sort();
    expect(roots).toEqual(['CONSUMABLE', 'IT_EQUIPMENT', 'OFFICE_SUPPLY', 'SPARE_PART', 'TOOL_EQUIPMENT']);
  });

  it('defines child categories after their parent with the same item type', () => {
    const seen = new Map<string, string>();
    for (const c of CATEGORIES) {
      if (c.parentCode) {
        expect(seen.get(c.parentCode)).toBe(c.itemType);
      }
      seen.set(c.code, c.itemType);
    }
  });

  it('references existing categories, units and suppliers from products', () => {
    for (const p of PRODUCTS) {
      expect(categoryCodes.has(p.categoryCode)).toBe(true);
      expect(unitByCode.has(p.unitCode)).toBe(true);
      if (p.defaultSupplierCode) expect(supplierCodes.has(p.defaultSupplierCode)).toBe(true);
      expect(CATEGORIES.find((c) => c.code === p.categoryCode)?.itemType).toBe(p.itemType);
      if (p.isAsset) expect(p.trackingType).toBe('SERIALIZED');
    }
  });

  it('includes both tracking types in every product group', () => {
    const groups = new Set(PRODUCTS.map((p) => p.itemType));
    expect(groups.size).toBe(5);
    expect(PRODUCTS.some((p) => p.trackingType === 'SERIALIZED')).toBe(true);
    expect(PRODUCTS.some((p) => p.trackingType === 'QUANTITY')).toBe(true);
  });

  it('references existing users, departments and warehouses', () => {
    const departmentCodes = new Set(codes(DEPARTMENTS, (d) => d.code));
    for (const u of USERS) {
      expect(departmentCodes.has(u.departmentCode)).toBe(true);
      for (const a of u.warehouseAccess) expect(slotsByWarehouse.has(a.warehouseCode)).toBe(true);
    }
    for (const w of WAREHOUSES) expect(userEmails.has(w.managerEmail)).toBe(true);
  });

  it('receives stock only into existing slots, with valid quantities, serials and capacity', () => {
    const allSerials: string[] = [];
    const slotQty = new Map<string, Decimal>();
    for (const doc of STOCK_IN_DOCUMENTS) {
      expect(supplierCodes.has(doc.supplierCode)).toBe(true);
      const slots = slotsByWarehouse.get(doc.warehouseCode);
      expect(slots).toBeDefined();
      for (const line of doc.lines) {
        const product = productBySku.get(line.sku);
        expect(product).toBeDefined();
        const slot = slots!.get(line.slot);
        expect(slot).toBeDefined();
        const qty = new Decimal(line.quantity);
        expect(qty.gt(0)).toBe(true);
        if (!unitByCode.get(product!.unitCode)!.allowDecimal) expect(qty.isInteger()).toBe(true);
        if (product!.trackingType === 'SERIALIZED') {
          expect(line.serials?.length).toBe(qty.toNumber());
          allSerials.push(...line.serials!.map((s) => `${line.sku}|${s}`));
        } else {
          expect(line.serials).toBeUndefined();
        }
        const key = `${doc.warehouseCode}|${line.slot}`;
        slotQty.set(key, (slotQty.get(key) ?? new Decimal(0)).plus(qty));
        if (slot!.capacity) expect(slotQty.get(key)!.lte(slot!.capacity)).toBe(true);
      }
    }
    expect(unique(allSerials)).toBe(true);
  });

  it('issues only items that were received into the same warehouse', () => {
    const received = new Set(
      STOCK_IN_DOCUMENTS.flatMap((d) => d.lines.flatMap((l) => (l.serials ?? []).map((s) => `${d.warehouseCode}|${l.sku}|${s}`))),
    );
    for (const doc of STOCK_OUT_DOCUMENTS) {
      expect(userEmails.has(doc.requesterEmail)).toBe(true);
      expect(userEmails.has(doc.issuedByEmail)).toBe(true);
      expect(doc.purpose.trim().length).toBeGreaterThan(0);
      for (const line of doc.lines) {
        const product = productBySku.get(line.sku)!;
        if (product.trackingType === 'SERIALIZED') {
          expect(received.has(`${doc.warehouseCode}|${line.sku}|${line.serial}`)).toBe(true);
        } else {
          expect(slotsByWarehouse.get(doc.warehouseCode)!.has(line.slot!)).toBe(true);
        }
      }
    }
  });
});
