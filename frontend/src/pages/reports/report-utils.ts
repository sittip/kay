// File: frontend/src/pages/reports/report-utils.ts
// Pure helpers of the reports page (tested in report-utils.test.ts).
import type { ExportFormat, ReportCatalogue, ReportFilters } from '@/api/reports';
import type { Locale } from '@/i18n/messages';
import { formatDate, formatDateTime } from '@/lib/date';
import { formatMoney, formatQty } from '@/lib/number';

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

/** Translation key for coded values of known columns (status, type …); null when the column holds free text. */
export function codeLabelKey(column: string, value: string): string | null {
  switch (column) {
    case 'status':
      return `assetStatus.${value}`;
    case 'warranty_state':
      return `warranty.${value}`;
    case 'stock_status':
      return `stock.${value}`;
    case 'transaction_type':
      return `docType.${value}`;
    case 'state':
      return `reports.slotState.${value}`;
    case 'item_type':
      return `itemType.${value}`;
    case 'condition':
      return `condition.${value}`;
    default:
      return null;
  }
}

/** Display text of a report cell. `label` translates a key and returns null when there is no translation. */
export function cellText(column: string, type: string, value: unknown, locale: Locale, label: (key: string) => string | null): string {
  if (value === null || value === undefined || value === '') return '';
  switch (type) {
    case 'qty':
      return formatQty(value as string, locale);
    case 'money':
      return new Intl.NumberFormat(locale === 'th' ? 'th-TH' : 'en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(value));
    case 'cost':
      return formatMoney(value as string, locale);
    case 'int':
      return Number(value).toLocaleString(locale === 'th' ? 'th-TH' : 'en-US');
    case 'percent':
      return `${Number(value).toLocaleString(locale === 'th' ? 'th-TH' : 'en-US', { maximumFractionDigits: 2 })}%`;
    case 'date':
      return formatDate(value as string, locale);
    case 'datetime':
      return formatDateTime(value as string, locale);
    default: {
      const key = codeLabelKey(column, String(value));
      return (key && label(key)) ?? String(value);
    }
  }
}

export const isNumericType = (type: string): boolean => ['qty', 'money', 'cost', 'int', 'percent'].includes(type);

/** Human file size. */
export function fileSize(bytes: number | null | undefined): string {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
