// File: backend/src/modules/departments/departments.controller.ts
// Read-only in Phase 3 (needed for user forms); full master-data CRUD arrives in Phase 4.
import { Controller, Get, Injectable, Module, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';
import { RequirePermissions } from '../../common/decorators/auth.decorators';
import { likePattern } from '../../common/pagination/sort';
import { DatabaseService } from '../../database/database.service';

export class DepartmentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'IT' }) code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String }) nameTh!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) parentId!: string | null;
  @ApiProperty({ nullable: true, type: String }) costCenter!: string | null;
  @ApiProperty() isActive!: boolean;
}

export class ListDepartmentsQueryDto {
  @ApiPropertyOptional({ type: Boolean, description: 'Default: only active departments' })
  @IsOptional()
  @Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value))
  @IsBoolean()
  includeInactive?: boolean;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

@Injectable()
export class DepartmentsService {
  constructor(private readonly db: DatabaseService) {}

  async list(query: ListDepartmentsQueryDto): Promise<DepartmentDto[]> {
    const search = query.search?.trim() ? likePattern(query.search) : null;
    const { rows } = await this.db.query<DepartmentDto>(
      `SELECT id, code, name, name_th AS "nameTh", parent_id AS "parentId", cost_center AS "costCenter", is_active AS "isActive"
         FROM departments
        WHERE ($1::boolean OR is_active)
          AND ($2::text IS NULL OR code ILIKE $2 OR name ILIKE $2 OR name_th ILIKE $2)
        ORDER BY code`,
      [query.includeInactive ?? false, search],
    );
    return rows;
  }
}

@ApiTags('Departments')
@ApiBearerAuth()
@Controller('departments')
export class DepartmentsController {
  constructor(private readonly departments: DepartmentsService) {}

  @Get()
  @RequirePermissions('master.read')
  @ApiOperation({ summary: 'List departments' })
  @ApiOkResponse({ type: DepartmentDto, isArray: true })
  list(@Query() query: ListDepartmentsQueryDto): Promise<DepartmentDto[]> {
    return this.departments.list(query);
  }
}

@Module({ controllers: [DepartmentsController], providers: [DepartmentsService] })
export class DepartmentsModule {}
