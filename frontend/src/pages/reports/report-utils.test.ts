// File: frontend/src/pages/reports/report-utils.test.ts
import { describe, expect, it } from 'vitest';
import { cellText, cleanFilters, codeLabelKey, exportRoute, fileSize, isNumericType, nextSort } from './report-utils';

const limits = { syncRows: 5000, pdfRows: 10000, xlsxRows: 200000 };
const labels: Record<string, string> = { 'assetStatus.ASSIGNED': 'มอบให้พนักงาน', 'docType.STOCK_IN': 'รับเข้า' };
const label = (k: string) => labels[k] ?? null;

describe('cleanFilters', () => {
  it('keeps only the report filters that have a value, trimmed', () => {
    expect(
      cleanFilters({ warehouseId: 'w1', search: '  ink ', dateFrom: '', outstandingOnly: false, categoryId: 'c1' }, ['warehouseId', 'search', 'dateFrom', 'outstandingOnly']),
    ).toEqual({ warehouseId: 'w1', search: 'ink' });
    expect(cleanFilters({ search: '   ', outstandingOnly: true }, ['search', 'outstandingOnly'])).toEqual({ outstandingOnly: true });
  });
});

describe('exportRoute', () => {
  it('downloads small results directly, queues larger ones, refuses over the format limit', () => {
    expect(exportRoute(0, 'xlsx', limits)).toBe('direct');
    expect(exportRoute(5000, 'pdf', limits)).toBe('direct');
    expect(exportRoute(5001, 'xlsx', limits)).toBe('job');
    expect(exportRoute(10000, 'pdf', limits)).toBe('job');
    expect(exportRoute(10001, 'pdf', limits)).toBe('too-large');
    expect(exportRoute(10001, 'xlsx', limits)).toBe('job');
    expect(exportRoute(200001, 'xlsx', limits)).toBe('too-large');
    expect(exportRoute(5001, 'csv', limits)).toBe('job'); // CSV shares the Excel row limit
    expect(exportRoute(200001, 'csv', limits)).toBe('too-large');
  });
});

describe('cellText', () => {
  it('formats numbers by column type', () => {
    expect(cellText('qty', 'qty', '1500.5000', 'en', label)).toBe('1,500.5');
    expect(cellText('n', 'int', 12345, 'en', label)).toBe('12,345');
    expect(cellText('share', 'percent', '12.3456', 'en', label)).toBe('12.35%');
    expect(isNumericType('int')).toBe(true);
    expect(isNumericType('code')).toBe(false);
  });

  it('translates coded columns and falls back to the raw code', () => {
    expect(codeLabelKey('status', 'ASSIGNED')).toBe('assetStatus.ASSIGNED');
    expect(codeLabelKey('product_name', 'x')).toBeNull();
    expect(cellText('status', 'code', 'ASSIGNED', 'th', label)).toBe('มอบให้พนักงาน');
    expect(cellText('transaction_type', 'code', 'STOCK_IN', 'th', label)).toBe('รับเข้า');
    expect(cellText('status', 'code', 'UNKNOWN', 'th', label)).toBe('UNKNOWN');
    expect(cellText('sku', 'code', 'SKU-1', 'th', label)).toBe('SKU-1');
  });

  it('reads codes by report where the same column means different things', () => {
    expect(codeLabelKey('status', 'COMPLETED', 'repair-requests')).toBe('repairStatus.COMPLETED');
    expect(codeLabelKey('status', 'POSTED', 'stock-counts')).toBe('countStatus.POSTED');
    expect(codeLabelKey('status', 'RETIRED', 'asset-disposals')).toBe('assetStatus.RETIRED');
    expect(codeLabelKey('asset_status', 'IN_STOCK', 'frequent-repairs')).toBe('assetStatus.IN_STOCK');
    expect(codeLabelKey('state', 'OVERDUE', 'asset-assignments')).toBe('reports.assignmentState.OVERDUE');
    expect(codeLabelKey('state', 'FULL', 'slots')).toBe('reports.slotState.FULL');
    expect(codeLabelKey('overdue', 'OVERDUE', 'repair-requests')).toBe('dashboard.kpi.overdue');
    expect(codeLabelKey('priority', 'URGENT')).toBe('repairPriority.URGENT');
    expect(codeLabelKey('reason_code', 'OTHER')).toBe('adjustReason.OTHER');
  });

  it('shows empty cells as blank', () => {
    expect(cellText('qty', 'qty', null, 'th', label)).toBe('');
    expect(cellText('note', 'text', '', 'th', label)).toBe('');
  });
});

describe('nextSort', () => {
  it('cycles ascending, descending, default', () => {
    expect(nextSort(undefined, 'qty')).toBe('qty');
    expect(nextSort('qty', 'qty')).toBe('-qty');
    expect(nextSort('-qty', 'qty')).toBeUndefined();
    expect(nextSort('-qty', 'sku')).toBe('sku');
  });
});

describe('fileSize', () => {
  it('uses B, KB and MB', () => {
    expect(fileSize(null)).toBe('');
    expect(fileSize(512)).toBe('512 B');
    expect(fileSize(4096)).toBe('4 KB');
    expect(fileSize(4.6 * 1024 * 1024)).toBe('4.6 MB');
  });
});
