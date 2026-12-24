import type { ShoppingItem, ShoppingOverview } from '@jtrip/shared-types';
import { purchaseItemSchema, shoppingItemSchema, type PurchaseItemInput, type ShoppingItemInput } from '@jtrip/validation';
import { Controller, Delete, Get, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Doc, Id, User, ZBody, type AuthUser } from '../../common/http.js';
import { ShoppingService } from './shopping.service.js';

@ApiTags('Shopping calculator')
@Controller()
export class ShoppingController {
  constructor(private readonly shopping: ShoppingService) {}

  @Get('trips/:id/shopping')
  @Doc('Your shopping list with totals and what is left of the shopping budget', { description: 'The list is private to you.' })
  overview(@User() user: AuthUser, @Id() id: string): Promise<ShoppingOverview> {
    return this.shopping.overview(user, id);
  }

  @Post('trips/:id/shopping')
  @Doc('Add a product (Editor). Discount, tax and final price are computed', { status: 201 })
  create(@User() user: AuthUser, @Id() id: string, @ZBody(shoppingItemSchema) body: ShoppingItemInput): Promise<ShoppingItem> {
    return this.shopping.create(user, id, body);
  }

  @Patch('shopping/:id')
  @Doc('Change a product')
  update(@User() user: AuthUser, @Id() id: string, @ZBody(shoppingItemSchema) body: ShoppingItemInput): Promise<ShoppingItem> {
    return this.shopping.update(user, id, body);
  }

  @Delete('shopping/:id')
  @Doc('Remove a product', { status: 204 })
  remove(@User() user: AuthUser, @Id() id: string): Promise<void> {
    return this.shopping.remove(user, id);
  }

  @Post('shopping/:id/purchase')
  @Doc('Mark as bought: records a personal shopping expense')
  purchase(@User() user: AuthUser, @Id() id: string, @ZBody(purchaseItemSchema) body: PurchaseItemInput): Promise<ShoppingItem> {
    return this.shopping.purchase(user, id, body);
  }
}
