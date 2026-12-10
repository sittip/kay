// File: backend/src/modules/reports/dashboard.service.ts
// Dashboard figures. Stock numbers come from the ledger-maintained balances (stock_balances is the running
// sum of stock_ledger per location, verified by the golden-dataset test) and the ledger itself for history.
// Every query is limited to the warehouses the user can view, or to one of them (warehouseId).
import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user';
import type { Locale } from '../../common/i18n/locale';
import { DatabaseService } from '../../database/database.service';
import { ASSET_STATUSES, loadWarrantyAlertDays } from '../assets/asset-rules';
import type {
  AssetStatusCountDto,
  DashboardSummaryDto,
  LowStockListDto,
  MonthlyMovementDto,
  RecentActivityDto,
  TopIssuedDto,
  WarrantyListDto,
} from './dto/report.dto';
import { lowStockQuery } from './report-definitions';
import { BKK, localName, MONTH_START_SQL, resolveScope, SqlParams, TODAY_BKK_SQL, warehouseCondition } from './report-scope';

const and = (cond: string | null) => (cond ? ` AND ${cond}` : '');

@Injectable()
export class DashboardService {
  constructor(private readonly db: DatabaseService) {}

  async summary(user: AuthUser, warehouseId?: string): Promise<DashboardSummaryDto> {
    const scope = resolveScope(user, warehouseId);
    return this.db.withTransaction(
      async (client) => {
        const alertDays = await loadWarrantyAlertDays(client);
        const p = new SqlParams();
        const sb = warehouseCondition(scope, 'sb.warehouse_id', p);
        const led = warehouseCondition(scope, 'l.warehouse_id', p);
        const ast = warehouseCondition(scope, 'a.warehouse_id', p);
        const wh = warehouseCondition(scope, 'w.id', p);
        const tx = warehouseCondition(scope, 't.warehouse_id', p);
        const alert = p.add(alertDays);
        const { rows } = await client.query<Record<string, string | number>>(
          `SELECT
             (SELECT count(*)::int FROM products WHERE is_active) AS active_products,
             (SELECT count(*)::int FROM products WHERE is_active AND created_at >= ${MONTH_START_SQL}) AS new_products,
             s.products_in_stock, s.qty, s.value,
             (SELECT round(COALESCE(sum(l.value_change), 0), 2)::text FROM stock_ledger l WHERE l.posted_at < ${MONTH_START_SQL}${and(led)}) AS value_month_start,
             a.total_assets, a.in_stock, a.assigned, a.in_repair, a.expiring,
             (SELECT count(*)::int FROM warehouses w WHERE w.is_active${and(wh)}) AS warehouses,
             (SELECT count(DISTINCT COALESCE(w.branch_code, w.code))::int FROM warehouses w WHERE w.is_active${and(wh)}) AS branches,
             (SELECT count(*)::int FROM stock_transactions t WHERE t.status IN ('POSTED', 'REVERSED') AND t.posted_at >= ${MONTH_START_SQL}${and(tx)}) AS documents,
             ${TODAY_BKK_SQL}::text AS today
           FROM (SELECT count(DISTINCT sb.product_id) FILTER (WHERE sb.quantity > 0)::int AS products_in_stock,
                        trim_scale(COALESCE(sum(sb.quantity), 0))::text AS qty,
                        round(COALESCE(sum(sb.total_value), 0), 2)::text AS value
                   FROM stock_balances sb WHERE true${and(sb)}) s,
                (SELECT count(*) FILTER (WHERE a.status <> 'DISPOSED')::int AS total_assets,
                        count(*) FILTER (WHERE a.status = 'IN_STOCK')::int AS in_stock,
                        count(*) FILTER (WHERE a.status = 'ASSIGNED')::int AS assigned,
                        count(*) FILTER (WHERE a.status = 'IN_REPAIR')::int AS in_repair,
                        count(*) FILTER (WHERE a.status <> 'DISPOSED'
                                           AND a.warranty_end BETWEEN ${TODAY_BKK_SQL} AND ${TODAY_BKK_SQL} + ${alert}::int)::int AS expiring
                   FROM assets a WHERE a.voided_at IS NULL${and(ast)}) a`,
          p.values,
        );
        const lowSql = lowStockQuery({ scope, filters: {}, locale: 'en', alertDays: 0 });
        const { rows: lowRows } = await client.query<{ low: number; out: number }>(
          `SELECT count(*) FILTER (WHERE r.stock_status = 'LOW_STOCK')::int AS low, count(*) FILTER (WHERE r.stock_status = 'OUT_OF_STOCK')::int AS out
             FROM (${lowSql.sql}) r`,
          lowSql.params,
        );
        const r = rows[0];
        return {
          warehouseId: warehouseId ?? null,
          activeProducts: r.active_products as number,
          newProductsThisMonth: r.new_products as number,
          productsInStock: r.products_in_stock as number,
          totalStockQty: r.qty as string,
          stockValue: r.value as string,
          stockValueMonthStart: r.value_month_start as string,
          totalAssets: r.total_assets as number,
          assetsInStock: r.in_stock as number,
          assignedAssets: r.assigned as number,
          assetsInRepair: r.in_repair as number,
          totalWarehouses: r.warehouses as number,
          branchCount: r.branches as number,
          lowStockCount: lowRows[0].low,
          outOfStockCount: lowRows[0].out,
          documentsThisMonth: r.documents as number,
          warrantyExpiring: r.expiring as number,
          asOf: new Date().toISOString(),
        };
      },
      { isolationLevel: 'REPEATABLE READ', maxRetries: 1 },
    );
  }

