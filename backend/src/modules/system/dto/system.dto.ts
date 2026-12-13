// File: backend/src/modules/system/dto/system.dto.ts
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsDefined, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';

/** Any JSON value (settings are typed per key; see setting-rules.ts). */
const JSON_VALUE = { oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }, { type: 'object', additionalProperties: true }] };

export class AuditLogDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'date-time' }) occurredAt!: string;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) actorId!: string | null;
  @ApiProperty({ nullable: true, type: String }) actorEmail!: string | null;
  @ApiProperty({ nullable: true, type: String }) actorName!: string | null;
  @ApiProperty({ example: 'ROLE.UPDATE' }) action!: string;
  @ApiProperty({ example: 'roles' }) entityType!: string;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) entityId!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) warehouseId!: string | null;
  @ApiProperty({ nullable: true, type: String }) warehouseCode!: string | null;
  @ApiProperty({ nullable: true, type: 'object', additionalProperties: true, description: 'Values before the change (secrets redacted)' })
  oldValues!: Record<string, unknown> | null;
  @ApiProperty({ nullable: true, type: 'object', additionalProperties: true, description: 'Values after the change (secrets redacted)' })
  newValues!: Record<string, unknown> | null;
  @ApiProperty({ nullable: true, type: String }) ipAddress!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'Browser / client of the request (max 300 characters)' }) userAgent!: string | null;
  @ApiProperty({ nullable: true, type: String }) requestId!: string | null;
}

export class ListAuditLogsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Exact action, or a prefix ending with "." (e.g. ROLE.)', example: 'ROLE.' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @Matches(/^[A-Z0-9_.]+$/, { message: 'action may contain A-Z, 0-9, _ and . only' })
  action?: string;

  @ApiPropertyOptional({ example: 'products' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  @Matches(/^[a-z_]+$/, { message: 'entityType may contain a-z and _ only' })
  entityType?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  entityId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  actorId?: string;

  @ApiPropertyOptional({ format: 'date', description: 'From this day (Asia/Bangkok), inclusive' })
  @IsOptional()
  @IsDateString({ strict: true })
  from?: string;

  @ApiPropertyOptional({ format: 'date', description: 'To this day (Asia/Bangkok), inclusive' })
  @IsOptional()
  @IsDateString({ strict: true })
  to?: string;
}

export class AuditFacetsDto {
  @ApiProperty({ type: String, isArray: true }) actions!: string[];
  @ApiProperty({ type: String, isArray: true }) entityTypes!: string[];
}

export class SystemSettingDto {
  @ApiProperty({ example: 'stock.allow_backdate_days' }) key!: string;
  @ApiProperty({ description: 'JSON value', ...JSON_VALUE }) value!: unknown;
  @ApiProperty({ enum: ['STRING', 'NUMBER', 'BOOLEAN', 'JSON'] }) valueType!: string;
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty() isPublic!: boolean;
  @ApiProperty({ description: 'Can be changed through the API' }) editable!: boolean;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ nullable: true, type: String }) updatedByName!: string | null;
  @ApiProperty() version!: string;
}

export class UpdateSettingDto {
  @ApiProperty({ description: 'New JSON value (type and bounds depend on the key)', ...JSON_VALUE })
  @IsDefined()
  value!: unknown;
}

export const SETTING_KEY_PATTERN = /^[a-z_]+(\.[a-z_]+)+$/;
