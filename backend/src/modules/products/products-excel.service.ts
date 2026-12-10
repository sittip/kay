// File: backend/src/modules/products/products-excel.service.ts
// Excel template, import (validate everything, then write everything in ONE transaction) and export.
//
// Import contract:
//   * every row is validated first (field formats, codes, duplicates in the file and in the database,
//     business rules); any error -> nothing is written
//   * the write runs in a single transaction: a failure on any row (e.g. a concurrent insert of the
//     same SKU) rolls back every row
//   * dry runs perform the same validation inside a transaction and write nothing
import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync, ValidationError } from 'class-validator';
import { AuditService } from '../../common/audit/audit.service';
import type { AuthUser } from '../../common/auth/auth-user';
import { RequestContext } from '../../common/context/request-context';
import { applyChanges, collectChanges } from '../../common/crud/changes';
import { AppException } from '../../common/errors/app-exception';
import type { Locale } from '../../common/i18n/locale';
import { CellValue, readXlsx, writeXlsx, XlsxError } from '../../common/xlsx/xlsx';
import { DatabaseService, TxClient } from '../../database/database.service';
import type { ItemType } from '../categories/dto/category.dto';
import { CreateProductDto, ImportErrorDto, ImportResultDto, ListProductsQueryDto, TrackingType } from './dto/product.dto';
import { normalizeDecimal, productRuleViolations } from './product-rules';
import { HAS_MOVEMENTS_SQL, LOCKED_AFTER_MOVEMENT, PRODUCT_COLUMNS, ProductRow, ProductsService } from './products.service';

export const IMPORT_MAX_ROWS = 5000;
export const IMPORT_MAX_FILE_BYTES = 5 * 1024 * 1024;
export const EXPORT_MAX_ROWS = 50_000;
const MAX_REPORTED_ERRORS = 500;
export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

type ColumnKey =
  | 'sku'
  | 'barcode'
  | 'name'
  | 'nameTh'
  | 'categoryCode'
  | 'unitCode'
  | 'trackingType'
  | 'isAsset'
  | 'brand'
  | 'model'
  | 'unitPrice'
  | 'minStock'
  | 'maxStock'
  | 'reorderPoint'
  | 'supplierCode'
  | 'warrantyMonths'
  | 'description';

interface ColumnDef {
  key: ColumnKey;
  required: boolean;
  width: number;
  text?: boolean;
  th: string;
  en: string;
  example: string;
}