  /**
   * Monthly totals from the ledger, oldest month first, always `months` rows (empty months are zero).
   * Received = IN rows of STOCK_IN, issued = OUT rows of STOCK_OUT, returned = IN rows of RETURN;
   * other = everything else (transfers, adjustments, counts, reversals); net = Σ value_change.
   */
  async monthly(user: AuthUser, months: number, warehouseId?: string): Promise<MonthlyMovementDto[]> {
    const scope = resolveScope(user, warehouseId);
    const p = new SqlParams();
    const n = p.add(months);
    const wh = warehouseCondition(scope, 'l.warehouse_id', p);
    const qty = (cond: string) => `COALESCE(sum(l.quantity) FILTER (WHERE ${cond}), 0)`;
    const val = (cond: string) => `COALESCE(sum(l.value_change) FILTER (WHERE ${cond}), 0)`;
    const inn = `l.transaction_type = 'STOCK_IN' AND l.direction = 'IN'`;
    const out = `l.transaction_type = 'STOCK_OUT' AND l.direction = 'OUT'`;
    const ret = `l.transaction_type = 'RETURN' AND l.direction = 'IN'`;
    const other = `NOT ((${inn}) OR (${out}) OR (${ret}))`;
    const first = `(date_trunc('month', now() AT TIME ZONE ${BKK}) - make_interval(months => ${n}::int - 1))`;
    // Aggregate the window once by Bangkok month, then fill the months without movements.
    const { rows } = await this.db.query<MonthlyMovementDto>(
      `WITH m AS (
         SELECT gs::date AS month FROM generate_series(${first}, date_trunc('month', now() AT TIME ZONE ${BKK}), interval '1 month') gs),
       agg AS (
         SELECT date_trunc('month', l.posted_at AT TIME ZONE ${BKK})::date AS month,
                ${qty(inn)} AS rq, ${val(inn)} AS rv, ${qty(out)} AS iq, -${val(out)} AS iv,
                ${qty(ret)} AS tq, ${val(ret)} AS tv, ${val(other)} AS ov, COALESCE(sum(l.value_change), 0) AS nv
           FROM stock_ledger l
          WHERE l.posted_at >= (${first} AT TIME ZONE ${BKK})${and(wh)}
          GROUP BY 1)
       SELECT to_char(m.month, 'YYYY-MM') AS month,
              trim_scale(COALESCE(a.rq, 0))::text AS "receivedQty", round(COALESCE(a.rv, 0), 2)::text AS "receivedValue",
              trim_scale(COALESCE(a.iq, 0))::text AS "issuedQty", round(COALESCE(a.iv, 0), 2)::text AS "issuedValue",
              trim_scale(COALESCE(a.tq, 0))::text AS "returnedQty", round(COALESCE(a.tv, 0), 2)::text AS "returnedValue",
              round(COALESCE(a.ov, 0), 2)::text AS "otherValue", round(COALESCE(a.nv, 0), 2)::text AS "netValue"
         FROM m LEFT JOIN agg a ON a.month = m.month
        ORDER BY m.month`,
      p.values,
    );
    return rows;
  }

