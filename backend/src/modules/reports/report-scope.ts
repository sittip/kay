// File: backend/src/modules/reports/report-scope.ts
// What a dashboard / report request may see, resolved once from the user and frozen into background
// jobs, plus small SQL helpers shared by the dashboard and the report definitions.
import { accessibleWarehouseIds, canAccessWarehouse, hasPermission, type AuthUser } from '../../common/auth/auth-user';
import { AppException } from '../../common/errors/app-exception';
import type { Locale } from '../../common/i18n/locale';

export interface ReportScope {
  userId: string;
  /** Warehouses whose data is visible: 'ALL' or an explicit list (possibly empty). */
  warehouses: 'ALL' | string[];
  /** Employee self-service: only the user's own issues (employee-issues report). */
  selfOnly: boolean;
}

/**
 * Warehouse scope of a read: every warehouse the user can view, narrowed to `warehouseId` when given.
 * Throws WAREHOUSE_ACCESS_DENIED when the requested warehouse is outside the user's scope.
 */
export function resolveScope(user: AuthUser, warehouseId?: string | null, selfOnly = false): ReportScope {
  if (warehouseId) {
    if (!selfOnly && !canAccessWarehouse(user, warehouseId.toLowerCase(), 'view')) {
      throw new AppException('WAREHOUSE_ACCESS_DENIED', { details: { warehouseId, level: 'view' } });
    }
    return { userId: user.id, warehouses: [warehouseId.toLowerCase()], selfOnly };
  }
  return { userId: user.id, warehouses: selfOnly ? 'ALL' : accessibleWarehouseIds(user, 'view'), selfOnly };
}

/** Users with report.read see reports by warehouse; employees (stock.out.self only) see their own issues. */
export function canReadReports(user: AuthUser): boolean {
  return hasPermission(user, 'report.read');
}

/** Positional parameter collector: `p.add(value)` returns the `$n` placeholder. */
export class SqlParams {
  readonly values: unknown[] = [];
  add(value: unknown): string {
    this.values.push(value);
    return `$${this.values.length}`;
  }
}

/** `column = ANY($n::uuid[])`, or no condition when the scope is every warehouse. */
export function warehouseCondition(scope: ReportScope, column: string, params: SqlParams): string | null {
  if (scope.warehouses === 'ALL') return null;
  return `${column} = ANY(${params.add(scope.warehouses)}::uuid[])`;
}

export const BKK = `'Asia/Bangkok'`;
export const TODAY_BKK_SQL = `(now() AT TIME ZONE ${BKK})::date`;
/** Start of the current month in Bangkok, as timestamptz. */
export const MONTH_START_SQL = `(date_trunc('month', now() AT TIME ZONE ${BKK}) AT TIME ZONE ${BKK})`;

/** timestamptz of 00:00 Bangkok time on the given date parameter. */
export const dayStart = (param: string): string => `((${param})::date::timestamp AT TIME ZONE ${BKK})`;
/** timestamptz of 00:00 Bangkok time on the day after the given date parameter (exclusive upper bound). */
export const dayEnd = (param: string): string => `(((${param})::date + 1)::timestamp AT TIME ZONE ${BKK})`;

/** Localised name expression: Thai falls back to the English name. */
export const localName = (alias: string, locale: Locale, th = 'name_th', en = 'name'): string =>
  locale === 'th' ? `COALESCE(${alias}.${th}, ${alias}.${en})` : `${alias}.${en}`;

/** Category and every descendant (categories form a tree). */
export const categorySubtree = (param: string): string =>
  `(WITH RECURSIVE ct AS (SELECT id FROM categories WHERE id = ${param}
                            UNION ALL SELECT c.id FROM categories c JOIN ct ON c.parent_id = ct.id)
    SELECT id FROM ct)`;
