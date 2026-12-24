import type { PaymentMethod } from '@jtrip/shared-types';
import { paymentMethodSchema, type PaymentMethodInput } from '@jtrip/validation';
import { Controller, Delete, Get, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Doc, Id, User, ZBody, type AuthUser } from '../../common/http.js';
import { PaymentMethodsService } from './payment-methods.service.js';

@ApiTags('Payment methods')
@Controller('trips/:id/payment-methods')
export class PaymentMethodsController {
  constructor(private readonly service: PaymentMethodsService) {}

  @Get()
  @Doc('Defaults and the ones this trip added')
  list(@User() user: AuthUser, @Id() id: string): Promise<PaymentMethod[]> {
    return this.service.list(user, id);
  }

  @Post()
  @Doc('Add one to the trip (Admin)', { status: 201 })
  create(@User() user: AuthUser, @Id() id: string, @ZBody(paymentMethodSchema) body: PaymentMethodInput): Promise<PaymentMethod> {
    return this.service.create(user, id, body);
  }

  @Patch(':itemId')
  @Doc('Rename one this trip added (Admin)')
  update(@User() user: AuthUser, @Id() id: string, @Id('itemId') itemId: string, @ZBody(paymentMethodSchema) body: PaymentMethodInput): Promise<PaymentMethod> {
    return this.service.update(user, id, itemId, body);
  }

  @Delete(':itemId')
  @Doc('Remove one this trip added (Admin)', { status: 204 })
  remove(@User() user: AuthUser, @Id() id: string, @Id('itemId') itemId: string): Promise<void> {
    return this.service.remove(user, id, itemId);
  }
}
