// File: backend/src/modules/system/system.controller.ts
// Super Admin tools (ASSET HUB menus "Audit Logs" and "System Settings").
import { Body, Controller, Get, Headers, Module, Param, Patch, Query, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiPreconditionFailedResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser, RequirePermissions } from '../../common/decorators/auth.decorators';
import { ApiErrorDto } from '../../common/dto/api-error.dto';
import { ApiPageResponse, Page } from '../../common/dto/pagination.dto';
import { AppException } from '../../common/errors/app-exception';
import { formatEtag } from '../../common/http/etag';
import { AuditFacetsDto, AuditLogDto, ListAuditLogsQueryDto, SETTING_KEY_PATTERN, SystemSettingDto, UpdateSettingDto } from './dto/system.dto';
import { SystemService } from './system.service';

function settingKey(key: string): string {
  if (!SETTING_KEY_PATTERN.test(key) || key.length > 100) {
    throw new AppException('VALIDATION_ERROR', { details: [{ field: 'key', messages: ['key must look like group.name'] }] });
  }
  return key;
}

@ApiTags('System')
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ApiErrorDto })
@Controller()
export class SystemController {
  constructor(private readonly system: SystemService) {}

  @Get('audit-logs')
  @RequirePermissions('audit.read')
  @ApiOperation({ summary: 'Audit trail (newest first): who changed what and when. Read-only.' })
  @ApiPageResponse(AuditLogDto)
  auditLogs(@Query() query: ListAuditLogsQueryDto): Promise<Page<AuditLogDto>> {
    return this.system.auditLogs(query);
  }

  @Get('audit-logs/facets')
  @RequirePermissions('audit.read')
  @ApiOperation({ summary: 'Distinct actions and entity types (filter options)' })
  @ApiOkResponse({ type: AuditFacetsDto })
  auditFacets(): Promise<AuditFacetsDto> {
    return this.system.auditFacets();
  }

  @Get('settings')
  @RequirePermissions('settings.manage')
  @ApiOperation({ summary: 'All system settings' })
  @ApiOkResponse({ type: SystemSettingDto, isArray: true })
  settings(): Promise<SystemSettingDto[]> {
    return this.system.settings();
  }

  @Patch('settings/:key')
  @RequirePermissions('settings.manage')
  @ApiOperation({ summary: 'Change one setting; the value is validated per key and audited' })
  @ApiHeader({ name: 'If-Match', required: false })
  @ApiOkResponse({ type: SystemSettingDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  @ApiUnprocessableEntityResponse({ type: ApiErrorDto, description: 'SETTING_READ_ONLY' })
  @ApiPreconditionFailedResponse({ type: ApiErrorDto })
  async updateSetting(
    @Param('key') key: string,
    @Body() dto: UpdateSettingDto,
    @Headers('if-match') ifMatch: string | undefined,
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SystemSettingDto> {
    const setting = await this.system.updateSetting(settingKey(key), dto.value, user.id, ifMatch);
    res.setHeader('ETag', formatEtag(setting.version));
    return setting;
  }
}

@Module({ controllers: [SystemController], providers: [SystemService] })
export class SystemModule {}
