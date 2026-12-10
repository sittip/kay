// File: backend/src/modules/categories/categories.controller.ts
import { Body, Controller, Get, Headers, Module, Patch, Post, Query, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiPreconditionFailedResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser, RequirePermissions } from '../../common/decorators/auth.decorators';
import { ApiErrorDto } from '../../common/dto/api-error.dto';
import { SetActiveDto } from '../../common/dto/status.dto';
import { withEtag } from '../../common/http/etag';
import { UuidParam } from '../../common/pipes/uuid-param';
import { CategoriesService } from './categories.service';
import { CategoryDto, CategoryTreeNodeDto, CreateCategoryDto, ListCategoriesQueryDto, UpdateCategoryDto } from './dto/category.dto';

const IF_MATCH = { name: 'If-Match', required: false, description: 'ETag from GET; 412 if the record changed since' };

@ApiTags('Categories')
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ApiErrorDto })
@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get()
  @RequirePermissions('master.read')
  @ApiOperation({ summary: 'List categories as a flat list (all roles; not paginated)' })
  @ApiOkResponse({ type: CategoryDto, isArray: true })
  list(@Query() query: ListCategoriesQueryDto): Promise<CategoryDto[]> {
    return this.categories.list(query);
  }

  @Get('tree')
  @RequirePermissions('master.read')
  @ApiOperation({ summary: 'Categories as a tree (search is ignored so branches stay whole)' })
  @ApiOkResponse({ type: CategoryTreeNodeDto, isArray: true })
  tree(@Query() query: ListCategoriesQueryDto): Promise<CategoryTreeNodeDto[]> {
    return this.categories.tree(query);
  }

  @Get(':id')
  @RequirePermissions('master.read')
  @ApiOperation({ summary: 'Category; returns ETag' })
  @ApiOkResponse({ type: CategoryDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  async findOne(@UuidParam('id') id: string, @Res({ passthrough: true }) res: Response): Promise<CategoryDto> {
    return withEtag(res, await this.categories.findOne(id));
  }

  @Post()
  @RequirePermissions('master.manage')
  @ApiOperation({ summary: 'Create a category (a sub-category inherits the item type of its parent)' })
  @ApiCreatedResponse({ type: CategoryDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'DUPLICATE_CODE' })
  async create(@CurrentUser() actor: AuthUser, @Body() dto: CreateCategoryDto, @Res({ passthrough: true }) res: Response): Promise<CategoryDto> {
    return withEtag(res, await this.categories.create(actor, dto));
  }

  @Patch(':id')
  @RequirePermissions('master.manage')
  @ApiOperation({ summary: 'Update a category (item type is locked once it has products or sub-categories)' })
  @ApiHeader(IF_MATCH)
  @ApiOkResponse({ type: CategoryDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'DUPLICATE_CODE / CATEGORY_CYCLE / CATEGORY_ITEM_TYPE_MISMATCH / IN_USE' })
  @ApiPreconditionFailedResponse({ type: ApiErrorDto })
  async update(
    @CurrentUser() actor: AuthUser,
    @UuidParam('id') id: string,
    @Body() dto: UpdateCategoryDto,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CategoryDto> {
    return withEtag(res, await this.categories.update(actor, id, dto, ifMatch));
  }

  @Patch(':id/status')
  @RequirePermissions('master.manage')
  @ApiOperation({ summary: 'Activate / deactivate (blocked while it has active sub-categories or products)' })
  @ApiHeader(IF_MATCH)
  @ApiOkResponse({ type: CategoryDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'IN_USE' })
  async setStatus(
    @CurrentUser() actor: AuthUser,
    @UuidParam('id') id: string,
    @Body() dto: SetActiveDto,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CategoryDto> {
    return withEtag(res, await this.categories.setActive(actor, id, dto.isActive, ifMatch));
  }
}

@Module({ controllers: [CategoriesController], providers: [CategoriesService], exports: [CategoriesService] })
export class CategoriesModule {}
