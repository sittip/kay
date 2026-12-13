// File: backend/src/modules/roles/roles.controller.ts
import { Body, Controller, Delete, Get, Headers, HttpCode, Patch, Post, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiPreconditionFailedResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentUser, RequireAnyPermission, RequirePermissions } from '../../common/decorators/auth.decorators';
import type { AuthUser } from '../../common/auth/auth-user';
import { ApiErrorDto } from '../../common/dto/api-error.dto';
import { formatEtag } from '../../common/http/etag';
import { UuidParam } from '../../common/pipes/uuid-param';
import { CreateRoleDto, PermissionInfoDto, RoleDto, UpdateRoleDto } from './dto/role.dto';
import { RolesService } from './roles.service';

/** The 7 system roles come from the bootstrap (editable, not deletable); Super Admins may add custom roles. */
@ApiTags('Roles')
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ApiErrorDto })
@Controller('roles')
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  @Get()
  @RequireAnyPermission('user.read', 'role.manage')
  @ApiOperation({ summary: 'List roles with their permissions' })
  @ApiOkResponse({ type: RoleDto, isArray: true })
  list(): Promise<RoleDto[]> {
    return this.roles.list();
  }

  @Get('permissions')
  @RequireAnyPermission('user.read', 'role.manage')
  @ApiOperation({ summary: 'All permission codes known to this API version' })
  @ApiOkResponse({ type: PermissionInfoDto, isArray: true })
  permissions(): Promise<PermissionInfoDto[]> {
    return this.roles.permissionCatalog();
  }

  @Post()
  @RequirePermissions('role.manage')
  @ApiOperation({ summary: 'Create a custom role (code, warehouse scope and permissions)' })
  @ApiCreatedResponse({ type: RoleDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'ROLE_CODE_TAKEN' })
  async create(@Body() dto: CreateRoleDto, @CurrentUser() user: AuthUser, @Res({ passthrough: true }) res: Response): Promise<RoleDto> {
    const role = await this.roles.create(dto, user.id);
    res.setHeader('ETag', formatEtag(role.version));
    return role;
  }

  @Get(':id')
  @RequireAnyPermission('user.read', 'role.manage')
  @ApiOperation({ summary: 'One role; returns ETag' })
  @ApiOkResponse({ type: RoleDto })
  async findOne(@UuidParam('id') id: string, @Res({ passthrough: true }) res: Response): Promise<RoleDto> {
    const role = await this.roles.findOne(id);
    res.setHeader('ETag', formatEtag(role.version));
    return role;
  }

  @Patch(':id')
  @RequirePermissions('role.manage')
  @ApiOperation({ summary: 'Edit a role. SUPER_ADMIN permissions, system role names and system role scopes are locked.' })
  @ApiHeader({ name: 'If-Match', required: false })
  @ApiOkResponse({ type: RoleDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'SUPER_ADMIN_PERMISSIONS_LOCKED / SYSTEM_ROLE_NAME_LOCKED' })
  @ApiPreconditionFailedResponse({ type: ApiErrorDto })
  async update(
    @UuidParam('id') id: string,
    @Body() dto: UpdateRoleDto,
    @Headers('if-match') ifMatch: string | undefined,
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RoleDto> {
    const role = await this.roles.update(id, dto, ifMatch, user.id);
    res.setHeader('ETag', formatEtag(role.version));
    return role;
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('role.manage')
  @ApiOperation({ summary: 'Delete a custom role that no user holds' })
  @ApiHeader({ name: 'If-Match', required: false })
  @ApiNoContentResponse()
  @ApiConflictResponse({ type: ApiErrorDto, description: 'SYSTEM_ROLE_LOCKED / ROLE_IN_USE' })
  @ApiPreconditionFailedResponse({ type: ApiErrorDto })
  async remove(@UuidParam('id') id: string, @Headers('if-match') ifMatch: string | undefined): Promise<void> {
    await this.roles.remove(id, ifMatch);
  }
}
