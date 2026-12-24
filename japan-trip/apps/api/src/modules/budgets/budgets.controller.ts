import type { Budget, BudgetOverview } from '@jtrip/shared-types';
import { createBudgetSchema, updateBudgetSchema, type CreateBudgetInput, type UpdateBudgetInput } from '@jtrip/validation';
import { Controller, Delete, Get, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Doc, Id, User, ZBody, type AuthUser } from '../../common/http.js';
import { BudgetsService } from './budgets.service.js';

@ApiTags('Budgets')
@Controller()
export class BudgetsController {
  constructor(private readonly budgets: BudgetsService) {}

  @Get('trips/:id/budgets')
  @Doc('Overall, category, shared and your individual budgets with actual spending', { description: 'The overall budget is the total budget of the trip (PATCH /trips/:id).' })
  overview(@User() user: AuthUser, @Id() id: string): Promise<BudgetOverview> {
    return this.budgets.overview(user, id);
  }

  @Post('trips/:id/budgets')
  @Doc('Plan a budget', { status: 201, description: 'CATEGORY and SHARED need Admin. INDIVIDUAL is always your own and visible only to you.' })
  create(@User() user: AuthUser, @Id() id: string, @ZBody(createBudgetSchema) body: CreateBudgetInput): Promise<Budget> {
    return this.budgets.create(user, id, body);
  }

  @Patch('budgets/:id')
  @Doc('Change a budget')
  update(@User() user: AuthUser, @Id() id: string, @ZBody(updateBudgetSchema) body: UpdateBudgetInput): Promise<Budget> {
    return this.budgets.update(user, id, body);
  }

  @Delete('budgets/:id')
  @Doc('Remove a budget', { status: 204 })
  remove(@User() user: AuthUser, @Id() id: string): Promise<void> {
    return this.budgets.remove(user, id);
  }
}