/** Import columns, in template order. Header cells must contain these keys (case-insensitive, "*" ignored). */
export const IMPORT_COLUMNS: readonly ColumnDef[] = [
  { key: 'sku', required: true, width: 18, text: true, th: 'รหัสสินค้า (ไม่ซ้ำ) A-Z 0-9 . _ - /', en: 'Unique SKU: A-Z 0-9 . _ - /', example: 'NB-LEN-T14' },
  { key: 'barcode', required: false, width: 16, text: true, th: 'บาร์โค้ด (ไม่ซ้ำ ไม่มีช่องว่าง)', en: 'Unique barcode, no spaces', example: '8850000000123' },
  { key: 'name', required: true, width: 32, th: 'ชื่อสินค้า (อังกฤษ)', en: 'Product name', example: 'Lenovo ThinkPad T14' },
  { key: 'nameTh', required: false, width: 32, th: 'ชื่อสินค้า (ไทย)', en: 'Thai name', example: 'โน้ตบุ๊ก Lenovo ThinkPad T14' },
  { key: 'categoryCode', required: true, width: 14, text: true, th: 'รหัสหมวดหมู่ (ดูชีต Codes)', en: 'Category code (see sheet Codes)', example: 'IT-NB' },
  { key: 'unitCode', required: true, width: 10, text: true, th: 'รหัสหน่วยนับ (ดูชีต Codes)', en: 'Unit code (see sheet Codes)', example: 'UNIT' },
  { key: 'trackingType', required: false, width: 14, th: 'QUANTITY (ค่าเริ่มต้น) หรือ SERIALIZED', en: 'QUANTITY (default) or SERIALIZED', example: 'SERIALIZED' },
  { key: 'isAsset', required: false, width: 9, th: 'Y = เป็นสินทรัพย์ (ต้องเป็น SERIALIZED)', en: 'Y = asset (requires SERIALIZED)', example: 'Y' },
  { key: 'brand', required: false, width: 14, th: 'ยี่ห้อ', en: 'Brand', example: 'Lenovo' },
  { key: 'model', required: false, width: 16, th: 'รุ่น', en: 'Model', example: 'T14 Gen 4' },
  { key: 'unitPrice', required: false, width: 12, th: 'ราคาอ้างอิงต่อหน่วย (ทศนิยมไม่เกิน 4 ตำแหน่ง)', en: 'Reference unit price (max 4 decimals)', example: '35900' },
  { key: 'minStock', required: false, width: 10, th: 'จุดต่ำสุด (แจ้งเตือนเมื่อคงเหลือ ≤ ค่านี้)', en: 'Minimum stock (alert when on hand ≤ this)', example: '2' },
  { key: 'maxStock', required: false, width: 10, th: 'จุดสูงสุด (≥ minStock)', en: 'Maximum stock (≥ minStock)', example: '20' },
  { key: 'reorderPoint', required: false, width: 12, th: 'จุดสั่งซื้อ', en: 'Reorder point', example: '4' },
  { key: 'supplierCode', required: false, width: 12, text: true, th: 'รหัสผู้จำหน่ายหลัก', en: 'Default supplier code', example: 'SUP-ITS' },
  { key: 'warrantyMonths', required: false, width: 10, th: 'ประกัน (เดือน)', en: 'Warranty (months)', example: '36' },
  { key: 'description', required: false, width: 40, th: 'รายละเอียด', en: 'Description', example: '' },
];

/** Extra read-only columns in exports (ignored when the file is imported again). */
const EXPORT_ONLY_COLUMNS = ['itemType', 'isActive', 'totalQuantity', 'stockStatus'] as const;

/** DTO property -> import column, for reporting validation errors against the right cell. */
const FIELD_TO_COLUMN: Record<string, ColumnKey> = {
  sku: 'sku',
  barcode: 'barcode',
  name: 'name',
  nameTh: 'nameTh',
  description: 'description',
  categoryId: 'categoryCode',
  unitId: 'unitCode',
  trackingType: 'trackingType',
  brand: 'brand',
  model: 'model',
  unitPrice: 'unitPrice',
  minStock: 'minStock',
  maxStock: 'maxStock',
  reorderPoint: 'reorderPoint',
  defaultSupplierId: 'supplierCode',
  warrantyMonths: 'warrantyMonths',
  isAsset: 'isAsset',
};

type ImportErrorCode =
  | 'REQUIRED'
  | 'INVALID_VALUE'
  | 'UNKNOWN_CODE'
  | 'INACTIVE_REFERENCE'
  | 'DUPLICATE_IN_FILE'
  | 'DUPLICATE_SKU'
  | 'DUPLICATE_BARCODE'
  | 'PRODUCT_FIELD_LOCKED'
  | 'BUSINESS_RULE';

const ERROR_TEXT: Record<ImportErrorCode, Record<Locale, string>> = {
  REQUIRED: { th: 'ต้องระบุ {column}', en: '{column} is required' },
  INVALID_VALUE: { th: 'ค่า {column} ไม่ถูกต้อง: {detail}', en: 'Invalid {column}: {detail}' },
  UNKNOWN_CODE: { th: 'ไม่พบรหัส "{value}" ใน {column}', en: 'Unknown {column} "{value}"' },
  INACTIVE_REFERENCE: { th: '{column} "{value}" ถูกปิดการใช้งาน', en: '{column} "{value}" is inactive' },
  DUPLICATE_IN_FILE: { th: '{column} "{value}" ซ้ำกับแถว {other}', en: '{column} "{value}" repeats row {other}' },
  DUPLICATE_SKU: { th: 'SKU "{value}" มีอยู่ในระบบแล้ว (ใช้โหมด upsert เพื่อแก้ไข)', en: 'SKU "{value}" already exists (use upsert mode to update)' },
  DUPLICATE_BARCODE: { th: 'บาร์โค้ด "{value}" ถูกใช้กับสินค้า {other} แล้ว', en: 'Barcode "{value}" is used by product {other}' },
  PRODUCT_FIELD_LOCKED: { th: 'สินค้ามีความเคลื่อนไหวแล้ว เปลี่ยน {column} ไม่ได้', en: 'The product has stock movements; {column} cannot change' },
  BUSINESS_RULE: { th: '{detail}', en: '{detail}' },
};

