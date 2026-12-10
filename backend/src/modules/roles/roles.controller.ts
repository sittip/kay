// File: backend/src/modules/roles/roles.controller.ts
import { Body, Controller, Get, Headers, Patch, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiConflictResponse, ApiForbiddenResponse, ApiHeader, ApiOkResponse, ApiOperation, ApiPreconditionFailedResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { RequireAnyPermission, RequirePermissions } from '../../common/decorators/auth.decorators';
import { ApiErrorDto } from '../../common/dto/api-error.dto';
import { formatEtag } from '../../common/http/etag';
import { UuidParam } from '../../common/pipes/uuid-param';
import { PermissionInfoDto, RoleDto, UpdateRoleDto } from './dto/role.dto';
import { RolesService } from './roles.service';

/** The 5 roles are system data (bootstrap); they can be edited but not created or deleted. */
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
  permissions(): PermissionInfoDto[] {
    return this.roles.permissionCatalog();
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
  @ApiOperation({ summary: 'Edit a role. SUPER_ADMIN permissions and system role names are locked.' })
  @ApiHeader({ name: 'If-Match', required: false })
  @ApiOkResponse({ type: RoleDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'SUPER_ADMIN_PERMISSIONS_LOCKED / SYSTEM_ROLE_NAME_LOCKED' })
  @ApiPreconditionFailedResponse({ type: ApiErrorDto })
  async update(
    @UuidParam('id') id: string,
    @Body() dto: UpdateRoleDto,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RoleDto> {
    const role = await this.roles.update(id, dto, ifMatch);
    res.setHeader('ETag', formatEtag(role.version));
    return role;
  }
}
