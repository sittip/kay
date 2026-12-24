import type { ExpenseDetail, TransportOverview } from '@jtrip/shared-types';
import { createTransportSchema, filterQuery, updateTransportSchema, type CreateTransportInput, type FilterQuery, type UpdateTransportInput } from '@jtrip/validation';
import { Controller, Get, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Doc, Id, User, ZBody, ZQuery, type AuthUser } from '../../common/http.js';
import { TransportService } from './transport.service.js';

@ApiTags('Transportation')
@Controller()
export class TransportController {
  constructor(private readonly transport: TransportService) {}

  @Get('trips/:id/transport')
  @Doc('Transport expenses with totals per mode')
  overview(@User() user: AuthUser, @Id() id: string, @ZQuery(filterQuery) q: FilterQuery): Promise<TransportOverview> {
    return this.transport.overview(user, id, q);
  }

  @Post('trips/:id/transport')
  @Doc('Add a transport expense (Editor)', { status: 201, description: 'Creates the expense and its route in one transaction. The category follows the mode.' })
  create(@User() user: AuthUser, @Id() id: string, @ZBody(createTransportSchema) body: CreateTransportInput): Promise<ExpenseDetail> {
    return this.transport.create(user, id, body);
  }

  @Patch('transport/:id')
  @Doc('Change mode, provider or route')
  update(@User() user: AuthUser, @Id() id: string, @ZBody(updateTransportSchema) body: UpdateTransportInput): Promise<ExpenseDetail> {
    return this.transport.update(user, id, body);
  }
}
