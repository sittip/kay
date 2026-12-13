// File: backend/src/modules/reports/dashboard.service.ts
// Dashboard figures. Stock numbers come from the ledger-maintained balances (stock_balances is the running
// sum of stock_ledger per location, verified by the golden-dataset test) and the ledger itself for history.
// Every query is limited to the warehouses the user can view, or to one of them (warehouseId).
import { Injectable } from '@nestjs/common';
import { hasPermission, type AuthUser } from '../../common/auth/auth-user';
import type { Locale } from '../../common/i18n/locale';
import { DatabaseService, type TxClient } from '../../database/database.service';

type Queryable = Pick<TxClient, 'query'>;
type QueryResultRow = Record<string, unknown>;
import { ASSET_STATUSES, loadWarrantyAlertDays } from '../assets/asset-rules';
import type {
  AssetActivityDto,
  AssetBreakdownDto,
  DashboardLotBalanceDto,
  RepairCategoryDto,
  RepairPartUsageDto,
  AssetStatusCountDto,
  RepairDashboardDto,
  RepairKpiDto,
  StockDistributionDto,
  DashboardSummaryDto,
  LowStockListDto,
  MonthlyMovementDto,
  RecentActivityDto,
  TopIssuedDto,
  WarrantyListDto,
} from './dto/report.dto';
import { lowStockQuery } from './report-definitions';
import { BKK, localName, MONTH_START_SQL, resolveScope, SqlParams, TODAY_BKK_SQL, warehouseCondition, type ReportScope } from './report-scope';

