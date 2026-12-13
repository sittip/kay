// File: frontend/src/pages/reports/ReportsPage.tsx
// The standard reports (inventory, assets, repairs): pick a report, set its filters, preview it (paged,
// with totals over every matching row, sortable by any column), download it as Excel, CSV or PDF, or print it
// (a print-only view of every row, up to PRINT_MAX_ROWS). Small results download at once; larger ones become
// background jobs listed under "My exports", which refresh until the file is ready.
import { ArrowDown, ArrowUp, ArrowUpDown, Download, FileSpreadsheet, FileText, Loader2, Printer, RefreshCw, Sheet } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'react-router';
import { ASSET_STATUSES } from '@/api/assets';
import { isApiError } from '@/api/client';
import { useAllDepartments, useCategories, useProduct, useSuppliers } from '@/api/catalog';
import { useLots } from '@/api/lots';
import {
  downloadReportJob,
  exportReport,
  fetchAllReportRows,
  useCreateReportJob,
  useReport,
  useReportCatalogue,
  useReportJobs,
  type ExportFormat,
  type ReportInfo,
  type ReportJob,
  type ReportKey,
  type ReportResult,
  useReportEmployees,
} from '@/api/reports';
import { REPAIR_PRIORITIES, REPAIR_PROBLEM_TYPES, REPAIR_STATUSES, useTechnicians } from '@/api/repairs';
import { useAuth } from '@/auth/AuthProvider';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, PageHeader, Skeleton, Spinner } from '@/components/ui/feedback';
import { Checkbox, Input, Select } from '@/components/ui/input';
import { FormField } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Pager } from '@/components/data-table/DataTable';
import { useI18n } from '@/i18n/I18nProvider';
import { MESSAGES, type MessageKey } from '@/i18n/messages';
import { formatDateTime } from '@/lib/date';
import { fileNameFrom, saveBlob } from '@/lib/download';
import { describeError } from '@/lib/errors';
import { cn } from '@/lib/utils';
import { ProductPicker, toProductLite, WarehouseSelect } from '@/pages/stock/StockComponents';
import { cellText, cleanFilters, exportRoute, fileSize, isNumericType, nextSort, type FilterState } from './report-utils';

const PAGE_SIZE = 50;
/** Print renders every row in the page; beyond this the PDF export is the way to print. */
const PRINT_MAX_ROWS = 1000;
const ITEM_TYPES = ['IT_EQUIPMENT', 'ELECTRONIC_EQUIPMENT', 'SPARE_PART', 'OFFICE_SUPPLY', 'CONSUMABLE', 'TOOL_EQUIPMENT', 'GENERAL_ASSET'];
const TX_TYPES = ['STOCK_IN', 'STOCK_OUT', 'TRANSFER', 'RETURN', 'ADJUSTMENT', 'COUNT_ADJUSTMENT', 'REVERSAL'];
const COUNT_STATUSES = ['DRAFT', 'IN_PROGRESS', 'COMPLETED', 'POSTED', 'CANCELLED'];
const REPORT_GROUPS = ['INVENTORY', 'ASSET', 'REPAIR', 'SYSTEM'] as const;

function useDebounced<T>(value: T, ms = 350): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

function EnumSelect({ id, label, value, onChange, options, prefix }: { id: string; label: string; value: string; onChange: (v: string) => void; options: string[]; prefix: string }) {
  const { t } = useI18n();
  return (
    <FormField id={id} label={label}>
      <Select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t('common.all')}</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {t(`${prefix}${o}` as MessageKey)}
          </option>
        ))}
      </Select>
    </FormField>
  );
}