  async topIssued(user: AuthUser, days: number, limit: number, warehouseId?: string): Promise<TopIssuedDto[]> {
    const scope = resolveScope(user, warehouseId);
    const p = new SqlParams();
    const d = p.add(days);
    const lim = p.add(limit);
    const wh = warehouseCondition(scope, 'l.warehouse_id', p);
    const { rows } = await this.db.query<TopIssuedDto>(
      `SELECT p.id AS "productId", p.sku::text AS sku, p.name, p.name_th AS "nameTh", u.code::text AS unit,
              trim_scale(x.qty)::text AS quantity, round(x.value, 2)::text AS value, x.documents
         FROM (SELECT l.product_id, sum(l.quantity) AS qty, -sum(l.value_change) AS value, count(DISTINCT l.transaction_id)::int AS documents
                 FROM stock_ledger l
                WHERE l.transaction_type = 'STOCK_OUT' AND l.direction = 'OUT'
                  AND l.posted_at >= ((${TODAY_BKK_SQL} - (${d}::int - 1))::timestamp AT TIME ZONE ${BKK})${and(wh)}
                GROUP BY l.product_id) x
         JOIN products p ON p.id = x.product_id
         JOIN units u ON u.id = p.unit_id
        ORDER BY x.qty DESC, x.value DESC, p.sku
        LIMIT ${lim}`,
      p.values,
    );
    return rows;
  }

  async assetStatus(user: AuthUser, warehouseId?: string): Promise<AssetStatusCountDto[]> {
    const scope = resolveScope(user, warehouseId);
    const p = new SqlParams();
    const wh = warehouseCondition(scope, 'a.warehouse_id', p);
    const { rows } = await this.db.query<{ status: string; count: number }>(
      `SELECT a.status::text AS status, count(*)::int AS count FROM assets a WHERE a.voided_at IS NULL${and(wh)} GROUP BY a.status`,
      p.values,
    );
    const counts = new Map(rows.map((r) => [r.status, r.count]));
    return ASSET_STATUSES.map((status) => ({ status, count: counts.get(status) ?? 0 }));
  }

  async lowStock(user: AuthUser, limit: number, locale: Locale, warehouseId?: string): Promise<LowStockListDto> {
    const scope = resolveScope(user, warehouseId);
    const sql = lowStockQuery({ scope, filters: {}, locale, alertDays: 0 });
    const params = [...sql.params, limit];
    const { rows } = await this.db.query<Record<string, string> & { total: number }>(
      `SELECT r.*, count(*) OVER ()::int AS total FROM (${sql.sql}) r ORDER BY ${sql.orderBy} LIMIT $${params.length}`,
      params,
    );
    return {
      total: rows[0]?.total ?? 0,
      items: rows.map((r) => ({
        productId: r.product_id,
        sku: r.sku,
        productName: r.product_name,
        unit: r.unit,
        onHand: r.on_hand,
        minStock: r.min_stock,
        suggestedQty: r.suggested_qty,
        stockStatus: r.stock_status,
      })),
    };
  }

