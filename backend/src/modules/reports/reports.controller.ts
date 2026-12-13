// File: backend/src/modules/reports/reports.controller.ts
// Dashboard (/dashboard/*) and reports (/reports/*): catalogue, paged preview, direct export and
// background export jobs.
import { Body, Controller, createParamDecorator, ExecutionContext, Get, HttpCode, Module, Param, Post, Query, Res, StreamableFile } from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser, RequireAnyPermission, RequirePermissions } from '../../common/decorators/auth.decorators';
import { ApiErrorDto } from '../../common/dto/api-error.dto';
import { AppException } from '../../common/errors/app-exception';
import { resolveLocale, type Locale } from '../../common/i18n/locale';
import { UuidParam } from '../../common/pipes/uuid-param';
import { AuditService } from '../../common/audit/audit.service';
import { DashboardService } from './dashboard.service';
import {
  AssetActivityDto,
  AssetStatusCountDto,
  CreateReportJobDto,
  DistributionQueryDto,
  AssetBreakdownDto,
  AssetBreakdownQueryDto,
  DashboardQueryDto,
  DashboardLotBalanceDto,
  DashboardSummaryDto,
  ExportQueryDto,
  LimitQueryDto,
  LowStockListDto,
  MonthlyMovementDto,
  MonthlyQueryDto,
  RecentActivityDto,
  RecentQueryDto,
  RepairDashboardDto,
  RepairDashboardQueryDto,
  ReportCatalogueDto,
  ReportEmployeeDto,
  ReportEmployeeQueryDto,
  ReportJobDto,
  ReportQueryDto,
  ReportResultDto,
  StockDistributionDto,
  TopIssuedDto,
  TopQueryDto,
  WarrantyListDto,
  WarrantyQueryDto,
} from './dto/report.dto';
import { ReportJobsService } from './report-jobs.service';
import { REPORT_KEYS } from './report-definitions';
import { pickFilters, ReportsService } from './reports.service';

const localeOf = (user: AuthUser, acceptLanguage?: string): Locale => resolveLocale(acceptLanguage, user.locale);

/** Accept-Language of the request (optional; not documented as a required header). */
const AcceptLanguage = createParamDecorator((_: unknown, ctx: ExecutionContext): string | undefined => {
  const value = ctx.switchToHttp().getRequest<{ headers: Record<string, string | string[] | undefined> }>().headers['accept-language'];
  return Array.isArray(value) ? value[0] : value;
});

function download(res: Response, buffer: Buffer, fileName: string, mimeType: string, rows?: number): StreamableFile {
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.setHeader('Cache-Control', 'no-store');
  if (rows !== undefined) res.setHeader('X-Report-Rows', String(rows));
  return new StreamableFile(buffer, { type: mimeType, length: buffer.length });
}

