// File: backend/src/modules/suppliers/suppliers.controller.ts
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
import { ApiPageResponse, Page } from '../../common/dto/pagination.dto';
import { SetActiveDto } from '../../common/dto/status.dto';
import { withEtag } from '../../common/http/etag';
import { UuidParam } from '../../common/pipes/uuid-param';
import { CreateSupplierDto, ListSuppliersQueryDto, SupplierDto, UpdateSupplierDto } from './dto/supplier.dto';
import { SuppliersService } from './suppliers.service';

const IF_MATCH = { name: 'If-Match', required: false, description: 'ETag from GET; 412 if the record changed since' };

@ApiTags('Suppliers')
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ApiErrorDto })
@Controller('suppliers')
export class SuppliersController {
  constructor(private readonly suppliers: SuppliersService) {}

  @Get()
  @RequirePermissions('master.read')
  @ApiOperation({ summary: 'List suppliers (paginated; search: code, name, tax id, contact, e-mail)' })
  @ApiPageResponse(SupplierDto)
  list(@Query() query: ListSuppliersQueryDto): Promise<Page<SupplierDto>> {
    return this.suppliers.list(query);
  }

  @Get(':id')
  @RequirePermissions('master.read')
  @ApiOperation({ summary: 'Supplier; returns ETag' })
  @ApiOkResponse({ type: SupplierDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  async findOne(@UuidParam('id') id: string, @Res({ passthrough: true }) res: Response): Promise<SupplierDto> {
    return withEtag(res, await this.suppliers.findOne(id));
  }

  @Post()
  @RequirePermissions('master.manage')
  @ApiOperation({ summary: 'Create a supplier' })
  @ApiCreatedResponse({ type: SupplierDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'DUPLICATE_CODE' })
  async create(@CurrentUser() actor: AuthUser, @Body() dto: CreateSupplierDto, @Res({ passthrough: true }) res: Response): Promise<SupplierDto> {
    return withEtag(res, await this.suppliers.create(actor, dto));
  }

  @Patch(':id')
  @RequirePermissions('master.manage')
  @ApiOperation({ summary: 'Update a supplier' })
  @ApiHeader(IF_MATCH)
  @ApiOkResponse({ type: SupplierDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'DUPLICATE_CODE' })
  @ApiPreconditionFailedResponse({ type: ApiErrorDto })
  async update(
    @CurrentUser() actor: AuthUser,
    @UuidParam('id') id: string,
    @Body() dto: UpdateSupplierDto,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SupplierDto> {
    return withEtag(res, await this.suppliers.update(actor, id, dto, ifMatch));
  }

  @Patch(':id/status')
  @RequirePermissions('master.manage')
  @ApiOperation({ summary: 'Activate / deactivate (products keep an inactive default supplier)' })
  @ApiHeader(IF_MATCH)
  @ApiOkResponse({ type: SupplierDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'IN_USE' })
  async setStatus(
    @CurrentUser() actor: AuthUser,
    @UuidParam('id') id: string,
    @Body() dto: SetActiveDto,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SupplierDto> {
    return withEtag(res, await this.suppliers.setActive(actor, id, dto.isActive, ifMatch));
  }
}

@Module({ controllers: [SuppliersController], providers: [SuppliersService], exports: [SuppliersService] })
export class SuppliersModule {}
