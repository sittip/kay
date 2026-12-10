// File: backend/src/modules/departments/departments.controller.ts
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
import { DepartmentsService } from './departments.service';
import { CreateDepartmentDto, DepartmentDto, ListDepartmentsQueryDto, UpdateDepartmentDto } from './dto/department.dto';

const IF_MATCH = { name: 'If-Match', required: false, description: 'ETag from GET; 412 if the record changed since' };

@ApiTags('Departments')
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ApiErrorDto })
@Controller('departments')
export class DepartmentsController {
  constructor(private readonly departments: DepartmentsService) {}

  @Get()
  @RequirePermissions('master.read')
  @ApiOperation({ summary: 'List departments (all roles; small list, not paginated)' })
  @ApiOkResponse({ type: DepartmentDto, isArray: true })
  list(@Query() query: ListDepartmentsQueryDto): Promise<DepartmentDto[]> {
    return this.departments.list(query);
  }

  @Get(':id')
  @RequirePermissions('master.read')
  @ApiOperation({ summary: 'Department; returns ETag' })
  @ApiOkResponse({ type: DepartmentDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  async findOne(@UuidParam('id') id: string, @Res({ passthrough: true }) res: Response): Promise<DepartmentDto> {
    return withEtag(res, await this.departments.findOne(id));
  }

  @Post()
  @RequirePermissions('master.manage')
  @ApiOperation({ summary: 'Create a department' })
  @ApiCreatedResponse({ type: DepartmentDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'DUPLICATE_CODE' })
  async create(@CurrentUser() actor: AuthUser, @Body() dto: CreateDepartmentDto, @Res({ passthrough: true }) res: Response): Promise<DepartmentDto> {
    return withEtag(res, await this.departments.create(actor, dto));
  }

  @Patch(':id')
  @RequirePermissions('master.manage')
  @ApiOperation({ summary: 'Update a department (parent cannot be its own descendant)' })
  @ApiHeader(IF_MATCH)
  @ApiOkResponse({ type: DepartmentDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'DUPLICATE_CODE / DEPARTMENT_CYCLE' })
  @ApiPreconditionFailedResponse({ type: ApiErrorDto })
  async update(
    @CurrentUser() actor: AuthUser,
    @UuidParam('id') id: string,
    @Body() dto: UpdateDepartmentDto,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DepartmentDto> {
    return withEtag(res, await this.departments.update(actor, id, dto, ifMatch));
  }

  @Patch(':id/status')
  @RequirePermissions('master.manage')
  @ApiOperation({ summary: 'Activate / deactivate (blocked while it has active sub-departments or users)' })
  @ApiHeader(IF_MATCH)
  @ApiOkResponse({ type: DepartmentDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'IN_USE' })
  async setStatus(
    @CurrentUser() actor: AuthUser,
    @UuidParam('id') id: string,
    @Body() dto: SetActiveDto,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DepartmentDto> {
    return withEtag(res, await this.departments.setActive(actor, id, dto.isActive, ifMatch));
  }
}

@Module({ controllers: [DepartmentsController], providers: [DepartmentsService], exports: [DepartmentsService] })
export class DepartmentsModule {}