  async recent(user: AuthUser, limit: number, locale: Locale, warehouseId?: string): Promise<RecentActivityDto[]> {
    const scope = resolveScope(user, warehouseId);
    const p = new SqlParams();
    const lim = p.add(limit);
    let wh = '';
    if (scope.warehouses !== 'ALL') {
      const ids = p.add(scope.warehouses);
      wh = ` AND (t.warehouse_id = ANY(${ids}::uuid[]) OR t.to_warehouse_id = ANY(${ids}::uuid[]))`;
    }
    const { rows } = await this.db.query<RecentActivityDto & { postedAt: Date }>(
      `SELECT t.id, t.transaction_no::text AS "transactionNo", t.transaction_type::text AS "transactionType", t.status::text AS status,
              t.posted_at AS "postedAt", w.code::text AS "warehouseCode", tw.code::text AS "toWarehouseCode",
              trim_scale(t.total_quantity)::text AS "totalQuantity", round(t.total_value, 2)::text AS "totalValue",
              ${localName('pb', locale, 'full_name_th', 'full_name')} AS "postedBy", ${localName('rq', locale, 'full_name_th', 'full_name')} AS requester
         FROM stock_transactions t
         JOIN warehouses w ON w.id = t.warehouse_id
         LEFT JOIN warehouses tw ON tw.id = t.to_warehouse_id
         LEFT JOIN users pb ON pb.id = t.posted_by
         LEFT JOIN users rq ON rq.id = t.requester_id
        WHERE t.posted_at IS NOT NULL${wh}
        ORDER BY t.posted_at DESC, t.transaction_no DESC
        LIMIT ${lim}`,
      p.values,
    );
    return rows.map((r) => ({ ...r, postedAt: r.postedAt.toISOString() }));
  }

  async warranty(user: AuthUser, days: number | undefined, limit: number, locale: Locale, warehouseId?: string): Promise<WarrantyListDto> {
    const scope = resolveScope(user, warehouseId);
    const window = days ?? (await loadWarrantyAlertDays(this.db));
    const cp = new SqlParams();
    const cd = cp.add(window);
    const cwh = warehouseCondition(scope, 'a.warehouse_id', cp);
    const { rows: counts } = await this.db.query<{ expiring: number; expired: number }>(
      `SELECT count(*) FILTER (WHERE a.warranty_end BETWEEN ${TODAY_BKK_SQL} AND ${TODAY_BKK_SQL} + ${cd}::int)::int AS expiring,
              count(*) FILTER (WHERE a.warranty_end < ${TODAY_BKK_SQL})::int AS expired
         FROM assets a WHERE a.voided_at IS NULL AND a.status <> 'DISPOSED'${and(cwh)}`,
      cp.values,
    );
    const p = new SqlParams();
    const d = p.add(window);
    const lim = p.add(limit);
    const wh = warehouseCondition(scope, 'a.warehouse_id', p);
    const { rows } = await this.db.query<WarrantyListDto['items'][number]>(
      `SELECT a.id, a.asset_code::text AS "assetCode", a.serial_number AS "serialNumber", ${localName('p', locale)} AS "productName",
              a.status::text AS status, a.warranty_end::text AS "warrantyEnd", (a.warranty_end - ${TODAY_BKK_SQL})::int AS "daysLeft",
              w.code::text AS "warehouseCode", ${localName('h', locale, 'full_name_th', 'full_name')} AS holder
         FROM assets a
         JOIN products p ON p.id = a.product_id
         JOIN warehouses w ON w.id = a.warehouse_id
         LEFT JOIN users h ON h.id = a.current_holder_id
        WHERE a.voided_at IS NULL AND a.status <> 'DISPOSED'${and(wh)}
          AND a.warranty_end BETWEEN ${TODAY_BKK_SQL} AND ${TODAY_BKK_SQL} + ${d}::int
        ORDER BY a.warranty_end, a.asset_code
        LIMIT ${lim}`,
      p.values,
    );
    return { days: window, expiringCount: counts[0].expiring, expiredCount: counts[0].expired, items: rows };
  }
}
