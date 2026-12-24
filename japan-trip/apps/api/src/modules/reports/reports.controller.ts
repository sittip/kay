import { REPORT_TYPES, type Report, type ReportType } from '@jtrip/shared-types';
import { exportQuery, filterQuery, type ExportQuery, type FilterQuery } from '@jtrip/validation';
import { Controller, Get, Param, ParseEnumPipe, Res } from '@nestjs/common';
import { ApiParam, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { sendDownload } from '../../common/files.js';
import { Doc, Id, PerMinute, User, ZQuery, type AuthUser } from '../../common/http.js';
import { ReportsService } from './reports.service.js';

const Type = () => Param('type', new ParseEnumPipe(Object.fromEntries(REPORT_TYPES.map((t) => [t, t]))));

@ApiTags('Reports')
@Controller('trips/:id/reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get(':type')
  @ApiParam({ name: 'type', enum: REPORT_TYPES })
  @Doc('A report as columns, rows and totals', { description: 'summary, daily, categories, members, shared, budget, settlements, cash-flow or currency.' })
  get(@User() user: AuthUser, @Id() id: string, @Type() type: ReportType, @ZQuery(filterQuery) q: FilterQuery): Promise<Report> {
    return this.reports.get(user, id, type, q);
  }

  @Get(':type/export')
  @PerMinute(30)
  @ApiParam({ name: 'type', enum: REPORT_TYPES })
  @Doc('Download a report as PDF, XLSX or CSV', { returns: 'File bytes' })
  async export(@User() user: AuthUser, @Id() id: string, @Type() type: ReportType, @ZQuery(exportQuery) q: ExportQuery, @Res() res: Response): Promise<void> {
    const f = await this.reports.export(user, id, type, q);
    sendDownload(res, f.data, f.mime, f.name);
  }
}