@ApiTags('Dashboard')
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ApiErrorDto, description: 'FORBIDDEN / WAREHOUSE_ACCESS_DENIED' })
@Controller('dashboard')
@RequirePermissions('dashboard.read')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get('summary')
  @ApiOperation({ summary: 'KPI cards: inventory (products, quantity, warehouses, low / out of stock, monthly in / out), assets per status, repairs (with repair.read)' })
  @ApiOkResponse({ type: DashboardSummaryDto })
  summary(@CurrentUser() user: AuthUser, @Query() q: DashboardQueryDto): Promise<DashboardSummaryDto> {
    return this.dashboard.summary(user, q.warehouseId);
  }

  @Get('monthly-movement')
  @ApiOperation({ summary: 'Received / issued / returned / other / net per Bangkok month from the ledger (oldest first)' })
  @ApiOkResponse({ type: MonthlyMovementDto, isArray: true })
  monthly(@CurrentUser() user: AuthUser, @Query() q: MonthlyQueryDto): Promise<MonthlyMovementDto[]> {
    return this.dashboard.monthly(user, q.months, q.warehouseId);
  }

  @Get('top-issued')
  @ApiOperation({ summary: 'Most issued products over the last N days (ledger OUT rows of STOCK_OUT)' })
  @ApiOkResponse({ type: TopIssuedDto, isArray: true })
  topIssued(@CurrentUser() user: AuthUser, @Query() q: TopQueryDto): Promise<TopIssuedDto[]> {
    return this.dashboard.topIssued(user, q.days, q.limit, q.warehouseId);
  }

  @Get('asset-status')
  @ApiOperation({ summary: 'Asset count per status (every status, zeros included)' })
  @ApiOkResponse({ type: AssetStatusCountDto, isArray: true })
  assetStatus(@CurrentUser() user: AuthUser, @Query() q: DashboardQueryDto): Promise<AssetStatusCountDto[]> {
    return this.dashboard.assetStatus(user, q.warehouseId);
  }

  @Get('low-stock')
  @ApiOperation({ summary: 'Products at or below minimum stock / out of stock (same rule as the low-stock report)' })
  @ApiOkResponse({ type: LowStockListDto })
  lowStock(@CurrentUser() user: AuthUser, @Query() q: LimitQueryDto, @AcceptLanguage() lang?: string): Promise<LowStockListDto> {
    return this.dashboard.lowStock(user, q.limit, localeOf(user, lang), q.warehouseId);
  }

  @Get('recent-activities')
  @ApiOperation({ summary: 'Latest posted stock documents (optionally of one type: stock in / out / returns / transfers)' })
  @ApiOkResponse({ type: RecentActivityDto, isArray: true })
  recent(@CurrentUser() user: AuthUser, @Query() q: RecentQueryDto, @AcceptLanguage() lang?: string): Promise<RecentActivityDto[]> {
    return this.dashboard.recent(user, q.limit, localeOf(user, lang), q.warehouseId, q.type);
  }

  @Get('stock-distribution')
  @ApiOperation({ summary: 'On-hand quantity per category or per warehouse, largest first (stock by category / warehouse charts)' })
  @ApiOkResponse({ type: StockDistributionDto, isArray: true })
  distribution(@CurrentUser() user: AuthUser, @Query() q: DistributionQueryDto, @AcceptLanguage() lang?: string): Promise<StockDistributionDto[]> {
    return this.dashboard.distribution(user, q.by, q.limit, localeOf(user, lang), q.warehouseId);
  }

  @Get('asset-activities')
  @ApiOperation({ summary: 'Latest asset events of the assets in scope' })
  @ApiOkResponse({ type: AssetActivityDto, isArray: true })
  assetActivities(@CurrentUser() user: AuthUser, @Query() q: LimitQueryDto, @AcceptLanguage() lang?: string): Promise<AssetActivityDto[]> {
    return this.dashboard.assetActivities(user, q.limit, localeOf(user, lang), q.warehouseId);
  }

  @Get('repairs')
  @RequirePermissions('dashboard.read', 'repair.read')
  @ApiOperation({ summary: 'Repair dashboard: KPIs, average repair hours, requests per month / problem type, most repaired assets, latest requests' })
  @ApiOkResponse({ type: RepairDashboardDto })
  repairs(@CurrentUser() user: AuthUser, @Query() q: RepairDashboardQueryDto, @AcceptLanguage() lang?: string): Promise<RepairDashboardDto> {
    return this.dashboard.repairs(user, q.months, q.limit, localeOf(user, lang), q.warehouseId);
  }

  @Get('lot-balances')
  @ApiOperation({ summary: 'Balance by lot: lots with stock in scope, largest quantity first' })
  @ApiOkResponse({ type: DashboardLotBalanceDto, isArray: true })
  lotBalances(@CurrentUser() user: AuthUser, @Query() q: LimitQueryDto, @AcceptLanguage() lang?: string): Promise<DashboardLotBalanceDto[]> {
    return this.dashboard.lotBalances(user, q.limit, localeOf(user, lang), q.warehouseId);
  }

  @Get('asset-breakdown')
  @ApiOperation({ summary: 'Asset counts (not retired / disposed) per product category or per holder department' })
  @ApiOkResponse({ type: AssetBreakdownDto, isArray: true })
  assetBreakdown(@CurrentUser() user: AuthUser, @Query() q: AssetBreakdownQueryDto, @AcceptLanguage() lang?: string): Promise<AssetBreakdownDto[]> {
    return this.dashboard.assetBreakdown(user, q.by, q.limit, localeOf(user, lang), q.warehouseId);
  }

  @Get('warranty-expiring')
  @ApiOperation({ summary: 'Assets whose warranty ends within N days (default asset.warranty_alert_days)' })
  @ApiOkResponse({ type: WarrantyListDto })
  warranty(@CurrentUser() user: AuthUser, @Query() q: WarrantyQueryDto, @AcceptLanguage() lang?: string): Promise<WarrantyListDto> {
    return this.dashboard.warranty(user, q.days, q.limit, localeOf(user, lang), q.warehouseId);
  }
}

const REPORT_PARAM = { name: 'key', enum: REPORT_KEYS };