const and = (cond: string | null) => (cond ? ` AND ${cond}` : '');
const REPAIR_OVERDUE = `(rr.status IN ('REPAIR_REQUESTED', 'RECEIVED', 'DIAGNOSING', 'UNDER_REPAIR', 'WAITING_PARTS') AND rr.due_at < now())`;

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
        const ast = warehouseCondition(scope, 'a.warehouse_id', p);
        const wh = warehouseCondition(scope, 'w.id', p);
        const tx = warehouseCondition(scope, 't.warehouse_id', p);
        const led = warehouseCondition(scope, 'l.warehouse_id', p);
        const alert = p.add(alertDays);
        const { rows } = await client.query<Record<string, string | number>>(
          `SELECT
             (SELECT count(*)::int FROM products WHERE is_active) AS active_products,
             (SELECT count(*)::int FROM products WHERE is_active AND created_at >= ${MONTH_START_SQL}) AS new_products,
             s.products_in_stock, s.qty,
             a.total_assets, a.in_stock, a.assigned, a.damaged, a.in_repair, a.under_repair, a.waiting_parts, a.retired, a.disposed, a.expiring,
             m.in_qty, m.out_qty,
             (SELECT count(*)::int FROM warehouses w WHERE w.is_active${and(wh)}) AS warehouses,
             (SELECT count(DISTINCT COALESCE(w.branch_code, w.code))::int FROM warehouses w WHERE w.is_active${and(wh)}) AS branches,
             (SELECT count(*)::int FROM stock_transactions t WHERE t.status IN ('POSTED', 'REVERSED') AND t.posted_at >= ${MONTH_START_SQL}${and(tx)}) AS documents,
             ${TODAY_BKK_SQL}::text AS today
           FROM (SELECT count(DISTINCT sb.product_id) FILTER (WHERE sb.quantity > 0)::int AS products_in_stock,
                        trim_scale(COALESCE(sum(sb.quantity), 0))::text AS qty
                   FROM stock_balances sb WHERE true${and(sb)}) s,
                (SELECT count(*) FILTER (WHERE a.status NOT IN ('DISPOSED', 'RETIRED'))::int AS total_assets,
                        count(*) FILTER (WHERE a.status = 'IN_STOCK')::int AS in_stock,
                        count(*) FILTER (WHERE a.status = 'ASSIGNED')::int AS assigned,
                        count(*) FILTER (WHERE a.status = 'DAMAGED')::int AS damaged,
                        count(*) FILTER (WHERE a.status IN ('REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED'))::int AS in_repair,
                        count(*) FILTER (WHERE a.status = 'UNDER_REPAIR')::int AS under_repair,
                        count(*) FILTER (WHERE a.status = 'WAITING_PARTS')::int AS waiting_parts,
                        count(*) FILTER (WHERE a.status = 'RETIRED')::int AS retired,
                        count(*) FILTER (WHERE a.status = 'DISPOSED')::int AS disposed,
                        count(*) FILTER (WHERE a.status NOT IN ('DISPOSED', 'RETIRED')
                                           AND a.warranty_end BETWEEN ${TODAY_BKK_SQL} AND ${TODAY_BKK_SQL} + ${alert}::int)::int AS expiring
                   FROM assets a WHERE a.voided_at IS NULL${and(ast)}) a,
                (SELECT trim_scale(COALESCE(sum(l.quantity) FILTER (WHERE l.transaction_type = 'STOCK_IN' AND l.direction = 'IN'), 0))::text AS in_qty,
                        trim_scale(COALESCE(sum(l.quantity) FILTER (WHERE l.transaction_type = 'STOCK_OUT' AND l.direction = 'OUT'), 0))::text AS out_qty
                   FROM stock_ledger l WHERE l.posted_at >= ${MONTH_START_SQL}${and(led)}) m`,
          p.values,
        );
        const lp = new SqlParams();
        const { rows: lotRows } = await client.query<{ lots: number }>(
          `SELECT count(DISTINCT lb.lot_id)::int AS lots FROM lot_balances lb WHERE lb.quantity > 0${and(warehouseCondition(scope, 'lb.warehouse_id', lp))}`,
          lp.values,
        );
        const lowSql = lowStockQuery({ scope, filters: {}, locale: 'en', alertDays: 0 });
        const { rows: lowRows } = await client.query<{ low: number; out: number }>(
          `SELECT count(*) FILTER (WHERE r.stock_status = 'LOW_STOCK')::int AS low, count(*) FILTER (WHERE r.stock_status = 'OUT_OF_STOCK')::int AS out
             FROM (${lowSql.sql}) r`,
          lowSql.params,
        );
        const r = rows[0];
        const repairs = hasPermission(user, 'repair.read') ? await this.repairKpis(client, scope) : null;
        return {
          warehouseId: warehouseId ?? null,
          activeProducts: r.active_products as number,
          newProductsThisMonth: r.new_products as number,
          productsInStock: r.products_in_stock as number,
          totalStockQty: r.qty as string,
          totalAssets: r.total_assets as number,
          assetsInStock: r.in_stock as number,
          assignedAssets: r.assigned as number,
          assetsDamaged: r.damaged as number,
          assetsInRepair: r.in_repair as number,
          assetsUnderRepair: r.under_repair as number,
          assetsWaitingParts: r.waiting_parts as number,
          assetsRetired: r.retired as number,
          assetsDisposed: r.disposed as number,
          totalWarehouses: r.warehouses as number,
          branchCount: r.branches as number,
          lowStockCount: lowRows[0].low,
          outOfStockCount: lowRows[0].out,
          documentsThisMonth: r.documents as number,
          monthStockInQty: r.in_qty as string,
          monthStockOutQty: r.out_qty as string,
          repairs,
          warrantyExpiring: r.expiring as number,
          lotsInStock: lotRows[0].lots,
          asOf: new Date().toISOString(),
        };
      },
      { isolationLevel: 'REPEATABLE READ', maxRetries: 1 },
    );
  }

  private async repairKpis(client: Queryable, scope: ReportScope): Promise<RepairKpiDto> {
    const p = new SqlParams();
    const wh = warehouseCondition(scope, 'rr.warehouse_id', p);
    const { rows } = await client.query<RepairKpiDto>(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE rr.status = 'REPAIR_REQUESTED')::int AS pending,
              count(*) FILTER (WHERE rr.status = 'RECEIVED')::int AS received,
              count(*) FILTER (WHERE rr.status = 'DIAGNOSING')::int AS diagnosing,
              count(*) FILTER (WHERE rr.status = 'UNDER_REPAIR')::int AS "inProgress",
              count(*) FILTER (WHERE rr.status = 'WAITING_PARTS')::int AS "waitingParts",
              count(*) FILTER (WHERE rr.status = 'COMPLETED')::int AS completed,
              count(*) FILTER (WHERE rr.status = 'UNREPAIRABLE')::int AS unrepairable,
              count(*) FILTER (WHERE rr.status = 'CLOSED')::int AS closed,
              count(*) FILTER (WHERE ${REPAIR_OVERDUE})::int AS overdue
         FROM repair_requests rr WHERE true${and(wh)}`,
      p.values,
    );
    return rows[0];
  }

  /** On-hand quantity per category or warehouse (largest first) for the stock distribution charts. */
  async distribution(user: AuthUser, by: 'CATEGORY' | 'WAREHOUSE', limit: number, locale: Locale, warehouseId?: string): Promise<StockDistributionDto[]> {
    const scope = resolveScope(user, warehouseId);
    const p = new SqlParams();
    const lim = p.add(limit);
    const wh = warehouseCondition(scope, 'sb.warehouse_id', p);
    const [join, alias] = by === 'CATEGORY' ? ['JOIN products pr ON pr.id = sb.product_id JOIN categories g ON g.id = pr.category_id', 'g'] : ['JOIN warehouses g ON g.id = sb.warehouse_id', 'g'];
    const { rows } = await this.db.query<StockDistributionDto>(
      `SELECT ${alias}.id, ${alias}.code::text AS code, ${localName(alias, locale)} AS name, count(DISTINCT sb.product_id)::int AS products,
              trim_scale(sum(sb.quantity))::text AS quantity
         FROM stock_balances sb ${join}
        WHERE sb.quantity > 0${and(wh)}
        GROUP BY ${alias}.id
        ORDER BY sum(sb.quantity) DESC, ${alias}.code
        LIMIT ${lim}`,
      p.values,
    );
    return rows;
  }

  /** Repair dashboard (V3 §13.7): KPIs, average duration, requests per month and problem type, top assets, latest requests. */
  async repairs(user: AuthUser, months: number, limit: number, locale: Locale, warehouseId?: string): Promise<RepairDashboardDto> {
    const scope = resolveScope(user, warehouseId);
    return this.db.withTransaction(
      async (client) => {
        const kpis = await this.repairKpis(client, scope);
        // Each query collects its own parameters: scope (+ months / limit where it uses them).
        const run = async <T extends QueryResultRow>(build: (p: SqlParams, wh: string) => string): Promise<T[]> => {
          const p = new SqlParams();
          const sql = build(p, and(warehouseCondition(scope, 'rr.warehouse_id', p)));
          return (await client.query<T>(sql, p.values)).rows as T[];
        };
        const first = (p: SqlParams) => `(date_trunc('month', now() AT TIME ZONE ${BKK}) - make_interval(months => ${p.add(months)}::int - 1))`;
        const month = (col: string) => `date_trunc('month', ${col} AT TIME ZONE ${BKK})::date`;
        const [avg] = await run<{ hours: string | null }>(
          (_p, wh) => `SELECT trim_scale(round(avg(extract(epoch FROM (rr.completed_at - rr.reported_at)) / 3600)::numeric, 1))::text AS hours
                         FROM repair_requests rr WHERE rr.completed_at IS NOT NULL${wh}`,
        );
        const byMonth = await run<{ month: string; requested: number; completed: number }>(
          (p, wh) => `WITH m AS (SELECT gs::date AS month FROM generate_series(${first(p)}, date_trunc('month', now() AT TIME ZONE ${BKK}), interval '1 month') gs)
                      SELECT to_char(m.month, 'YYYY-MM') AS month,
                             (SELECT count(*)::int FROM repair_requests rr WHERE ${month('rr.reported_at')} = m.month${wh}) AS requested,
                             (SELECT count(*)::int FROM repair_requests rr WHERE ${month('rr.completed_at')} = m.month${wh}) AS completed
                        FROM m ORDER BY m.month`,
        );
        const byProblemType = await run<{ problemType: string; count: number }>(
          (p, wh) => `SELECT rr.problem_type::text AS "problemType", count(*)::int AS count
                        FROM repair_requests rr
                       WHERE rr.status <> 'CANCELLED' AND rr.reported_at >= (${first(p)} AT TIME ZONE ${BKK})${wh}
                       GROUP BY rr.problem_type ORDER BY count(*) DESC, rr.problem_type`,
        );
        const topAssets = await run<{ assetId: string; assetCode: string; productName: string; count: number }>(
          (p, wh) => `SELECT a.id AS "assetId", a.asset_code::text AS "assetCode", ${localName('p', locale)} AS "productName", x.count
                        FROM (SELECT rr.asset_id, count(*)::int AS count FROM repair_requests rr
                               WHERE rr.status <> 'CANCELLED'${wh} GROUP BY rr.asset_id) x
                        JOIN assets a ON a.id = x.asset_id JOIN products p ON p.id = a.product_id
                       ORDER BY x.count DESC, a.asset_code LIMIT ${p.add(limit)}`,
        );
        const recent = await run<{ id: string; repairNo: string; assetCode: string; productName: string; status: string; priority: string; reportedAt: Date; overdue: boolean }>(
          (p, wh) => `SELECT rr.id, rr.repair_no::text AS "repairNo", a.asset_code::text AS "assetCode", ${localName('p', locale)} AS "productName",
                             rr.status::text AS status, rr.priority::text AS priority, rr.reported_at AS "reportedAt", ${REPAIR_OVERDUE} AS overdue
                        FROM repair_requests rr JOIN assets a ON a.id = rr.asset_id JOIN products p ON p.id = a.product_id
                       WHERE true${wh}
                       ORDER BY rr.reported_at DESC, rr.repair_no DESC LIMIT ${p.add(limit)}`,
        );
        // Failure rate per equipment category (the asset's product category): assets with a repair request in the
        // period over the category's assets in scope.
        const byCategory = await run<RepairCategoryDto & QueryResultRow>((p, wh) => {
          const assetScope = and(warehouseCondition(scope, 'a.warehouse_id', p));
          return `WITH r AS (SELECT pr.category_id, count(*)::int AS requests, count(DISTINCT rr.asset_id)::int AS repaired
                               FROM repair_requests rr JOIN assets a ON a.id = rr.asset_id JOIN products pr ON pr.id = a.product_id
                              WHERE rr.status <> 'CANCELLED' AND rr.reported_at >= (${first(p)} AT TIME ZONE ${BKK})${wh}
                              GROUP BY pr.category_id),
                       n AS (SELECT pr.category_id, count(*)::int AS assets
                               FROM assets a JOIN products pr ON pr.id = a.product_id
                              WHERE a.voided_at IS NULL${assetScope} GROUP BY pr.category_id)
                  SELECT g.id AS "categoryId", g.code::text AS code, ${localName('g', locale)} AS name, r.requests,
                         r.repaired AS "repairedAssets", COALESCE(n.assets, 0) AS assets,
                         CASE WHEN COALESCE(n.assets, 0) > 0 THEN trim_scale(round(r.repaired * 100.0 / n.assets, 1))::text END AS "failureRate"
                    FROM r JOIN categories g ON g.id = r.category_id LEFT JOIN n ON n.category_id = r.category_id
                   ORDER BY r.requests DESC, g.code LIMIT ${p.add(limit)}`;
        });
        // Most-used spare parts: posted STOCK_OUT documents linked to a repair, net of returns.
        const topParts = await (async () => {
          const p = new SqlParams();
          const tw = and(warehouseCondition(scope, 't.warehouse_id', p));
          const sql = `SELECT pr.id AS "productId", pr.sku::text AS sku, ${localName('pr', locale)} AS name, u.code::text AS unit,
                         trim_scale(sum(i.quantity - i.returned_quantity))::text AS quantity, count(DISTINCT t.repair_id)::int AS repairs
                    FROM stock_transactions t
                    JOIN stock_transaction_items i ON i.transaction_id = t.id
                    JOIN products pr ON pr.id = i.product_id JOIN units u ON u.id = pr.unit_id
                   WHERE t.transaction_type = 'STOCK_OUT' AND t.status = 'POSTED' AND t.repair_id IS NOT NULL
                     AND t.posted_at >= (${first(p)} AT TIME ZONE ${BKK})${tw}
                   GROUP BY pr.id, u.code
                  HAVING sum(i.quantity - i.returned_quantity) > 0
                   ORDER BY sum(i.quantity - i.returned_quantity) DESC, pr.sku LIMIT ${p.add(limit)}`;
          return (await client.query<RepairPartUsageDto>(sql, p.values)).rows;
        })();
        return {
          kpis,
          byCategory,
          topParts,
          avgRepairHours: avg?.hours ?? null,
          byMonth,
          byProblemType,
          topAssets,
          recent: recent.map((r) => ({ ...r, reportedAt: r.reportedAt.toISOString() })),
        };
      },
      { isolationLevel: 'REPEATABLE READ', maxRetries: 1 },
    );
  }

  /** Balance by lot (spec §9): lots with stock in scope, largest quantity first. */
  async lotBalances(user: AuthUser, limit: number, locale: Locale, warehouseId?: string): Promise<DashboardLotBalanceDto[]> {
    const scope = resolveScope(user, warehouseId);
    const p = new SqlParams();
    const wh = and(warehouseCondition(scope, 'lb.warehouse_id', p));
    const { rows } = await this.db.query<Omit<DashboardLotBalanceDto, 'receivedAt'> & { receivedAt: Date }>(
      `SELECT lt.id AS "lotId", lt.lot_no::text AS "lotNo", pr.id AS "productId", pr.sku::text AS sku, ${localName('pr', locale)} AS "productName",
              u.code::text AS unit, w.code::text AS "warehouseCode", trim_scale(x.quantity)::text AS quantity,
              lt.received_at AS "receivedAt", to_char(lt.warranty_end, 'YYYY-MM-DD') AS "warrantyEnd"
         FROM (SELECT lb.lot_id, sum(lb.quantity) AS quantity FROM lot_balances lb WHERE lb.quantity > 0${wh} GROUP BY lb.lot_id) x
         JOIN lots lt ON lt.id = x.lot_id JOIN products pr ON pr.id = lt.product_id JOIN units u ON u.id = pr.unit_id
         JOIN warehouses w ON w.id = lt.warehouse_id
        ORDER BY x.quantity DESC, lt.received_at, lt.lot_no
        LIMIT ${p.add(limit)}`,
      p.values,
    );
    return rows.map((r) => ({ ...r, receivedAt: r.receivedAt.toISOString() }));
  }

  /** Asset counts per product category or per holder department (spec §9 asset analytics). */
  async assetBreakdown(user: AuthUser, by: 'CATEGORY' | 'DEPARTMENT', limit: number, locale: Locale, warehouseId?: string): Promise<AssetBreakdownDto[]> {
    const scope = resolveScope(user, warehouseId);
    const p = new SqlParams();
    const wh = and(warehouseCondition(scope, 'a.warehouse_id', p));
    const [key, join] =
      by === 'CATEGORY'
        ? ['pr.category_id', 'JOIN products pr ON pr.id = a.product_id']
        : ['a.current_department_id', ''];
    const [dimJoin, dimTable] = by === 'CATEGORY' ? ['categories', 'g'] : ['departments', 'g'];
    const { rows } = await this.db.query<AssetBreakdownDto>(
      `SELECT g.id, g.code::text AS code, ${localName('g', locale)} AS name, x.total, x.in_stock AS "inStock", x.assigned,
              x.in_repair AS "inRepair", x.damaged
         FROM (SELECT ${key} AS key,
                      count(*)::int AS total,
                      count(*) FILTER (WHERE a.status = 'IN_STOCK')::int AS in_stock,
                      count(*) FILTER (WHERE a.status = 'ASSIGNED')::int AS assigned,
                      count(*) FILTER (WHERE a.status IN ('REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED'))::int AS in_repair,
                      count(*) FILTER (WHERE a.status = 'DAMAGED')::int AS damaged
                 FROM assets a ${join}
                WHERE a.voided_at IS NULL AND a.status NOT IN ('DISPOSED', 'RETIRED')${wh}
                GROUP BY 1) x
         LEFT JOIN ${dimJoin} ${dimTable} ON ${dimTable}.id = x.key
        ORDER BY x.total DESC, g.code NULLS LAST
        LIMIT ${p.add(limit)}`,
      p.values,
    );
    return rows;
  }

  /** Latest asset events (issue, return, transfer, repair, retirement, ...) of assets in scope. */
  async assetActivities(user: AuthUser, limit: number, locale: Locale, warehouseId?: string): Promise<AssetActivityDto[]> {
    const scope = resolveScope(user, warehouseId);
    const p = new SqlParams();
    const lim = p.add(limit);
    const wh = warehouseCondition(scope, 'a.warehouse_id', p);
    const { rows } = await this.db.query<AssetActivityDto & { occurredAt: Date }>(
      `SELECT h.id, a.id AS "assetId", a.asset_code::text AS "assetCode", ${localName('p', locale)} AS "productName",
              h.event_type::text AS "eventType", h.occurred_at AS "occurredAt", t.transaction_no::text AS "transactionNo",
              ${localName('pb', locale, 'full_name_th', 'full_name')} AS "performedBy"
         FROM asset_history h
         JOIN assets a ON a.id = h.asset_id
         JOIN products p ON p.id = a.product_id
         LEFT JOIN stock_transactions t ON t.id = h.transaction_id
         LEFT JOIN users pb ON pb.id = h.performed_by
        WHERE a.voided_at IS NULL${and(wh)}
        ORDER BY h.occurred_at DESC, h.id
        LIMIT ${lim}`,
      p.values,
    );
    return rows.map((r) => ({ ...r, occurredAt: r.occurredAt.toISOString() }));
  }

  /**
   * Monthly totals from the ledger, oldest month first, always `months` rows (empty months are zero).
   * Received = IN rows of STOCK_IN, issued = OUT rows of STOCK_OUT, returned = IN rows of RETURN;
   * transferred = OUT rows of TRANSFER (each transfer posts one OUT and one IN row).
   */
  async monthly(user: AuthUser, months: number, warehouseId?: string): Promise<MonthlyMovementDto[]> {
    const scope = resolveScope(user, warehouseId);
    const p = new SqlParams();
    const n = p.add(months);
    const wh = warehouseCondition(scope, 'l.warehouse_id', p);
    const qty = (cond: string) => `COALESCE(sum(l.quantity) FILTER (WHERE ${cond}), 0)`;
    const inn = `l.transaction_type = 'STOCK_IN' AND l.direction = 'IN'`;
    const out = `l.transaction_type = 'STOCK_OUT' AND l.direction = 'OUT'`;
    const ret = `l.transaction_type = 'RETURN' AND l.direction = 'IN'`;
    const trf = `l.transaction_type = 'TRANSFER' AND l.direction = 'OUT'`;
    const first = `(date_trunc('month', now() AT TIME ZONE ${BKK}) - make_interval(months => ${n}::int - 1))`;
    // Aggregate the window once by Bangkok month, then fill the months without movements.
    const { rows } = await this.db.query<MonthlyMovementDto>(
      `WITH m AS (
         SELECT gs::date AS month FROM generate_series(${first}, date_trunc('month', now() AT TIME ZONE ${BKK}), interval '1 month') gs),
       agg AS (
         SELECT date_trunc('month', l.posted_at AT TIME ZONE ${BKK})::date AS month,
                ${qty(inn)} AS rq, ${qty(out)} AS iq, ${qty(ret)} AS tq, ${qty(trf)} AS xq
           FROM stock_ledger l
          WHERE l.posted_at >= (${first} AT TIME ZONE ${BKK})${and(wh)}
          GROUP BY 1)
       SELECT to_char(m.month, 'YYYY-MM') AS month,
              trim_scale(COALESCE(a.rq, 0))::text AS "receivedQty", trim_scale(COALESCE(a.iq, 0))::text AS "issuedQty",
              trim_scale(COALESCE(a.tq, 0))::text AS "returnedQty", trim_scale(COALESCE(a.xq, 0))::text AS "transferredQty"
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
              trim_scale(x.qty)::text AS quantity, x.documents
         FROM (SELECT l.product_id, sum(l.quantity) AS qty, count(DISTINCT l.transaction_id)::int AS documents
                 FROM stock_ledger l
                WHERE l.transaction_type = 'STOCK_OUT' AND l.direction = 'OUT'
                  AND l.posted_at >= ((${TODAY_BKK_SQL} - (${d}::int - 1))::timestamp AT TIME ZONE ${BKK})${and(wh)}
                GROUP BY l.product_id) x
         JOIN products p ON p.id = x.product_id
         JOIN units u ON u.id = p.unit_id
        ORDER BY x.qty DESC, x.documents DESC, p.sku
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

  async recent(user: AuthUser, limit: number, locale: Locale, warehouseId?: string, type?: string): Promise<RecentActivityDto[]> {
    const scope = resolveScope(user, warehouseId);
    const p = new SqlParams();
    const lim = p.add(limit);
    const typeCond = type ? ` AND t.transaction_type = ${p.add(type)}::transaction_type` : '';
    let wh = '';
    if (scope.warehouses !== 'ALL') {
      const ids = p.add(scope.warehouses);
      wh = ` AND (t.warehouse_id = ANY(${ids}::uuid[]) OR t.to_warehouse_id = ANY(${ids}::uuid[]))`;
    }
    const { rows } = await this.db.query<RecentActivityDto & { postedAt: Date }>(
      `SELECT t.id, t.transaction_no::text AS "transactionNo", t.transaction_type::text AS "transactionType", t.status::text AS status,
              t.posted_at AS "postedAt", w.code::text AS "warehouseCode", tw.code::text AS "toWarehouseCode",
              trim_scale(t.total_quantity)::text AS "totalQuantity",
              ${localName('pb', locale, 'full_name_th', 'full_name')} AS "postedBy", ${localName('rq', locale, 'full_name_th', 'full_name')} AS requester
         FROM stock_transactions t
         JOIN warehouses w ON w.id = t.warehouse_id
         LEFT JOIN warehouses tw ON tw.id = t.to_warehouse_id
         LEFT JOIN users pb ON pb.id = t.posted_by
         LEFT JOIN users rq ON rq.id = t.requester_id
        WHERE t.posted_at IS NOT NULL${wh}${typeCond}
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
         FROM assets a WHERE a.voided_at IS NULL AND a.status NOT IN ('DISPOSED', 'RETIRED')${and(cwh)}`,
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
        WHERE a.voided_at IS NULL AND a.status NOT IN ('DISPOSED', 'RETIRED')${and(wh)}
          AND a.warranty_end BETWEEN ${TODAY_BKK_SQL} AND ${TODAY_BKK_SQL} + ${d}::int
        ORDER BY a.warranty_end, a.asset_code
        LIMIT ${lim}`,
      p.values,
    );
    return { days: window, expiringCount: counts[0].expiring, expiredCount: counts[0].expired, items: rows };
  }
}