const TEMPLATE_TEXT = {
  th: { column: 'คอลัมน์', required: 'บังคับ', description: 'คำอธิบาย', example: 'ตัวอย่าง', yes: 'ใช่', rules: 'กติกา' },
  en: { column: 'Column', required: 'Required', description: 'Description', example: 'Example', yes: 'Yes', rules: 'Rules' },
};

interface RefRow {
  id: string;
  code: string;
  is_active: boolean;
}

interface ParsedRow {
  rowNumber: number;
  raw: Partial<Record<ColumnKey, string>>;
}

interface PlannedRow {
  rowNumber: number;
  dto: CreateProductDto;
  itemType: ItemType;
  existing?: ProductRow & { has_movements: boolean };
}

function cellText(value: CellValue | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'Y' : 'N';
  if (typeof value === 'number') return Number.isInteger(value) ? BigInt(Math.trunc(value)).toString() : String(value);
  return value.trim();
}

const TRUE_WORDS = new Set(['Y', 'YES', 'TRUE', '1', 'ใช่']);
const FALSE_WORDS = new Set(['N', 'NO', 'FALSE', '0', 'ไม่', 'ไม่ใช่', '']);

/** Decimal cell -> decimal string ("1,234.50" -> "1234.50"); anything else is returned for the validator to reject. */
function decimalText(text: string): string {
  return text.replace(/,/g, '');
}

/** A number cell exactly representable as its decimal text is written as a number, otherwise as text. */
function excelNumber(value: string | null): CellValue {
  if (value === null) return null;
  const n = Number(value);
  return Number.isFinite(n) && String(n) === value ? n : value;
}