@ApiTags('Reports')
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ApiErrorDto, description: 'FORBIDDEN / WAREHOUSE_ACCESS_DENIED' })
@Controller('reports')
export class ReportsController {
  constructor(
    private readonly reports: ReportsService,
    private readonly jobs: ReportJobsService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequireAnyPermission('report.read', 'stock.out.self')
  @ApiOperation({ summary: 'Reports I can run, with their filters, columns and export limits' })
  @ApiOkResponse({ type: ReportCatalogueDto })
  catalogue(@CurrentUser() user: AuthUser, @AcceptLanguage() lang?: string): ReportCatalogueDto {
    return this.reports.catalogue(user, localeOf(user, lang));
  }

  @Get('employees')
  @RequirePermissions('report.read')
  @ApiOperation({ summary: 'Employees for the report filter (name, code, department; former employees included)' })
  @ApiOkResponse({ type: ReportEmployeeDto, isArray: true })
  employees(@Query() query: ReportEmployeeQueryDto): Promise<ReportEmployeeDto[]> {
    return this.reports.employees(query);
  }

  @Get('jobs')
  @RequirePermissions('report.export')
  @ApiOperation({ summary: 'My background exports (latest 30, not expired)' })
  @ApiOkResponse({ type: ReportJobDto, isArray: true })
  listJobs(@CurrentUser() user: AuthUser): Promise<ReportJobDto[]> {
    return this.jobs.list(user);
  }

  @Post('jobs')
  @HttpCode(202)
  @RequirePermissions('report.export')
  @ApiOperation({ summary: 'Start a background export (any size up to the format limit); poll GET /reports/jobs/:id' })
  @ApiAcceptedResponse({ type: ReportJobDto })
  @ApiUnprocessableEntityResponse({ type: ApiErrorDto, description: 'REPORT_TOO_LARGE (more rows than the format allows)' })
  createJob(@CurrentUser() user: AuthUser, @Body() dto: CreateReportJobDto, @AcceptLanguage() lang?: string): Promise<ReportJobDto> {
    return this.jobs.create(user, dto, localeOf(user, lang));
  }

  @Get('jobs/:id')
  @RequirePermissions('report.export')
  @ApiOperation({ summary: 'One of my background exports' })
  @ApiOkResponse({ type: ReportJobDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  getJob(@CurrentUser() user: AuthUser, @UuidParam('id') id: string): Promise<ReportJobDto> {
    return this.jobs.get(user, id);
  }

  @Get('jobs/:id/download')
  @RequirePermissions('report.export')
  @ApiOperation({ summary: 'Download the file of a finished export (409 REPORT_JOB_NOT_READY before that)' })
  @ApiProduces('application/pdf', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
  async downloadJob(@CurrentUser() user: AuthUser, @UuidParam('id') id: string, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const file = await this.jobs.download(user, id);
    return download(res, file.buffer, file.fileName, file.mimeType);
  }

  @Get(':key')
  @RequireAnyPermission('report.read', 'stock.out.self')
  @ApiOperation({ summary: 'Run a report: one page of rows, totals over every matching row, and the filters in effect' })
  @ApiParam(REPORT_PARAM)
  @ApiOkResponse({ type: ReportResultDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  preview(
    @CurrentUser() user: AuthUser,
    @Param('key') key: string,
    @Query() query: ReportQueryDto,
    @AcceptLanguage() lang?: string,
  ): Promise<ReportResultDto> {
    return this.reports.preview(user, key, query, localeOf(user, lang));
  }

  @Get(':key/export')
  @RequirePermissions('report.export')
  @ApiOperation({
    summary: 'Download the report as xlsx or pdf (Thai font). More rows than limits.syncRows: 422 REPORT_TOO_LARGE — use POST /reports/jobs',
  })
  @ApiParam(REPORT_PARAM)
  @ApiProduces('application/pdf', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
  @ApiUnprocessableEntityResponse({ type: ApiErrorDto, description: 'REPORT_TOO_LARGE (details.async = true: a background job can export it)' })
  async export(
    @CurrentUser() user: AuthUser,
    @Param('key') key: string,
    @Query() query: ExportQueryDto,
    @Res({ passthrough: true }) res: Response,
    @AcceptLanguage() lang?: string,
  ): Promise<StreamableFile> {
    const locale = localeOf(user, lang);
    const { def, scope } = this.reports.access(user, key, query.warehouseId);
    const filters = pickFilters(def, query);
    this.reports.validateFilters(filters);
    const limit = Math.min(this.reports.limits.syncRows, this.reports.maxRows(query.format));
    let file;
    try {
      file = await this.reports.generate(scope, def, filters, query.format, locale, locale === 'th' ? (user.fullNameTh ?? user.fullName) : user.fullName, limit);
    } catch (err) {
      if (err instanceof AppException && err.code === 'REPORT_TOO_LARGE') {
        const count = (err.details as { count: number }).count;
        const formatMax = this.reports.maxRows(query.format);
        throw new AppException('REPORT_TOO_LARGE', {
          params: { count, limit },
          details: { count, limit, format: query.format, async: count <= formatMax, formatLimit: formatMax },
        });
      }
      throw err;
    }
    this.audit.recordSafely({
      action: 'REPORT.EXPORT',
      entityType: 'reports',
      newValues: { report: def.key, format: query.format, filters, rows: file.rowCount, async: false },
      actorId: user.id,
      actorEmail: user.email,
    });
    return download(res, file.buffer, file.fileName, file.mimeType, file.rowCount);
  }
}

@Module({
  controllers: [DashboardController, ReportsController],
  providers: [DashboardService, ReportsService, ReportJobsService],
  exports: [ReportsService, ReportJobsService],
})
export class ReportsModule {}
