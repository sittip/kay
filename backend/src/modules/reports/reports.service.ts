// File: backend/src/modules/reports/reports.service.ts
// Runs report definitions: paged preview (JSON) and file export (xlsx / csv / pdf). Counting, totals and rows
// are read in one REPEATABLE READ snapshot so the three always agree.
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { hasPermission, type AuthUser } from '../../common/auth/auth-user';
import { toPage } from '../../common/dto/pagination.dto';
import { AppException } from '../../common/errors/app-exception';
import type { Locale } from '../../common/i18n/locale';
import type { EnvironmentVariables } from '../../config/env.validation';
import { DatabaseService, type TxClient } from '../../database/database.service';
import { loadWarrantyAlertDays } from '../assets/asset-rules';
import type { ExportFormat, ReportCatalogueDto, ReportColumnDto, ReportEmployeeDto, ReportEmployeeQueryDto, ReportQueryDto, ReportResultDto } from './dto/report.dto';
import { likePattern } from '../../common/pagination/sort';
import { FILTER_KEYS, isReportKey, REPORTS, REPORT_KEYS, type ReportColumn, type ReportDefinition, type ReportFilters, type ReportKey } from './report-definitions';
import { renderCsv, renderPdf, renderXlsx, type ReportRow } from './report-render';
import { resolveScope, type ReportScope } from './report-scope';

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const PDF_MIME = 'application/pdf';
export const CSV_MIME = 'text/csv; charset=utf-8';

export interface ReportLimits {
  syncRows: number;
  pdfRows: number;
  xlsxRows: number;
}

export interface ReportFile {
  buffer: Buffer;
  fileName: string;
  mimeType: string;
  rowCount: number;
}

const FILTER_LABELS: Record<string, { th: string; en: string }> = {
  warehouseId: { th: 'คลัง', en: 'Warehouse' },
  productId: { th: 'สินค้า', en: 'Product' },
  lotId: { th: 'Lot', en: 'Lot' },
  categoryId: { th: 'หมวดหมู่', en: 'Category' },
  itemType: { th: 'ประเภทสินค้า', en: 'Item type' },
  supplierId: { th: 'ผู้จำหน่าย', en: 'Supplier' },
  employeeId: { th: 'พนักงาน', en: 'Employee' },
  departmentId: { th: 'แผนก', en: 'Department' },
  transactionType: { th: 'ประเภทรายการ', en: 'Movement type' },
  assetStatus: { th: 'สถานะทรัพย์สิน', en: 'Asset status' },
  warrantyState: { th: 'สถานะประกัน', en: 'Warranty' },
  stockStatus: { th: 'สถานะสต็อก', en: 'Stock status' },
  slotState: { th: 'สถานะช่อง', en: 'Slot state' },
  groupBy: { th: 'จัดกลุ่มตาม', en: 'Group by' },
  dateFrom: { th: 'ตั้งแต่วันที่', en: 'From' },
  dateTo: { th: 'ถึงวันที่', en: 'To' },
  asOfDate: { th: 'ณ วันที่', en: 'As of' },
  search: { th: 'ค้นหา', en: 'Search' },
  outstandingOnly: { th: 'เฉพาะที่ยังค้างคืน', en: 'Outstanding only' },
  countStatus: { th: 'สถานะใบนับ', en: 'Count status' },
  repairStatus: { th: 'สถานะงานซ่อม', en: 'Repair status' },
  priority: { th: 'ความเร่งด่วน', en: 'Priority' },
  problemType: { th: 'ประเภทปัญหา', en: 'Problem type' },
  technicianId: { th: 'ช่าง', en: 'Technician' },
  activeOnly: { th: 'เฉพาะงานที่ยังไม่ปิด', en: 'Active only' },
};

/** Lookup of the display text of id filters. */
const ID_LOOKUPS: Record<string, { table: string; code: string; name: (locale: Locale) => string }> = {
  warehouseId: { table: 'warehouses', code: 'code::text', name: (l) => (l === 'th' ? 'COALESCE(name_th, name)' : 'name') },
  productId: { table: 'products', code: 'sku::text', name: (l) => (l === 'th' ? 'COALESCE(name_th, name)' : 'name') },
  lotId: { table: 'lots', code: 'lot_no::text', name: () => `''` },
  categoryId: { table: 'categories', code: 'code::text', name: (l) => (l === 'th' ? 'COALESCE(name_th, name)' : 'name') },
  supplierId: { table: 'suppliers', code: 'code::text', name: () => 'name' },
  technicianId: { table: 'users', code: `COALESCE(employee_code::text, '')`, name: (l) => (l === 'th' ? 'COALESCE(full_name_th, full_name)' : 'full_name') },
  employeeId: { table: 'users', code: `COALESCE(employee_code::text, '')`, name: (l) => (l === 'th' ? 'COALESCE(full_name_th, full_name)' : 'full_name') },
  departmentId: { table: 'departments', code: 'code::text', name: (l) => (l === 'th' ? 'COALESCE(name_th, name)' : 'name') },
};

