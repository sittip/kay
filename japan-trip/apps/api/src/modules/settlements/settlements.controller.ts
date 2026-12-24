import type { Settlement, SettlementOverview } from '@jtrip/shared-types';
import { createSettlementSchema, settlementQuery, type CreateSettlementInput, type SettlementQuery } from '@jtrip/validation';
import { Controller, Get, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Doc, Id, User, ZBody, ZQuery, type AuthUser } from '../../common/http.js';
import { SettlementsService } from './settlements.service.js';

@ApiTags('Settlements')
@Controller()
export class SettlementsController {
  constructor(private readonly settlements: SettlementsService) {}

  @Get('trips/:id/settlements')
  @Doc('Balances, suggested payments and repayment history', { description: 'Net = paid − share + repaid − received. The status filter applies to the history.' })
  overview(@User() user: AuthUser, @Id() id: string, @ZQuery(settlementQuery) q: SettlementQuery): Promise<SettlementOverview> {
    return this.settlements.overview(user, id, q);
  }

  @Post('trips/:id/settlements')
  @Doc('Record a full or partial repayment', { status: 201, description: 'Recorded by the receiver or an admin it counts at once; recorded by the payer it waits for confirmation. It is never a travel expense.' })
  create(@User() user: AuthUser, @Id() id: string, @ZBody(createSettlementSchema) body: CreateSettlementInput): Promise<Settlement> {
    return this.settlements.create(user, id, body);
  }

  @Post('settlements/:id/confirm')
  @Doc('Confirm that the money arrived (receiver or Admin)')
  confirm(@User() user: AuthUser, @Id() id: string): Promise<Settlement> {
    return this.settlements.confirm(user, id);
  }

  @Post('settlements/:id/cancel')
  @Doc('Cancel a repayment that is still pending')
  cancel(@User() user: AuthUser, @Id() id: string): Promise<Settlement> {
    return this.settlements.cancel(user, id);
  }
}
