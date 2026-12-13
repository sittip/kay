// File: frontend/src/api/reports.ts
// React Query hooks for Phase 9: dashboard figures, report catalogue / preview, direct export and
// background export jobs.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type Schemas, unwrap } from './client';
import type { paths } from './schema';

export type DashboardSummary = Schemas['DashboardSummaryDto'];
export type MonthlyMovement = Schemas['MonthlyMovementDto'];
export type TopIssued = Schemas['TopIssuedDto'];
export type AssetStatusCount = Schemas['AssetStatusCountDto'];
export type LowStockList = Schemas['LowStockListDto'];
export type RecentActivity = Schemas['RecentActivityDto'];
export type WarrantyList = Schemas['WarrantyListDto'];
export type StockDistribution = Schemas['StockDistributionDto'];
export type RepairDashboard = Schemas['RepairDashboardDto'];
export type AssetActivity = Schemas['AssetActivityDto'];
export type ReportGroup = Schemas['ReportInfoDto']['group'];
export type ReportCatalogue = Schemas['ReportCatalogueDto'];
export type ReportInfo = Schemas['ReportInfoDto'];
export type ReportColumn = Schemas['ReportColumnDto'];
export type ReportResult = Schemas['ReportResultDto'];
export type ReportJob = Schemas['ReportJobDto'];
export type ReportFilters = Partial<Schemas['ReportFiltersDto']>;
export type ExportFormat = 'xlsx' | 'csv' | 'pdf';
export type LotBalanceRow = Schemas['DashboardLotBalanceDto'];
export type AssetBreakdown = Schemas['AssetBreakdownDto'];
export type ReportKey = ReportInfo['key'];
export type ReportQuery = NonNullable<paths['/api/v1/reports/{key}']['get']['parameters']['query']>;
export type ReportEmployee = Schemas['ReportEmployeeDto'];