const BANGKOK_DAY = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit' });

export function bangkokToday(now = new Date()): string {
  return BANGKOK_DAY.format(now);
}

/**
 * Keeps only the filters the report declares, without empty values, and the sort when it names one of the
 * report's columns ("key" ascending, "-key" descending).
 */
export function pickFilters(definition: ReportDefinition, source: ReportFilters): ReportFilters {
  const out: Record<string, unknown> = {};
  const sort = typeof source.sort === 'string' ? source.sort.trim() : '';
  if (sort && definition.columns(source).some((c) => c.key === sort.replace(/^-/, ''))) out.sort = sort;
  for (const key of definition.filters) {
    const value = (source as Record<string, unknown>)[key];
    if (value === undefined || value === null || value === '' || value === false) continue;
    out[key] = typeof value === 'string' ? value.trim() : value;
  }
  if (out.search === '') delete out.search;
  return out as ReportFilters;
}

/** The requested column sort first (validated by pickFilters), then the report's deterministic order. */
export function orderBy(defaultOrder: string, filters: ReportFilters): string {
  if (!filters.sort || !/^-?[a-z][a-z0-9_]*$/.test(filters.sort)) return defaultOrder;
  const desc = filters.sort.startsWith('-');
  return `r.${filters.sort.replace(/^-/, '')} ${desc ? 'DESC NULLS LAST' : 'ASC NULLS FIRST'}, ${defaultOrder}`;
}

