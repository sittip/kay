// File: frontend/src/pages/reports/report-utils.ts
// Pure helpers of the reports page (tested in report-utils.test.ts).
import type { ExportFormat, ReportCatalogue, ReportFilters } from '@/api/reports';
import type { Locale } from '@/i18n/messages';
import { formatDate, formatDateTime } from '@/lib/date';
import { formatQty } from '@/lib/number';

export type FilterState = Partial<Record<keyof ReportFilters, string | boolean>>;

/** Filters to send: only the report's own filters, without empty values. */
export function cleanFilters(state: FilterState, allowed: readonly string[]): ReportFilters {
  const out: Record<string, string | boolean> = {};
  for (const key of allowed) {
    const value = state[key as keyof ReportFilters];
    if (value === undefined || value === '' || value === false) continue;
    out[key] = typeof value === 'string' ? value.trim() : value;
    if (out[key] === '') delete out[key];
  }
  return out as ReportFilters;
}

export type ExportRoute = 'direct' | 'job' | 'too-large';

/** Direct download for small results, a background job up to the format limit, otherwise refuse. */
export function exportRoute(total: number, format: ExportFormat, limits: ReportCatalogue['limits']): ExportRoute {
  const formatMax = format === 'pdf' ? limits.pdfRows : limits.xlsxRows;
  if (total > formatMax) return 'too-large';
  return total > limits.syncRows ? 'job' : 'direct';
}

const REPAIR_REPORT = /^(repair-|frequent-repairs|overdue-repairs)/;

/**
 * Translation key for coded values of known columns (status, type …); null when the column holds free text.
 * `report` disambiguates columns whose codes differ by report (status of a repair, a count or an asset; state of a slot or an assignment).
 */
export function codeLabelKey(column: string, value: string, report = ''): string | null {
  switch (column) {
    case 'status':
      if (REPAIR_REPORT.test(report)) return `repairStatus.${value}`;
      if (report === 'stock-counts') return `countStatus.${value}`;
      return `assetStatus.${value}`;
    case 'asset_status':
      return `assetStatus.${value}`;
    case 'from_status':
    case 'to_status':
      return `repairStatus.${value}`;
    case 'priority':
      return `repairPriority.${value}`;
    case 'problem_type':
      return `problemType.${value}`;
    case 'outcome':
      return `repairOutcome.${value}`;
    case 'overdue':
      return value === 'OVERDUE' ? 'dashboard.kpi.overdue' : null;
    case 'event_type':
      return `assetEvent.${value}`;
    case 'retirement_code':
      return `retirement.${value}`;
    case 'disposal_method':
      return `disposal.${value}`;
    case 'reason_code':
      return `adjustReason.${value}`;
    case 'condition':
    case 'condition_on_issue':
    case 'condition_on_return':
      return `condition.${value}`;
    case 'warranty_state':
      return `warranty.${value}`;
    case 'stock_status':
      return `stock.${value}`;
    case 'transaction_type':
      return `docType.${value}`;
    case 'state':
      return report === 'asset-assignments' ? `reports.assignmentState.${value}` : `reports.slotState.${value}`;
    case 'item_type':
      return `itemType.${value}`;
    default:
      return null;
  }
}

/** Display text of a report cell. `label` translates a key and returns null when there is no translation. */
export function cellText(column: string, type: string, value: unknown, locale: Locale, label: (key: string) => string | null, report = ''): string {
  if (value === null || value === undefined || value === '') return '';
  switch (type) {
    case 'qty':
      return formatQty(value as string, locale);
    case 'int':
      return Number(value).toLocaleString(locale === 'th' ? 'th-TH' : 'en-US');
    case 'percent':
      return `${Number(value).toLocaleString(locale === 'th' ? 'th-TH' : 'en-US', { maximumFractionDigits: 2 })}%`;
    case 'date':
      return formatDate(value as string, locale);
    case 'datetime':
      return formatDateTime(value as string, locale);
    default: {
      const key = codeLabelKey(column, String(value), report);
      return (key && label(key)) ?? String(value);
    }
  }
}

export const isNumericType = (type: string): boolean => ['qty', 'int', 'percent'].includes(type);

/** Next `sort` value when a column header is clicked: ascending, then descending, then the report's default order. */
export function nextSort(current: string | undefined, column: string): string | undefined {
  if (current === column) return `-${column}`;
  if (current === `-${column}`) return undefined;
  return column;
}

/** Human file size. */
export function fileSize(bytes: number | null | undefined): string {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