@Injectable()
export class ProductsExcelService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly products: ProductsService,
  ) {}

  private locale(): Locale {
    return RequestContext.get()?.locale ?? 'th';
  }

  private error(row: number, column: ColumnKey | null, code: ImportErrorCode, params: Record<string, string | number> = {}): ImportErrorDto {
    const locale = this.locale();
    const all: Record<string, string | number> = { column: column ?? '', ...params };
    const message = ERROR_TEXT[code][locale].replace(/\{(\w+)\}/g, (_, k: string) => String(all[k] ?? ''));
    return { row, column, code, message };
  }

  // --- template ---------------------------------------------------------------------------------

  async template(): Promise<Buffer> {
    const locale = this.locale();
    const t = TEMPLATE_TEXT[locale];
    const [categories, units, suppliers] = await Promise.all([
      this.db.query<{ code: string; name: string; name_th: string | null; item_type: string; parent_code: string | null }>(
        `SELECT c.code::text AS code, c.name, c.name_th, c.item_type, p.code::text AS parent_code
           FROM categories c LEFT JOIN categories p ON p.id = c.parent_id WHERE c.is_active ORDER BY c.code`,
      ),
      this.db.query<{ code: string; name: string; name_th: string | null; allow_decimal: boolean }>(
        `SELECT code::text AS code, name, name_th, allow_decimal FROM units WHERE is_active ORDER BY code`,
      ),
      this.db.query<{ code: string; name: string }>(`SELECT code::text AS code, name FROM suppliers WHERE is_active ORDER BY code`),
    ]);
    const label = (r: { name: string; name_th?: string | null }) => (locale === 'th' && r.name_th ? r.name_th : r.name);
    const codes: CellValue[][] = [['type', 'code', 'name', 'detail']];
    categories.rows.forEach((c) => codes.push(['category', c.code, label(c), `${c.item_type}${c.parent_code ? ` / ${c.parent_code}` : ''}`]));
    units.rows.forEach((u) => codes.push(['unit', u.code, label(u), u.allow_decimal ? 'decimal' : 'integer']));
    suppliers.rows.forEach((s) => codes.push(['supplier', s.code, s.name, '']));

    return writeXlsx([
      {
        name: 'Products',
        rows: [IMPORT_COLUMNS.map((c) => (c.required ? `${c.key}*` : c.key))],
        widths: IMPORT_COLUMNS.map((c) => c.width),
        textColumns: IMPORT_COLUMNS.flatMap((c, i) => (c.text ? [i] : [])),
      },
      {
        name: 'Instructions',
        rows: [
          [t.column, t.required, t.description, t.example],
          ...IMPORT_COLUMNS.map((c) => [c.key, c.required ? t.yes : '', c[locale], c.example]),
          [],
          [t.rules],
          [locale === 'th' ? `นำเข้าได้สูงสุด ${IMPORT_MAX_ROWS} แถวต่อไฟล์ ขนาดไม่เกิน 5 MB` : `Up to ${IMPORT_MAX_ROWS} rows per file, max 5 MB`],
          [locale === 'th' ? 'ถ้ามีแถวใดผิด ระบบจะไม่บันทึกข้อมูลทั้งไฟล์' : 'If any row is invalid, nothing in the file is saved'],
          [locale === 'th' ? 'โหมด upsert: SKU ที่มีอยู่แล้วจะถูกแก้ไขตามไฟล์ (ช่องว่าง = ล้างค่า)' : 'Upsert mode: existing SKUs are updated from the file (empty cell = clear)'],
        ],
        widths: [16, 10, 60, 28],
      },
      { name: 'Codes', rows: codes, widths: [10, 14, 36, 28], textColumns: [1] },
    ]);
  }

  // --- export -----------------------------------------------------------------------------------

  async export(user: AuthUser, query: ListProductsQueryDto): Promise<{ buffer: Buffer; rowCount: number; truncated: boolean }> {
    const rows = await this.products.exportRows(user, query, EXPORT_MAX_ROWS + 1);
    const truncated = rows.length > EXPORT_MAX_ROWS;
    const data = truncated ? rows.slice(0, EXPORT_MAX_ROWS) : rows;
    const header: CellValue[] = [...IMPORT_COLUMNS.map((c) => c.key), ...EXPORT_ONLY_COLUMNS];
    const body: CellValue[][] = data.map((p) => [
      p.sku,
      p.barcode,
      p.name,
      p.name_th,
      p.category_code,
      p.unit_code,
      p.tracking_type,
      p.is_asset ? 'Y' : 'N',
      p.brand,
      p.model,
      excelNumber(p.unit_price),
      excelNumber(p.min_stock),
      excelNumber(p.max_stock),
      excelNumber(p.reorder_point),
      p.supplier_code,
      p.warranty_months,
      p.description,
      p.item_type,
      p.is_active ? 'Y' : 'N',
      excelNumber(p.total_quantity),
      p.stock_status,
    ]);
    const buffer = writeXlsx([
      {
        name: 'Products',
        rows: [header, ...body],
        widths: [...IMPORT_COLUMNS.map((c) => c.width), 16, 9, 12, 14],
        textColumns: IMPORT_COLUMNS.flatMap((c, i) => (c.text ? [i] : [])),
      },
    ]);
    return { buffer, rowCount: data.length, truncated };
  }

  // --- import -----------------------------------------------------------------------------------

  /** Reads the first sheet; maps header keys to columns. Throws INVALID_FILE for unreadable files. */
  parse(file: Buffer): ParsedRow[] {
    let rows;
    try {
      rows = readXlsx(file, { maxRows: IMPORT_MAX_ROWS });
    } catch (err) {
      if (err instanceof XlsxError) {
        throw new AppException('INVALID_FILE', {
          details: { reason: err.reason === 'TOO_MANY_ROWS' ? 'TOO_MANY_ROWS' : err.reason, maxRows: IMPORT_MAX_ROWS },
        });
      }
      throw err;
    }
    const header = rows.shift();
    if (!header) throw new AppException('INVALID_FILE', { details: { reason: 'EMPTY' } });
    const known = new Map(IMPORT_COLUMNS.map((c) => [c.key.toLowerCase(), c.key]));
    const indexOf = new Map<ColumnKey, number>();
    header.cells.forEach((cell, i) => {
      const key = known.get(cellText(cell).replace(/\*/g, '').trim().toLowerCase());
      if (key && !indexOf.has(key)) indexOf.set(key, i);
    });
    const missing = IMPORT_COLUMNS.filter((c) => c.required && !indexOf.has(c.key)).map((c) => c.key);
    if (missing.length) throw new AppException('INVALID_FILE', { details: { reason: 'MISSING_COLUMNS', columns: missing } });
    if (rows.length === 0) throw new AppException('INVALID_FILE', { details: { reason: 'NO_DATA' } });
    if (rows.length > IMPORT_MAX_ROWS) throw new AppException('INVALID_FILE', { details: { reason: 'TOO_MANY_ROWS', maxRows: IMPORT_MAX_ROWS } });

    return rows.map((r) => {
      const raw: Partial<Record<ColumnKey, string>> = {};
      for (const [key, index] of indexOf) raw[key] = cellText(r.cells[index]);
      return { rowNumber: r.rowNumber, raw };
    });
  }

  async import(actor: AuthUser, file: Buffer, options: { dryRun: boolean; mode: 'create' | 'upsert' }): Promise<ImportResultDto> {
    const parsed = this.parse(file);
    const result = await this.db.withTransaction(
      async (client) => {
        const { planned, errors } = await this.validate(client, parsed, options.mode);
        const toUpdate = planned.filter((p) => p.existing);
        const toCreate = planned.filter((p) => !p.existing);
        const outcome: ImportResultDto = {
          dryRun: options.dryRun,
          mode: options.mode,
          totalRows: parsed.length,
          valid: errors.length === 0,
          toCreate: toCreate.length,
          toUpdate: 0,
          unchanged: 0,
          committed: false,
          errors: errors.slice(0, MAX_REPORTED_ERRORS),
          errorCount: errors.length,
        };
        const updates = toUpdate.map((p) => ({ row: p, changes: this.diff(p) }));
        outcome.toUpdate = updates.filter((u) => u.changes.length > 0).length;
        outcome.unchanged = updates.length - outcome.toUpdate;
        if (options.dryRun || errors.length > 0) return outcome;

        await this.insert(client, actor, toCreate);
        for (const { row, changes } of updates) {
          if (changes.length) await applyChanges(client, 'products', row.existing!.id, changes, actor.id);
        }
        await this.audit.record(
          {
            action: 'PRODUCT.IMPORT',
            entityType: 'products',
            newValues: {
              mode: options.mode,
              totalRows: parsed.length,
              created: toCreate.map((p) => p.dto.sku),
              updated: updates.filter((u) => u.changes.length).map((u) => u.row.dto.sku),
            },
            actorId: actor.id,
          },
          client,
        );
        outcome.committed = true;
        return outcome;
      },
      { maxRetries: 0 },
    );
    if (!result.valid && !options.dryRun) {
      throw new AppException('IMPORT_INVALID', {
        params: { count: result.errorCount },
        details: { totalRows: result.totalRows, errorCount: result.errorCount, errors: result.errors },
      });
    }
    return result;
  }

  private diff(p: PlannedRow) {
    const d = p.dto;
    const values = {
      sku: d.sku,
      barcode: d.barcode ?? null,
      name: d.name,
      nameTh: d.nameTh ?? null,
      description: d.description ?? null,
      categoryId: d.categoryId,
      unitId: d.unitId,
      trackingType: d.trackingType ?? 'QUANTITY',
      brand: d.brand ?? null,
      model: d.model ?? null,
      unitPrice: d.unitPrice ?? '0',
      minStock: d.minStock ?? '0',
      maxStock: d.maxStock ?? null,
      reorderPoint: d.reorderPoint ?? null,
      defaultSupplierId: d.defaultSupplierId ?? null,
      warrantyMonths: d.warrantyMonths ?? null,
      isAsset: d.isAsset ?? false,
    };
    return collectChanges(values, p.existing as unknown as Record<string, unknown>, [
      ['sku', 'sku'],
      ['barcode', 'barcode'],
      ['name', 'name'],
      ['nameTh', 'name_th'],
      ['description', 'description'],
      ['categoryId', 'category_id'],
      ['unitId', 'unit_id'],
      ['trackingType', 'tracking_type'],
      ['brand', 'brand'],
      ['model', 'model'],
      ['unitPrice', 'unit_price'],
      ['minStock', 'min_stock'],
      ['maxStock', 'max_stock'],
      ['reorderPoint', 'reorder_point'],
      ['defaultSupplierId', 'default_supplier_id'],
      ['warrantyMonths', 'warranty_months'],
      ['isAsset', 'is_asset'],
    ]);
  }

  private async insert(client: TxClient, actor: AuthUser, rows: PlannedRow[]): Promise<void> {
    if (rows.length === 0) return;
    const col = <T>(fn: (d: CreateProductDto) => T) => rows.map((r) => fn(r.dto));
    await client.query(
      `INSERT INTO products (sku, barcode, name, name_th, description, category_id, item_type, unit_id, tracking_type, brand, model,
                             unit_price, min_stock, max_stock, reorder_point, default_supplier_id, warranty_months, is_asset,
                             created_by, updated_by)
       SELECT t.sku, t.barcode, t.name, t.name_th, t.description, t.category_id, c.item_type, t.unit_id, t.tracking_type, t.brand, t.model,
              t.unit_price, t.min_stock, t.max_stock, t.reorder_point, t.supplier_id, t.warranty, t.is_asset, $18, $18
         FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::uuid[], $7::uuid[], $8::tracking_type[],
                     $9::text[], $10::text[], $11::numeric[], $12::numeric[], $13::numeric[], $14::numeric[], $15::uuid[],
                     $16::int[], $17::boolean[])
              WITH ORDINALITY AS t(sku, barcode, name, name_th, description, category_id, unit_id, tracking_type, brand, model,
                                   unit_price, min_stock, max_stock, reorder_point, supplier_id, warranty, is_asset, ord)
         JOIN categories c ON c.id = t.category_id
        ORDER BY t.ord`,
      [
        col((d) => d.sku),
        col((d) => d.barcode ?? null),
        col((d) => d.name),
        col((d) => d.nameTh ?? null),
        col((d) => d.description ?? null),
        col((d) => d.categoryId),
        col((d) => d.unitId),
        col((d) => d.trackingType ?? 'QUANTITY'),
        col((d) => d.brand ?? null),
        col((d) => d.model ?? null),
        col((d) => d.unitPrice ?? '0'),
        col((d) => d.minStock ?? '0'),
        col((d) => d.maxStock ?? null),
        col((d) => d.reorderPoint ?? null),
        col((d) => d.defaultSupplierId ?? null),
        col((d) => d.warrantyMonths ?? null),
        col((d) => d.isAsset ?? false),
        actor.id,
      ],
    );
  }

  /** Validates every row; returns the rows to write (only meaningful when there are no errors). */
  private async validate(client: TxClient, parsed: ParsedRow[], mode: 'create' | 'upsert'): Promise<{ planned: PlannedRow[]; errors: ImportErrorDto[] }> {
    const errors: ImportErrorDto[] = [];
    const upper = (s: string | undefined) => (s ?? '').trim().toUpperCase();
    const codesOf = (key: ColumnKey) => [...new Set(parsed.map((r) => upper(r.raw[key])).filter(Boolean))];

    // Reference data, locked FOR SHARE so it cannot be deactivated before we commit.
    const [categories, units, suppliers] = await Promise.all([
      client.query<RefRow & { item_type: ItemType }>(
        `SELECT id, code::text AS code, is_active, item_type FROM categories WHERE code = ANY($1::citext[]) FOR SHARE`,
        [codesOf('categoryCode')],
      ),
      client.query<RefRow & { allow_decimal: boolean }>(
        `SELECT id, code::text AS code, is_active, allow_decimal FROM units WHERE code = ANY($1::citext[]) FOR SHARE`,
        [codesOf('unitCode')],
      ),
      client.query<RefRow>(`SELECT id, code::text AS code, is_active FROM suppliers WHERE code = ANY($1::citext[]) FOR SHARE`, [codesOf('supplierCode')]),
    ]);
    const byCode = <T extends RefRow>(rows: T[]) => new Map(rows.map((r) => [r.code.toUpperCase(), r]));
    const categoryMap = byCode(categories.rows);
    const unitMap = byCode(units.rows);
    const supplierMap = byCode(suppliers.rows);

    const skus = [...new Set(parsed.map((r) => (r.raw.sku ?? '').trim()).filter(Boolean))];
    const barcodes = [...new Set(parsed.map((r) => (r.raw.barcode ?? '').trim()).filter(Boolean))];
    const [existingBySku, barcodeOwners] = await Promise.all([
      // PRODUCT_COLUMNS reads stock from the "st" CTE; the import does not need stock, so it is empty here.
      client.query<ProductRow & { has_movements: boolean }>(
        `WITH st AS (SELECT NULL::uuid AS product_id, 0::numeric AS qty WHERE false)
         SELECT ${PRODUCT_COLUMNS}, ${HAS_MOVEMENTS_SQL('p')} AS has_movements
           FROM products p
           JOIN categories c ON c.id = p.category_id
           JOIN units u ON u.id = p.unit_id
           LEFT JOIN suppliers s ON s.id = p.default_supplier_id
           LEFT JOIN st ON st.product_id = p.id
          WHERE p.sku = ANY($1::citext[])
          FOR UPDATE OF p`,
        [skus],
      ),
      client.query<{ sku: string; barcode: string }>(`SELECT sku::text AS sku, barcode::text AS barcode FROM products WHERE barcode = ANY($1::citext[])`, [barcodes]),
    ]);
    const existingMap = new Map(existingBySku.rows.map((p) => [p.sku.toLowerCase(), p]));
    const barcodeMap = new Map(barcodeOwners.rows.map((p) => [p.barcode.toLowerCase(), p.sku]));

    const seenSku = new Map<string, number>();
    const seenBarcode = new Map<string, number>();
    const planned: PlannedRow[] = [];

    for (const { rowNumber, raw } of parsed) {
      const rowErrors: ImportErrorDto[] = [];
      const push = (column: ColumnKey | null, code: ImportErrorCode, params: Record<string, string | number> = {}) =>
        rowErrors.push(this.error(rowNumber, column, code, params));

      for (const c of IMPORT_COLUMNS) if (c.required && !(raw[c.key] ?? '').trim()) push(c.key, 'REQUIRED');

      const ref = <T extends RefRow>(key: ColumnKey, map: Map<string, T>): T | undefined => {
        const code = upper(raw[key]);
        if (!code) return undefined;
        const found = map.get(code);
        if (!found) push(key, 'UNKNOWN_CODE', { value: code });
        else if (!found.is_active) push(key, 'INACTIVE_REFERENCE', { value: code });
        return found;
      };
      const category = ref('categoryCode', categoryMap);
      const unit = ref('unitCode', unitMap);
      const supplier = ref('supplierCode', supplierMap);

      const trackingText = upper(raw.trackingType) || 'QUANTITY';
      const assetText = upper(raw.isAsset);
      let isAsset: boolean | string = assetText;
      if (TRUE_WORDS.has(assetText)) isAsset = true;
      else if (FALSE_WORDS.has(assetText)) isAsset = false;
      else push('isAsset', 'INVALID_VALUE', { detail: 'Y / N' });

      const warrantyText = (raw.warrantyMonths ?? '').trim();
      const plain = {
        sku: raw.sku ?? '',
        barcode: raw.barcode ?? '',
        name: raw.name ?? '',
        nameTh: raw.nameTh ?? '',
        description: raw.description ?? '',
        categoryId: category?.id ?? randomUUID(),
        unitId: unit?.id ?? randomUUID(),
        trackingType: trackingText,
        brand: raw.brand ?? '',
        model: raw.model ?? '',
        unitPrice: decimalText(raw.unitPrice ?? '') || '0',
        minStock: decimalText(raw.minStock ?? '') || '0',
        maxStock: decimalText(raw.maxStock ?? ''),
        reorderPoint: decimalText(raw.reorderPoint ?? ''),
        defaultSupplierId: supplier?.id ?? null,
        warrantyMonths: warrantyText === '' ? null : /^\d+$/.test(warrantyText) ? Number(warrantyText) : warrantyText,
        isAsset: typeof isAsset === 'boolean' ? isAsset : false,
      };
      const dto = plainToInstance(CreateProductDto, plain);
      const reportedRequired = new Set(rowErrors.filter((e) => e.code === 'REQUIRED').map((e) => e.column));
      for (const v of validateSync(dto, { whitelist: true, forbidUnknownValues: true }) as ValidationError[]) {
        const column = FIELD_TO_COLUMN[v.property];
        if (!column || reportedRequired.has(column)) continue;
        if ((column === 'categoryCode' || column === 'unitCode' || column === 'supplierCode') && v.property.endsWith('Id')) continue;
        push(column, 'INVALID_VALUE', { detail: Object.values(v.constraints ?? {}).join('; ') });
      }

      // Duplicates inside the file.
      const skuKey = dto.sku?.toLowerCase();
      if (skuKey) {
        const other = seenSku.get(skuKey);
        if (other !== undefined) push('sku', 'DUPLICATE_IN_FILE', { value: dto.sku, other });
        else seenSku.set(skuKey, rowNumber);
      }
      const barcodeKey = dto.barcode?.toLowerCase();
      if (barcodeKey) {
        const other = seenBarcode.get(barcodeKey);
        if (other !== undefined) push('barcode', 'DUPLICATE_IN_FILE', { value: dto.barcode!, other });
        else seenBarcode.set(barcodeKey, rowNumber);
      }

      // Against the database.
      const existing = skuKey ? existingMap.get(skuKey) : undefined;
      if (existing && mode === 'create') push('sku', 'DUPLICATE_SKU', { value: dto.sku });
      if (barcodeKey) {
        const owner = barcodeMap.get(barcodeKey);
        if (owner && owner.toLowerCase() !== skuKey) push('barcode', 'DUPLICATE_BARCODE', { value: dto.barcode!, other: owner });
      }

      if (rowErrors.length === 0 && unit) {
        dto.unitPrice = normalizeDecimal(dto.unitPrice ?? '0');
        dto.minStock = normalizeDecimal(dto.minStock ?? '0');
        dto.maxStock = dto.maxStock ? normalizeDecimal(dto.maxStock) : null;
        dto.reorderPoint = dto.reorderPoint ? normalizeDecimal(dto.reorderPoint) : null;
        dto.barcode = dto.barcode || null;
        for (const v of productRuleViolations({
          trackingType: (dto.trackingType ?? 'QUANTITY') as TrackingType,
          isAsset: dto.isAsset ?? false,
          unitAllowDecimal: unit.allow_decimal,
          minStock: dto.minStock,
          maxStock: dto.maxStock,
          reorderPoint: dto.reorderPoint,
          specifications: {},
        })) {
          push(FIELD_TO_COLUMN[v.field] ?? null, 'BUSINESS_RULE', { detail: v.message });
        }
        if (existing?.has_movements) {
          const locked = this.diff({ rowNumber, dto, itemType: category!.item_type, existing }).find((c) =>
            (LOCKED_AFTER_MOVEMENT as readonly string[]).includes(c.field),
          );
          if (locked) push(FIELD_TO_COLUMN[locked.field], 'PRODUCT_FIELD_LOCKED');
        }
      }

      if (rowErrors.length) errors.push(...rowErrors);
      else planned.push({ rowNumber, dto, itemType: category!.item_type, existing: mode === 'upsert' ? existing : undefined });
    }
    return { planned, errors };
  }
}
