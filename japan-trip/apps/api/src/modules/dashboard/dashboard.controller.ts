import type { Dashboard } from '@jtrip/shared-types';
import { filterQuery, type FilterQuery } from '@jtrip/validation';
import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Doc, Id, User, ZQuery, type AuthUser } from '../../common/http.js';
import { DashboardService } from './dashboard.service.js';

@ApiTags('Dashboard')
@Controller('trips/:id/dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get()
  @Doc('Summary cards and chart data', { description: 'Filters apply to expenses. Cash and outstanding repayments are current balances.' })
  get(@User() user: AuthUser, @Id() id: string, @ZQuery(filterQuery) q: FilterQuery): Promise<Dashboard> {
    return this.dashboard.get(user, id, q);
  }
}
