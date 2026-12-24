import type { RateQuote, RateRow } from '@jtrip/shared-types';
import { createRateSchema, rateQuery, tripRateSchema, type CreateRateInput, type RateQuery, type TripRateInput } from '@jtrip/validation';
import { Controller, Get, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Doc, Id, User, ZBody, ZQuery, type AuthUser } from '../../common/http.js';
import { CurrencyService } from './currency.service.js';

@ApiTags('Currency')
@Controller()
export class CurrencyController {
  constructor(private readonly currency: CurrencyService) {}

  @Get('currency/rates')
  @Doc('The rate to use for a date', { description: 'Trip rate first, then a rate entered for the trip, then the market rate (European Central Bank).' })
  quote(@User() user: AuthUser, @ZQuery(rateQuery) q: RateQuery): Promise<RateQuote> {
    return this.currency.quote(user, q);
  }

  @Get('currency/rates/history')
  @Doc('Stored rates, newest first')
  history(@User() user: AuthUser, @ZQuery(rateQuery) q: RateQuery): Promise<RateRow[]> {
    return this.currency.history(user, q);
  }

  @Post('currency/rates')
  @Doc('Enter a rate for a date in one trip (Admin)', { status: 201 })
  add(@User() user: AuthUser, @ZBody(createRateSchema) body: CreateRateInput): Promise<RateRow> {
    return this.currency.add(user, body);
  }

  @Put('trips/:id/exchange-rate')
  @Doc('Set, lock or unlock the trip rate (Admin)', { description: 'Expenses that are already saved keep their own rate.' })
  setTripRate(@User() user: AuthUser, @Id() id: string, @ZBody(tripRateSchema) body: TripRateInput) {
    return this.currency.setTripRate(user, id, body);
  }
}