/** Lot picker (Phase 6): lots of the chosen warehouse (or every warehouse in scope), narrowed by a lot no. / SKU search. */
function LotFilter({ value, warehouseId, onChange }: { value: string; warehouseId: string; onChange: (v: string) => void }) {
  const { t, pick } = useI18n();
  const [search, setSearch] = useState('');
  const term = useDebounced(search.trim());
  const lots = useLots({ page: 1, pageSize: 100, ...(warehouseId ? { warehouseId } : {}), ...(term ? { search: term } : {}) });
  const options = lots.data?.data ?? [];
  return (
    <FormField id="f-lot" label={t('reports.filter.lot')} className="sm:col-span-2">
      <div className="flex gap-2">
        <Input
          id="f-lot-search"
          type="search"
          className="w-28 shrink-0"
          aria-label={t('reports.filter.lotSearch')}
          placeholder={t('reports.filter.lotSearch')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <Select id="f-lot" value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">{t('common.all')}</option>
          {value && !options.some((l) => l.id === value) && <option value={value}>{t('reports.filter.lotSelected')}</option>}
          {options.map((l) => (
            <option key={l.id} value={l.id}>
              {l.lotNo} · {l.sku} {pick(l.productName, l.productNameTh)} ({l.warehouseCode})
            </option>
          ))}
        </Select>
      </div>
    </FormField>
  );
}

/** Product filter: the stock product picker (search or scan); a product restored from the URL is loaded by id. */
function ProductFilter({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { t } = useI18n();
  const product = useProduct(value);
  const selected = value && product.data?.id === value ? toProductLite(product.data) : null;
  return (
    <FormField id="f-product" label={t('reports.filter.product')} className="sm:col-span-2">
      {value && product.isPending ? (
        <Skeleton className="h-10" />
      ) : (
        <ProductPicker label={t('reports.filter.product')} value={selected} onChange={(p) => onChange(p?.id ?? '')} />
      )}
    </FormField>
  );
}

/** Employee filter (report readers): name / code search, former employees included; the chosen one stays listed. */
function EmployeeFilter({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { t, pick } = useI18n();
  const [search, setSearch] = useState('');
  const term = useDebounced(search.trim());
  const found = useReportEmployees(term ? { search: term } : {});
  const options = found.data ?? [];
  const missing = Boolean(value) && !options.some((e) => e.id === value);
  const chosen = useReportEmployees({ id: value }, missing);
  const list = missing && chosen.data?.[0] ? [chosen.data[0], ...options] : options;
  return (
    <FormField id="f-employee" label={t('reports.filter.employee')} className="sm:col-span-2">
      <div className="flex gap-2">
        <Input
          id="f-employee-search"
          type="search"
          className="w-36 shrink-0"
          aria-label={t('reports.filter.employeeSearch')}
          placeholder={t('reports.filter.employeeSearch')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <Select id="f-employee" value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">{t('common.all')}</option>
          {value && !list.some((e) => e.id === value) && <option value={value}>{t('reports.filter.employeeSelected')}</option>}
          {list.map((e) => (
            <option key={e.id} value={e.id}>
              {e.employeeCode ? `${e.employeeCode} · ` : ''}
              {pick(e.fullName, e.fullNameTh)}
              {e.departmentName ? ` (${pick(e.departmentName, e.departmentNameTh)})` : ''}
              {e.isActive ? '' : ` · ${t('reports.filter.formerEmployee')}`}
            </option>
          ))}
        </Select>
      </div>
    </FormField>
  );
}

function Filters({ report, state, onChange }: { report: ReportInfo; state: FilterState; onChange: (key: string, value: string | boolean) => void }) {
  const { t, pick } = useI18n();
  const { can } = useAuth();
  const has = (k: string) => report.filters.includes(k as never);
  const pickTechnician = has('technicianId') && (can('repair.assign') || can('repair.manage'));
  const technicians = useTechnicians(null, pickTechnician);
  const defaultGroup = report.key === 'asset-status' ? 'WAREHOUSE' : 'PRODUCT';
  const categories = useCategories(false, has('categoryId'));
  const departments = useAllDepartments(false);
  const suppliers = useSuppliers({ page: 1, pageSize: 100, isActive: true, sort: 'code:asc' }, has('supplierId'));
  const str = (k: string) => (state[k as keyof FilterState] as string | undefined) ?? '';
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="report-filters">
      {has('warehouseId') && (
        <FormField id="f-warehouse" label={t('stock.warehouse')}>
          <WarehouseSelect id="f-warehouse" value={str('warehouseId')} onChange={(v) => onChange('warehouseId', v)} allowAll />
        </FormField>
      )}
      {has('dateFrom') && (
        <FormField id="f-from" label={t('reports.filter.dateFrom')}>
          <Input id="f-from" type="date" value={str('dateFrom')} onChange={(e) => onChange('dateFrom', e.target.value)} />
        </FormField>
      )}
      {has('dateTo') && (
        <FormField id="f-to" label={t('reports.filter.dateTo')}>
          <Input id="f-to" type="date" value={str('dateTo')} onChange={(e) => onChange('dateTo', e.target.value)} />
        </FormField>
      )}
      {has('asOfDate') && (
        <FormField id="f-asof" label={t('reports.filter.asOfDate')} hint={t('reports.filter.asOfHint')}>
          <Input id="f-asof" type="date" value={str('asOfDate')} onChange={(e) => onChange('asOfDate', e.target.value)} />
        </FormField>
      )}
      {has('groupBy') && (
        <FormField id="f-group" label={t('reports.filter.groupBy')}>
          <Select id="f-group" value={str('groupBy') || defaultGroup} onChange={(e) => onChange('groupBy', e.target.value)}>
            {['PRODUCT', 'WAREHOUSE', 'CATEGORY'].map((g) => (
              <option key={g} value={g}>
                {t(`reports.groupBy.${g}` as MessageKey)}
              </option>
            ))}
          </Select>
        </FormField>
      )}
      {has('categoryId') && (
        <FormField id="f-category" label={t('reports.filter.category')}>
          <Select id="f-category" value={str('categoryId')} onChange={(e) => onChange('categoryId', e.target.value)}>
            <option value="">{t('common.all')}</option>
            {(categories.data ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.code} · {pick(c.name, c.nameTh)}
              </option>
            ))}
          </Select>
        </FormField>
      )}
      {has('productId') && <ProductFilter value={str('productId')} onChange={(v) => onChange('productId', v)} />}
      {has('employeeId') && can('report.read') && <EmployeeFilter value={str('employeeId')} onChange={(v) => onChange('employeeId', v)} />}
      {has('lotId') && <LotFilter value={str('lotId')} warehouseId={str('warehouseId')} onChange={(v) => onChange('lotId', v)} />}
      {has('itemType') && <EnumSelect id="f-itemtype" label={t('reports.filter.itemType')} value={str('itemType')} onChange={(v) => onChange('itemType', v)} options={ITEM_TYPES} prefix="itemType." />}
      {has('supplierId') && (
        <FormField id="f-supplier" label={t('reports.filter.supplier')}>
          <Select id="f-supplier" value={str('supplierId')} onChange={(e) => onChange('supplierId', e.target.value)}>
            <option value="">{t('common.all')}</option>
            {(suppliers.data?.data ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                {s.code} · {s.name}
              </option>
            ))}
          </Select>
        </FormField>
      )}
      {has('departmentId') && (
        <FormField id="f-department" label={t('reports.filter.department')}>
          <Select id="f-department" value={str('departmentId')} onChange={(e) => onChange('departmentId', e.target.value)}>
            <option value="">{t('common.all')}</option>
            {(departments.data ?? []).map((d) => (
              <option key={d.id} value={d.id}>
                {d.code} · {pick(d.name, d.nameTh)}
              </option>
            ))}
          </Select>
        </FormField>
      )}
      {has('transactionType') && (
        <EnumSelect id="f-txtype" label={t('reports.filter.transactionType')} value={str('transactionType')} onChange={(v) => onChange('transactionType', v)} options={TX_TYPES} prefix="docType." />
      )}
      {has('assetStatus') && (
        <EnumSelect id="f-assetstatus" label={t('reports.filter.assetStatus')} value={str('assetStatus')} onChange={(v) => onChange('assetStatus', v)} options={ASSET_STATUSES} prefix="assetStatus." />
      )}
      {has('warrantyState') && (
        <EnumSelect id="f-warranty" label={t('reports.filter.warranty')} value={str('warrantyState')} onChange={(v) => onChange('warrantyState', v)} options={['ACTIVE', 'EXPIRING', 'EXPIRED', 'NONE']} prefix="warranty." />
      )}
      {has('stockStatus') && (
        <EnumSelect id="f-stockstatus" label={t('reports.filter.stockStatus')} value={str('stockStatus')} onChange={(v) => onChange('stockStatus', v)} options={['LOW_STOCK', 'OUT_OF_STOCK']} prefix="stock." />
      )}
      {has('slotState') && (
        <EnumSelect id="f-slotstate" label={t('reports.filter.slotState')} value={str('slotState')} onChange={(v) => onChange('slotState', v)} options={['EMPTY', 'IN_USE', 'FULL']} prefix="reports.slotState." />
      )}
      {has('countStatus') && (
        <EnumSelect id="f-countstatus" label={t('reports.filter.countStatus')} value={str('countStatus')} onChange={(v) => onChange('countStatus', v)} options={COUNT_STATUSES} prefix="countStatus." />
      )}
      {has('repairStatus') && (
        <EnumSelect id="f-repairstatus" label={t('reports.filter.repairStatus')} value={str('repairStatus')} onChange={(v) => onChange('repairStatus', v)} options={REPAIR_STATUSES} prefix="repairStatus." />
      )}
      {has('priority') && (
        <EnumSelect id="f-priority" label={t('reports.filter.priority')} value={str('priority')} onChange={(v) => onChange('priority', v)} options={REPAIR_PRIORITIES} prefix="repairPriority." />
      )}
      {has('problemType') && (
        <EnumSelect id="f-problem" label={t('reports.filter.problemType')} value={str('problemType')} onChange={(v) => onChange('problemType', v)} options={REPAIR_PROBLEM_TYPES} prefix="problemType." />
      )}
      {pickTechnician && (
        <FormField id="f-technician" label={t('reports.filter.technician')}>
          <Select id="f-technician" value={str('technicianId')} onChange={(e) => onChange('technicianId', e.target.value)}>
            <option value="">{t('common.all')}</option>
            {(technicians.data ?? []).map((u) => (
              <option key={u.id} value={u.id}>
                {u.employeeCode ? `${u.employeeCode} · ` : ''}
                {u.fullName}
              </option>
            ))}
          </Select>
        </FormField>
      )}
      {has('search') && (
        <FormField id="f-search" label={t('common.search')}>
          <Input id="f-search" type="search" value={str('search')} placeholder={t('reports.filter.searchPlaceholder')} onChange={(e) => onChange('search', e.target.value)} />
        </FormField>
      )}
      {has('outstandingOnly') && (
        <label className="flex items-center gap-2 self-end pb-2 text-sm">
          <Checkbox checked={state.outstandingOnly === true} onChange={(e) => onChange('outstandingOnly', e.target.checked)} />
          {t('reports.filter.outstandingOnly')}
        </label>
      )}
      {has('activeOnly') && (
        <label className="flex items-center gap-2 self-end pb-2 text-sm">
          <Checkbox checked={state.activeOnly === true} onChange={(e) => onChange('activeOnly', e.target.checked)} />
          {t('reports.filter.activeOnly')}
        </label>
      )}
    </div>
  );
}