/** Employee filter options of the reports: a search (max 20) or one id restored from the URL. */
export function useReportEmployees(query: { search?: string; id?: string }, enabled = true) {
  return useQuery({
    queryKey: ['reports', 'employees', query],
    queryFn: () => unwrap(api.GET('/api/v1/reports/employees', { params: { query } })),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
}

export const reportKeys = {
  dashboard: (part: string, params: object) => ['reports', 'dashboard', part, params] as const,
  catalogue: ['reports', 'catalogue'] as const,
  result: (key: string, query: ReportQuery) => ['reports', 'result', key, query] as const,
  jobs: ['reports', 'jobs'] as const,
};

const STALE = 60_000;

export function useDashboardSummary(warehouseId: string) {
  const query = warehouseId ? { warehouseId } : {};
  return useQuery({
    queryKey: reportKeys.dashboard('summary', query),
    queryFn: () => unwrap(api.GET('/api/v1/dashboard/summary', { params: { query } })),
    staleTime: STALE,
  });
}

export function useMonthlyMovement(warehouseId: string, months = 12) {
  const query = { months, ...(warehouseId ? { warehouseId } : {}) };
  return useQuery({
    queryKey: reportKeys.dashboard('monthly', query),
    queryFn: () => unwrap(api.GET('/api/v1/dashboard/monthly-movement', { params: { query } })),
    staleTime: STALE,
  });
}

export function useTopIssued(warehouseId: string, days = 30, limit = 8) {
  const query = { days, limit, ...(warehouseId ? { warehouseId } : {}) };
  return useQuery({
    queryKey: reportKeys.dashboard('top-issued', query),
    queryFn: () => unwrap(api.GET('/api/v1/dashboard/top-issued', { params: { query } })),
    staleTime: STALE,
  });
}

export function useAssetStatus(warehouseId: string) {
  const query = warehouseId ? { warehouseId } : {};
  return useQuery({
    queryKey: reportKeys.dashboard('asset-status', query),
    queryFn: () => unwrap(api.GET('/api/v1/dashboard/asset-status', { params: { query } })),
    staleTime: STALE,
  });
}

export function useLowStock(warehouseId: string, limit = 8) {
  const query = { limit, ...(warehouseId ? { warehouseId } : {}) };
  return useQuery({
    queryKey: reportKeys.dashboard('low-stock', query),
    queryFn: () => unwrap(api.GET('/api/v1/dashboard/low-stock', { params: { query } })),
    staleTime: STALE,
  });
}

export type RecentType = 'STOCK_IN' | 'STOCK_OUT' | 'RETURN' | 'TRANSFER';

export function useRecentActivities(warehouseId: string, limit = 8, type?: RecentType) {
  const query = { limit, ...(warehouseId ? { warehouseId } : {}), ...(type ? { type } : {}) };
  return useQuery({
    queryKey: reportKeys.dashboard('recent', query),
    queryFn: () => unwrap(api.GET('/api/v1/dashboard/recent-activities', { params: { query } })),
    staleTime: STALE,
  });
}

export function useStockDistribution(warehouseId: string, by: 'CATEGORY' | 'WAREHOUSE', limit = 8) {
  const query = { by, limit, ...(warehouseId ? { warehouseId } : {}) };
  return useQuery({
    queryKey: reportKeys.dashboard('distribution', query),
    queryFn: () => unwrap(api.GET('/api/v1/dashboard/stock-distribution', { params: { query } })),
    staleTime: STALE,
  });
}

/** Balance by lot (Phase 6): lots with stock, largest first. */
export function useDashboardLots(warehouseId: string, limit = 8) {
  const query = { limit, ...(warehouseId ? { warehouseId } : {}) };
  return useQuery({
    queryKey: reportKeys.dashboard('lots', query),
    queryFn: () => unwrap(api.GET('/api/v1/dashboard/lot-balances', { params: { query } })),
    staleTime: STALE,
  });
}

/** Assets per product category or holder department (Phase 6). */
export function useAssetBreakdown(warehouseId: string, by: 'CATEGORY' | 'DEPARTMENT', limit = 8) {
  const query = { by, limit, ...(warehouseId ? { warehouseId } : {}) };
  return useQuery({
    queryKey: reportKeys.dashboard('asset-breakdown', query),
    queryFn: () => unwrap(api.GET('/api/v1/dashboard/asset-breakdown', { params: { query } })),
    staleTime: STALE,
  });
}

/** Repair dashboard; only for users with repair.read (enabled). */
export function useRepairDashboard(warehouseId: string, enabled: boolean, months = 6, limit = 5) {
  const query = { months, limit, ...(warehouseId ? { warehouseId } : {}) };
  return useQuery({
    queryKey: reportKeys.dashboard('repairs', query),
    queryFn: () => unwrap(api.GET('/api/v1/dashboard/repairs', { params: { query } })),
    enabled,
    staleTime: STALE,
  });
}

export function useAssetActivities(warehouseId: string, limit = 8) {
  const query = { limit, ...(warehouseId ? { warehouseId } : {}) };
  return useQuery({
    queryKey: reportKeys.dashboard('asset-activities', query),
    queryFn: () => unwrap(api.GET('/api/v1/dashboard/asset-activities', { params: { query } })),
    staleTime: STALE,
  });
}

export function useWarrantyExpiring(warehouseId: string, limit = 8) {
  const query = { limit, ...(warehouseId ? { warehouseId } : {}) };
  return useQuery({
    queryKey: reportKeys.dashboard('warranty', query),
    queryFn: () => unwrap(api.GET('/api/v1/dashboard/warranty-expiring', { params: { query } })),
    staleTime: STALE,
  });
}

export function useReportCatalogue() {
  return useQuery({
    queryKey: reportKeys.catalogue,
    queryFn: () => unwrap(api.GET('/api/v1/reports')),
    staleTime: 5 * 60_000,
  });
}

export function useReport(key: ReportKey | undefined, query: ReportQuery, enabled = true) {
  return useQuery({
    queryKey: reportKeys.result(key ?? '', query),
    queryFn: () => unwrap(api.GET('/api/v1/reports/{key}', { params: { path: { key: key! }, query } })),
    enabled: !!key && enabled,
    placeholderData: keepPreviousData,
  });
}

/** Every row of a report (pages of 200) for printing; callers cap the row count first. */
export async function fetchAllReportRows(key: ReportKey, filters: ReportFilters): Promise<ReportResult> {
  const first = await unwrap(api.GET('/api/v1/reports/{key}', { params: { path: { key }, query: { ...filters, page: 1, pageSize: 200 } } }));
  const data = [...first.data];
  for (let page = 2; page <= first.meta.totalPages; page++) {
    const next = await unwrap(api.GET('/api/v1/reports/{key}', { params: { path: { key }, query: { ...filters, page, pageSize: 200 } } }));
    data.push(...next.data);
  }
  return { ...first, data };
}

export function useReportJobs(enabled: boolean) {
  return useQuery({
    queryKey: reportKeys.jobs,
    queryFn: () => unwrap(api.GET('/api/v1/reports/jobs')),
    enabled,
    // Poll while a job is still being produced.
    refetchInterval: (q) => ((q.state.data ?? []).some((j) => j.status === 'QUEUED' || j.status === 'RUNNING') ? 1500 : false),
  });
}

export function useCreateReportJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { reportKey: ReportKey; format: ExportFormat; filters: ReportFilters }) =>
      unwrap(api.POST('/api/v1/reports/jobs', { body: body as Schemas['CreateReportJobDto'] })),
    onSuccess: (job) => {
      qc.setQueryData<ReportJob[]>(reportKeys.jobs, (old) => [job, ...(old ?? []).filter((j) => j.id !== job.id)]);
      void qc.invalidateQueries({ queryKey: reportKeys.jobs });
    },
  });
}

/** Turns an error response of a binary endpoint (JSON inside a Blob) into an ApiError with details. */
async function blobError(result: { error?: unknown; response: Response }): Promise<ApiError> {
  const text = await (result.error as Blob | undefined)?.text?.().catch(() => undefined);
  let body: { code?: string; message?: string; details?: unknown; requestId?: string } | undefined;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }
  return new ApiError({
    statusCode: result.response.status,
    code: body?.code ?? `HTTP_${result.response.status}`,
    message: body?.message ?? result.response.statusText,
    details: body?.details,
    requestId: body?.requestId,
  });
}

/** Direct download (small reports). Throws REPORT_TOO_LARGE when a background job is needed. */
export async function exportReport(key: ReportKey, format: ExportFormat, filters: ReportFilters): Promise<{ blob: Blob; response: Response }> {
  const result = await api.GET('/api/v1/reports/{key}/export', {
    params: { path: { key }, query: { ...filters, format } },
    parseAs: 'blob',
  });
  if (!result.response.ok) throw await blobError(result);
  return { blob: result.data as unknown as Blob, response: result.response };
}

export async function downloadReportJob(id: string): Promise<{ blob: Blob; response: Response }> {
  const result = await api.GET('/api/v1/reports/jobs/{id}/download', { params: { path: { id } }, parseAs: 'blob' });
  if (!result.response.ok) throw await blobError(result);
  return { blob: result.data as Blob, response: result.response };
}
