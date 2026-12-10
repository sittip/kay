// File: backend/src/modules/units/units.controller.ts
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
import { CreateUnitDto, ListUnitsQueryDto, UnitDto, UpdateUnitDto } from './dto/unit.dto';
import { UnitsService } from './units.service';

const IF_MATCH = { name: 'If-Match', required: false, description: 'ETag from GET; 412 if the record changed since' };

@ApiTags('Units')
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ApiErrorDto })
@Controller('units')
export class UnitsController {
  constructor(private readonly units: UnitsService) {}

  @Get()
  @RequirePermissions('master.read')
  @ApiOperation({ summary: 'List units of measure (all roles; not paginated)' })
  @ApiOkResponse({ type: UnitDto, isArray: true })
  list(@Query() query: ListUnitsQueryDto): Promise<UnitDto[]> {
    return this.units.list(query);
  }

  @Get(':id')
  @RequirePermissions('master.read')
  @ApiOperation({ summary: 'Unit; returns ETag' })
  @ApiOkResponse({ type: UnitDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  async findOne(@UuidParam('id') id: string, @Res({ passthrough: true }) res: Response): Promise<UnitDto> {
    return withEtag(res, await this.units.findOne(id));
  }

  @Post()
  @RequirePermissions('master.manage')
  @ApiOperation({ summary: 'Create a unit of measure' })
  @ApiCreatedResponse({ type: UnitDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'DUPLICATE_CODE' })
  async create(@CurrentUser() actor: AuthUser, @Body() dto: CreateUnitDto, @Res({ passthrough: true }) res: Response): Promise<UnitDto> {
    return withEtag(res, await this.units.create(actor, dto));
  }

  @Patch(':id')
  @RequirePermissions('master.manage')
  @ApiOperation({ summary: 'Update a unit (allowDecimal can be switched off only while no product of the unit has fractional quantities)' })
  @ApiHeader(IF_MATCH)
  @ApiOkResponse({ type: UnitDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'DUPLICATE_CODE / IN_USE' })
  @ApiPreconditionFailedResponse({ type: ApiErrorDto })
  async update(
    @CurrentUser() actor: AuthUser,
    @UuidParam('id') id: string,
    @Body() dto: UpdateUnitDto,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<UnitDto> {
    return withEtag(res, await this.units.update(actor, id, dto, ifMatch));
  }

  @Patch(':id/status')
  @RequirePermissions('master.manage')
  @ApiOperation({ summary: 'Activate / deactivate (blocked while active products use it)' })
  @ApiHeader(IF_MATCH)
  @ApiOkResponse({ type: UnitDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'IN_USE' })
  async setStatus(
    @CurrentUser() actor: AuthUser,
    @UuidParam('id') id: string,
    @Body() dto: SetActiveDto,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<UnitDto> {
    return withEtag(res, await this.units.setActive(actor, id, dto.isActive, ifMatch));
  }
}

@Module({ controllers: [UnitsController], providers: [UnitsService], exports: [UnitsService] })
export class UnitsModule {}