@Injectable()
export class ReportsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  get limits(): ReportLimits {
    return {
      syncRows: this.config.get('REPORT_SYNC_MAX_ROWS', { infer: true }),
      pdfRows: this.config.get('REPORT_PDF_MAX_ROWS', { infer: true }),
      xlsxRows: this.config.get('REPORT_XLSX_MAX_ROWS', { infer: true }),
    };
  }

  /** Employee filter options: active first, then former employees; at most 20. */
  async employees(query: ReportEmployeeQueryDto): Promise<ReportEmployeeDto[]> {
    const pattern = query.search?.trim() ? likePattern(query.search) : null;
    const { rows } = await this.db.query<{
      id: string;
      full_name: string;
      full_name_th: string | null;
      employee_code: string | null;
      department_name: string | null;
      department_name_th: string | null;
      is_active: boolean;
    }>(
      `SELECT u.id, u.full_name, u.full_name_th, u.employee_code::text AS employee_code,
              d.name AS department_name, d.name_th AS department_name_th, u.is_active
         FROM users u LEFT JOIN departments d ON d.id = u.department_id
        WHERE ($1::uuid IS NULL OR u.id = $1)
          AND ($2::text IS NULL OR u.full_name ILIKE $2 OR u.full_name_th ILIKE $2 OR u.employee_code ILIKE $2 OR u.email ILIKE $2)
        ORDER BY u.is_active DESC, u.full_name, u.id
        LIMIT 20`,
      [query.id ?? null, pattern],
    );
    return rows.map((r) => ({
      id: r.id,
      fullName: r.full_name,
      fullNameTh: r.full_name_th,
      employeeCode: r.employee_code,
      departmentName: r.department_name,
      departmentNameTh: r.department_name_th,
      isActive: r.is_active,
    }));
  }

  catalogue(user: AuthUser, locale: Locale): ReportCatalogueDto {
    const keys = hasPermission(user, 'report.read')
      ? REPORT_KEYS.filter((key) => !REPORTS[key].requires || hasPermission(user, REPORTS[key].requires!))
      : hasPermission(user, 'stock.out.self')
        ? (['employee-issues'] as const)
        : [];
    return {
      reports: keys.map((key) => {
        const def = REPORTS[key];
        return {
          key,
          group: def.group,
          title: locale === 'th' ? def.th : def.en,
          description: locale === 'th' ? def.descriptionTh : def.descriptionEn,
          filters: [...def.filters],
          columns: this.columnsOf(def, {}, locale),
          canExport: hasPermission(user, 'report.export'),
        };
      }),
      limits: this.limits,
    };
  }

  /** Definition + scope of a request; employees without report.read may only see their own issues. */
  access(user: AuthUser, key: string, warehouseId?: string): { def: ReportDefinition; scope: ReportScope } {
    if (!isReportKey(key)) throw new AppException('NOT_FOUND', { details: { report: key } });
    if (hasPermission(user, 'report.read')) {
      const def = REPORTS[key];
      if (def.requires && !hasPermission(user, def.requires)) throw new AppException('FORBIDDEN', { details: { required: def.requires } });
      return { def, scope: resolveScope(user, warehouseId) };
    }
    if (key === 'employee-issues' && hasPermission(user, 'stock.out.self')) {
      return { def: REPORTS[key], scope: resolveScope(user, warehouseId, true) };
    }
    throw new AppException('FORBIDDEN');
  }

  validateFilters(filters: ReportFilters): void {
    if (filters.dateFrom && filters.dateTo && filters.dateFrom > filters.dateTo) {
      throw new AppException('VALIDATION_ERROR', { details: [{ field: 'dateTo', messages: ['dateTo must not be before dateFrom'] }] });
    }
  }

  async preview(user: AuthUser, key: string, query: ReportQueryDto, locale: Locale): Promise<ReportResultDto> {
    const { def, scope } = this.access(user, key, query.warehouseId);
    const filters = pickFilters(def, query);
    this.validateFilters(filters);
    return this.db.withTransaction(
      async (client) => {
        const sql = await this.build(client, def, scope, filters, locale);
        const columns = def.columns(filters);
        const { total, totals } = await this.countAndTotals(client, sql, columns);
        const params = [...sql.params, query.pageSize, (query.page - 1) * query.pageSize];
        const { rows } = await client.query<ReportRow>(
          `SELECT * FROM (${sql.sql}) r ORDER BY ${orderBy(sql.orderBy, filters)} LIMIT $${params.length - 1} OFFSET $${params.length}`,
          params,
        );
        const page = toPage(rows.map((r) => this.project(r, columns)), total, query);
        return {
          key: def.key,
          title: locale === 'th' ? def.th : def.en,
          columns: this.columnsOf(def, filters, locale),
          data: page.data,
          meta: page.meta,
          totals,
          filterLines: await this.describeFilters(client, filters, locale),
        };
      },
      { isolationLevel: 'REPEATABLE READ', maxRetries: 1 },
    );
  }

  /** Number of rows an export would contain (used to choose between direct download and a job). */
  async count(scope: ReportScope, def: ReportDefinition, filters: ReportFilters, locale: Locale): Promise<number> {
    return this.db.withTransaction(async (client) => {
      const sql = await this.build(client, def, scope, filters, locale);
      const { rows } = await client.query<{ total: number }>(`SELECT count(*)::int AS total FROM (${sql.sql}) r`, sql.params);
      return rows[0].total;
    });
  }

  /** Format cap of an export (CSV shares the spreadsheet cap). */
  maxRows(format: ExportFormat): number {
    return format === 'pdf' ? this.limits.pdfRows : this.limits.xlsxRows;
  }

  /**
   * Renders the whole report to a file. Fails with REPORT_TOO_LARGE when more than `maxRows` rows
   * match (the rows are read with LIMIT maxRows + 1, never more).
   */
  async generate(
    scope: ReportScope,
    def: ReportDefinition,
    filters: ReportFilters,
    format: ExportFormat,
    locale: Locale,
    generatedBy: string,
    maxRows: number,
  ): Promise<ReportFile> {
    const data = await this.db.withTransaction(
      async (client) => {
        const sql = await this.build(client, def, scope, filters, locale);
        const columns = def.columns(filters);
        const params = [...sql.params, maxRows + 1];
        const { rows } = await client.query<ReportRow>(`SELECT * FROM (${sql.sql}) r ORDER BY ${orderBy(sql.orderBy, filters)} LIMIT $${params.length}`, params);
        if (rows.length > maxRows) {
          const { total } = await this.countAndTotals(client, sql, []);
          throw new AppException('REPORT_TOO_LARGE', { params: { count: total, limit: maxRows }, details: { count: total, limit: maxRows, format } });
        }
        const { totals } = await this.countAndTotals(client, sql, columns);
        const company = await this.companyName(client, locale);
        const filterLines = await this.describeFilters(client, filters, locale);
        return { rows, columns, totals, company, filterLines };
      },
      { isolationLevel: 'REPEATABLE READ', maxRetries: 1 },
    );
    const input = {
      title: locale === 'th' ? def.th : def.en,
      company: data.company,
      filterLines: data.filterLines,
      generatedAt: new Date(),
      generatedBy,
      locale,
      landscape: def.landscape,
      columns: data.columns,
      rows: data.rows,
      totals: data.totals,
    };
    const buffer = format === 'pdf' ? await renderPdf(input) : format === 'csv' ? renderCsv(input) : renderXlsx(input);
    return {
      buffer,
      fileName: `${def.key}-${bangkokToday()}.${format}`,
      mimeType: format === 'pdf' ? PDF_MIME : format === 'csv' ? CSV_MIME : XLSX_MIME,
      rowCount: data.rows.length,
    };
  }

  // ------------------------------------------------------------------------------------- internals

  private async build(client: TxClient, def: ReportDefinition, scope: ReportScope, filters: ReportFilters, locale: Locale) {
    const alertDays = def.key === 'assets' || def.key === 'warranty-expiring' ? await loadWarrantyAlertDays(client) : 0;
    return def.build({ scope, filters, locale, alertDays });
  }

  private columnsOf(def: ReportDefinition, filters: ReportFilters, locale: Locale): ReportColumnDto[] {
    return def.columns(filters).map((c) => ({ key: c.key, label: locale === 'th' ? c.th : c.en, type: c.type, width: c.width, total: !!c.total }));
  }

  private project(row: ReportRow, columns: ReportColumn[]): ReportRow {
    const out: ReportRow = {};
    for (const c of columns) {
      const value = row[c.key];
      out[c.key] = value instanceof Date ? value.toISOString() : (value ?? null);
    }
    return out;
  }

  private async countAndTotals(client: TxClient, sql: { sql: string; params: unknown[] }, columns: ReportColumn[]) {
    const sums = columns.filter((c) => c.total);
    const select = [
      'count(*)::int AS __total',
      ...sums.map((c, i) => `trim_scale(COALESCE(sum((r.${c.key})::numeric), 0))::text AS s${i}`),
    ].join(', ');
    const { rows } = await client.query<Record<string, unknown>>(`SELECT ${select} FROM (${sql.sql}) r`, sql.params);
    const total = rows[0].__total as number;
    if (!sums.length) return { total, totals: null };
    const totals: ReportRow = {};
    sums.forEach((c, i) => {
      totals[c.key] = rows[0][`s${i}`] as string;
    });
    return { total, totals };
  }

  private async companyName(client: TxClient, locale: Locale): Promise<string> {
    const { rows } = await client.query<{ key: string; value: unknown }>(
      `SELECT key::text AS key, value FROM system_settings WHERE key IN ('company.name', 'company.name_th')`,
    );
    const get = (k: string) => {
      const v = rows.find((r) => r.key === k)?.value;
      return typeof v === 'string' && v.trim() ? v.trim() : null;
    };
    return (locale === 'th' ? (get('company.name_th') ?? get('company.name')) : (get('company.name') ?? get('company.name_th'))) ?? 'ASSET HUB';
  }

  /** "label: value" for every filter in effect; ids are shown as "CODE name". */
  async describeFilters(client: TxClient, filters: ReportFilters, locale: Locale): Promise<string[]> {
    const lines: string[] = [];
    for (const key of FILTER_KEYS) {
      const value = (filters as Record<string, unknown>)[key];
      if (value === undefined || value === null || value === '' || value === false) continue;
      const label = FILTER_LABELS[key][locale];
      const lookup = ID_LOOKUPS[key];
      let text: string;
      if (lookup) {
        const { rows } = await client.query<{ code: string; name: string }>(
          `SELECT ${lookup.code} AS code, ${lookup.name(locale)} AS name FROM ${lookup.table} WHERE id = $1`,
          [value],
        );
        text = rows[0] ? `${rows[0].code} ${rows[0].name}`.trim() : String(value);
      } else if (value === true) {
        text = locale === 'th' ? 'ใช่' : 'Yes';
      } else {
        text = String(value);
      }
      lines.push(`${label}: ${text}`);
    }
    return lines;
  }
}

export type { ReportKey };
