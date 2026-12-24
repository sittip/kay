import type { Category } from '@jtrip/shared-types';
import { categorySchema, type CategoryInput } from '@jtrip/validation';
import { Controller, Delete, Get, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Doc, Id, User, ZBody, type AuthUser } from '../../common/http.js';
import { CategoriesService } from './categories.service.js';

@ApiTags('Categories')
@Controller('trips/:id/categories')
export class CategoriesController {
  constructor(private readonly service: CategoriesService) {}

  @Get()
  @Doc('Defaults and the ones this trip added')
  list(@User() user: AuthUser, @Id() id: string): Promise<Category[]> {
    return this.service.list(user, id);
  }

  @Post()
  @Doc('Add one to the trip (Admin)', { status: 201 })
  create(@User() user: AuthUser, @Id() id: string, @ZBody(categorySchema) body: CategoryInput): Promise<Category> {
    return this.service.create(user, id, body);
  }

  @Patch(':itemId')
  @Doc('Rename one this trip added (Admin)')
  update(@User() user: AuthUser, @Id() id: string, @Id('itemId') itemId: string, @ZBody(categorySchema) body: CategoryInput): Promise<Category> {
    return this.service.update(user, id, itemId, body);
  }

  @Delete(':itemId')
  @Doc('Remove one this trip added (Admin)', { status: 204 })
  remove(@User() user: AuthUser, @Id() id: string, @Id('itemId') itemId: string): Promise<void> {
    return this.service.remove(user, id, itemId);
  }
}