/** Print-only copy of the whole report (title, filters, every row, totals); hidden on screen, shown alone when printing. */
function PrintView({ result, reportKey, printedAt }: { result: ReportResult; reportKey: string; printedAt: Date }) {
  const { t, locale, pick } = useI18n();
  const { me } = useAuth();
  const label = (key: string) => (MESSAGES[locale] as Record<string, string>)[key] ?? null;
  return createPortal(
    <div id="report-print" data-testid="report-print">
      <h1>{result.title}</h1>
      <p className="report-print-meta">
        {t('reports.printedAt', { at: formatDateTime(printedAt.toISOString(), locale), by: me ? pick(me.fullName, me.fullNameTh) : '' })}
        {' · '}
        {t('reports.printRows', { n: result.meta.total.toLocaleString() })}
      </p>
      {result.filterLines.length > 0 && <p className="report-print-meta">{result.filterLines.join(' · ')}</p>}
      <table>
        <thead>
          <tr>
            {result.columns.map((c) => (
              <th key={c.key} className={isNumericType(c.type) ? 'num' : undefined}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {result.data.map((row, i) => (
            <tr key={i}>
              {result.columns.map((c) => (
                <td key={c.key} className={isNumericType(c.type) ? 'num' : undefined}>
                  {cellText(c.key, c.type, row[c.key], locale, label, reportKey)}
                </td>
              ))}
            </tr>
          ))}
          {result.totals && result.data.length > 0 && (
            <tr className="total">
              {result.columns.map((c, i) => (
                <td key={c.key} className={isNumericType(c.type) ? 'num' : undefined}>
                  {i === 0 ? t('reports.totalAll') : c.total ? cellText(c.key, c.type, result.totals?.[c.key], locale, label, reportKey) : ''}
                </td>
              ))}
            </tr>
          )}
        </tbody>
      </table>
    </div>,
    document.body,
  );
}

function JobStatusBadge({ job }: { job: ReportJob }) {
  const { t } = useI18n();
  const variant = job.status === 'DONE' ? 'success' : job.status === 'FAILED' ? 'destructive' : 'muted';
  return (
    <Badge variant={variant}>
      {(job.status === 'QUEUED' || job.status === 'RUNNING') && <Loader2 className="size-3 animate-spin" aria-hidden />}
      {t(`reports.jobStatus.${job.status}` as MessageKey)}
    </Badge>
  );
}

function MyExports({ enabled }: { enabled: boolean }) {
  const { t, locale } = useI18n();
  const jobs = useReportJobs(enabled);
  const [error, setError] = useState<string | null>(null);
  if (!enabled) return null;
  const download = async (job: ReportJob) => {
    setError(null);
    try {
      const { blob, response } = await downloadReportJob(job.id);
      saveBlob(blob, fileNameFrom(response.headers.get('Content-Disposition'), job.fileName ?? `${job.reportKey}.${job.format}`));
    } catch (err) {
      setError(describeError(err, t));
    }
  };
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-2">
        <div>
          <CardTitle>{t('reports.myExports')}</CardTitle>
          <CardDescription>{t('reports.myExportsHint')}</CardDescription>
        </div>
        <Button variant="ghost" size="icon" aria-label={t('reports.refresh')} onClick={() => void jobs.refetch()}>
          <RefreshCw className="size-4" />
        </Button>
      </CardHeader>
      <CardContent className="space-y-2">
        {error && <Alert variant="error">{error}</Alert>}
        {jobs.isLoading ? (
          <Skeleton className="h-16" />
        ) : !jobs.data?.length ? (
          <p className="text-sm text-muted-foreground">{t('reports.noExports')}</p>
        ) : (
          <ul className="divide-y text-sm" data-testid="report-jobs">
            {jobs.data.map((job) => (
              <li key={job.id} className="flex items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <p className="truncate font-medium">
                    {job.title} · {job.format.toUpperCase()}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {formatDateTime(job.createdAt, locale)}
                    {job.rowCount !== null && ` · ${t('reports.rowsN', { n: job.rowCount.toLocaleString() })}`}
                    {job.fileSize ? ` · ${fileSize(job.fileSize)}` : ''}
                    {job.errorMessage ? ` · ${job.errorMessage}` : ''}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <JobStatusBadge job={job} />
                  {job.status === 'DONE' && (
                    <Button variant="outline" size="icon" aria-label={t('reports.downloadFile', { name: job.fileName ?? '' })} onClick={() => void download(job)}>
                      <Download className="size-4" />
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export function ReportsPage() {
  const { t, locale } = useI18n();
  const [params, setParams] = useSearchParams();
  const catalogue = useReportCatalogue();
  const reports = useMemo(() => catalogue.data?.reports ?? [], [catalogue.data]);
  const selectedKey = (params.get('r') ?? reports[0]?.key) as ReportKey | undefined;
  const report = reports.find((r) => r.key === selectedKey) ?? reports[0];
  const [state, setState] = useState<FilterState>({});
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<{ variant: 'info' | 'error' | 'warning'; text: string } | null>(null);
  const [busy, setBusy] = useState<ExportFormat | 'print' | null>(null);
  const [printJob, setPrintJob] = useState<{ result: ReportResult; reportKey: string; printedAt: Date } | null>(null);
  // Once the print view is in the DOM: show it alone (body class + print CSS) and open the dialog.
  useEffect(() => {
    if (!printJob) return;
    document.body.classList.add('printing-report');
    const done = () => document.body.classList.remove('printing-report');
    window.addEventListener('afterprint', done, { once: true });
    window.print();
    return () => {
      window.removeEventListener('afterprint', done);
      done();
    };
  }, [printJob]);
  const createJob = useCreateReportJob();
  const canExport = !!report?.canExport;

  const debouncedSearch = useDebounced(state.search as string | undefined);
  const filters = useMemo(
    () => (report ? { ...cleanFilters({ ...state, search: debouncedSearch }, report.filters), ...(sort ? { sort } : {}) } : {}),
    [report, state, debouncedSearch, sort],
  );
  const invalidRange = !!(filters.dateFrom && filters.dateTo && filters.dateFrom > filters.dateTo);
  const result = useReport(report?.key, { ...filters, page, pageSize: PAGE_SIZE }, !invalidRange);

  const select = (key: string) => {
    setParams({ r: key }, { replace: true });
    setState({});
    setSort(undefined);
    setPage(1);
    setNotice(null);
    setPrintJob(null);
  };
  const change = (key: string, value: string | boolean) => {
    setState((s) => ({ ...s, [key]: value }));
    // Grouping changes the columns, so a sort on the old ones would be refused.
    if (key === 'groupBy') setSort(undefined);
    setPage(1);
  };
  const sortBy = (column: string) => {
    setSort((s) => nextSort(s, column));
    setPage(1);
  };
  const label = (key: string) => (MESSAGES[locale] as Record<string, string>)[key] ?? null;

  const startJob = async (format: ExportFormat) => {
    const job = await createJob.mutateAsync({ reportKey: report!.key, format, filters });
    setNotice({ variant: 'info', text: t('reports.jobStarted', { title: job.title }) });
  };

  /** Print: load every row (up to PRINT_MAX_ROWS) into the print-only view, then open the browser's print dialog. */
  const print = async () => {
    if (!report) return;
    setNotice(null);
    const total = result.data?.meta.total ?? 0;
    if (total > PRINT_MAX_ROWS) {
      setNotice({ variant: 'warning', text: t('reports.printTooLarge', { count: total.toLocaleString(), max: PRINT_MAX_ROWS.toLocaleString() }) });
      return;
    }
    setBusy('print');
    try {
      const all = await fetchAllReportRows(report.key, filters);
      setPrintJob({ result: all, reportKey: report.key, printedAt: new Date() });
    } catch (err) {
      setNotice({ variant: 'error', text: describeError(err, t) });
    } finally {
      setBusy(null);
    }
  };

  const download = async (format: ExportFormat) => {
    if (!report || !catalogue.data) return;
    setNotice(null);
    setBusy(format);
    try {
      const total = result.data?.meta.total ?? 0;
      const route = exportRoute(total, format, catalogue.data.limits);
      if (route === 'too-large') {
        const limit = format === 'pdf' ? catalogue.data.limits.pdfRows : catalogue.data.limits.xlsxRows;
        setNotice({ variant: 'warning', text: t('reports.tooLarge', { count: total.toLocaleString(), limit: limit.toLocaleString() }) });
      } else if (route === 'job') {
        await startJob(format);
      } else {
        try {
          const { blob, response } = await exportReport(report.key, format, filters);
          saveBlob(blob, fileNameFrom(response.headers.get('Content-Disposition'), `${report.key}.${format}`));
        } catch (err) {
          // The data may have grown since the preview: fall back to a background job.
          if (isApiError(err, 'REPORT_TOO_LARGE') && (err.details as { async?: boolean } | undefined)?.async) await startJob(format);
          else throw err;
        }
      }
    } catch (err) {
      setNotice({ variant: 'error', text: describeError(err, t) });
    } finally {
      setBusy(null);
    }
  };

  if (catalogue.isLoading) return <Spinner label={t('common.loading')} />;
  if (catalogue.error || !report) return <Alert variant="error">{describeError(catalogue.error, t)}</Alert>;

  const data = result.data;
  const columns = data?.key === report.key ? data.columns : report.columns;

  return (
    <>
      <PageHeader title={t('reports.title')} description={t('reports.subtitle')} />
      {printJob && <PrintView result={printJob.result} reportKey={printJob.reportKey} printedAt={printJob.printedAt} />}
      <div className="grid gap-4 xl:grid-cols-[16rem_minmax(0,1fr)]">
        <div className="space-y-4">
          <nav aria-label={t('reports.list')}>
            <div className="space-y-4" data-testid="report-list">
              {REPORT_GROUPS.map((group) => {
                const items = reports.filter((r) => r.group === group);
                if (!items.length) return null;
                return (
                  <section key={group} aria-labelledby={`report-group-${group}`}>
                    <h2 id={`report-group-${group}`} className="mb-1 px-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      {t(`reports.group.${group}` as MessageKey)}
                    </h2>
                    <ul className="space-y-1" data-testid={`report-group-${group}`}>
                      {items.map((r) => (
                        <li key={r.key}>
                          <button
                            type="button"
                            onClick={() => select(r.key)}
                            aria-current={r.key === report.key ? 'page' : undefined}
                            className={cn(
                              'w-full rounded-md px-3 py-2 text-left text-sm transition-colors',
                              r.key === report.key ? 'bg-navy-700 font-medium text-white' : 'text-foreground hover:bg-muted',
                            )}
                          >
                            {r.title}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                );
              })}
            </div>
          </nav>
          <MyExports enabled={canExport} />
        </div>

        <div className="min-w-0 space-y-4">
          <Card>
            <CardHeader className="gap-3 md:flex-row md:items-start md:justify-between">
              <div>
                <CardTitle>{report.title}</CardTitle>
                <CardDescription>{report.description}</CardDescription>
              </div>
              {canExport && (
                <div className="flex shrink-0 flex-wrap gap-2">
                  <Button variant="outline" onClick={() => void download('xlsx')} disabled={!!busy || invalidRange || !data}>
                    {busy === 'xlsx' ? <Loader2 className="size-4 animate-spin" /> : <FileSpreadsheet className="size-4" />}
                    {t('reports.excel')}
                  </Button>
                  <Button variant="outline" onClick={() => void download('csv')} disabled={!!busy || invalidRange || !data}>
                    {busy === 'csv' ? <Loader2 className="size-4 animate-spin" /> : <Sheet className="size-4" />}
                    {t('reports.csv')}
                  </Button>
                  <Button variant="outline" onClick={() => void download('pdf')} disabled={!!busy || invalidRange || !data}>
                    {busy === 'pdf' ? <Loader2 className="size-4 animate-spin" /> : <FileText className="size-4" />}
                    {t('reports.pdf')}
                  </Button>
                  <Button variant="outline" onClick={() => void print()} disabled={!!busy || invalidRange || !data}>
                    {busy === 'print' ? <Loader2 className="size-4 animate-spin" /> : <Printer className="size-4" />}
                    {t('reports.print')}
                  </Button>
                </div>
              )}
            </CardHeader>
            <CardContent className="space-y-3">
              <Filters report={report} state={state} onChange={change} />
              {invalidRange && <Alert variant="warning">{t('reports.invalidRange')}</Alert>}
              {notice && <Alert variant={notice.variant}>{notice.text}</Alert>}
            </CardContent>
          </Card>

          <Card>
            {result.error ? (
              <CardContent className="pt-5">
                <Alert variant="error">{describeError(result.error, t)}</Alert>
              </CardContent>
            ) : !data ? (
              <CardContent className="pt-5">
                <Skeleton className="h-64" />
              </CardContent>
            ) : (
              <>
                <div className={cn('overflow-x-auto', result.isFetching && 'opacity-60')}>
                  <Table aria-label={report.title} data-testid="report-table">
                    <TableHeader>
                      <TableRow>
                        {columns.map((c) => {
                          const dir = sort === c.key ? 'ascending' : sort === `-${c.key}` ? 'descending' : undefined;
                          const Icon = dir === 'ascending' ? ArrowUp : dir === 'descending' ? ArrowDown : ArrowUpDown;
                          return (
                            <TableHead key={c.key} aria-sort={dir ?? 'none'} className={cn('whitespace-nowrap', isNumericType(c.type) && 'text-right')}>
                              <button
                                type="button"
                                onClick={() => sortBy(c.key)}
                                title={t('reports.sortHint')}
                                className={cn('inline-flex items-center gap-1 hover:text-foreground', dir && 'text-foreground')}
                              >
                                {c.label}
                                <Icon className={cn('size-3', !dir && 'opacity-40')} aria-hidden />
                              </button>
                            </TableHead>
                          );
                        })}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.data.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={columns.length} className="py-10 text-center text-muted-foreground">
                            {t('reports.empty')}
                          </TableCell>
                        </TableRow>
                      ) : (
                        data.data.map((row, i) => (
                          <TableRow key={i}>
                            {columns.map((c) => (
                              <TableCell key={c.key} className={cn('whitespace-nowrap', isNumericType(c.type) && 'text-right tabular-nums')}>
                                {cellText(c.key, c.type, row[c.key], locale, label, report.key)}
                              </TableCell>
                            ))}
                          </TableRow>
                        ))
                      )}
                      {data.totals && data.data.length > 0 && (
                        <TableRow className="border-t-2 border-navy-700 font-semibold" data-testid="report-totals">
                          {columns.map((c, i) => (
                            <TableCell key={c.key} className={cn('whitespace-nowrap', isNumericType(c.type) && 'text-right tabular-nums')}>
                              {i === 0 ? t('reports.totalAll') : c.total ? cellText(c.key, c.type, data.totals?.[c.key], locale, label, report.key) : ''}
                            </TableCell>
                          ))}
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                </div>
                <Pager page={data.meta.page} totalPages={data.meta.totalPages} total={data.meta.total} onPageChange={setPage} />
              </>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
