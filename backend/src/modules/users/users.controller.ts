// File: backend/src/modules/users/users.controller.ts
import { Body, Controller, Get, Headers, HttpCode, Patch, Post, Put, Query, Res } from '@nestjs/common';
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
import { formatEtag } from '../../common/http/etag';
import { UuidParam } from '../../common/pipes/uuid-param';
import {
  CreateUserDto,
  CreateUserResultDto,
  ListUsersQueryDto,
  ReplaceWarehouseAccessDto,
  UpdateUserDto,
  UserDetailDto,
  UserDto,
  WarehouseAccessDto,
} from './dto/user.dto';
import { UsersService } from './users.service';

const IF_MATCH = { name: 'If-Match', required: false, description: 'ETag from GET /users/:id; 412 if the user changed since' };

@ApiTags('Users')
@ApiBearerAuth()
@ApiForbiddenResponse({ type: ApiErrorDto })
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @RequirePermissions('user.read')
  @ApiOperation({ summary: 'List users (search: name, Thai name, e-mail, employee code)' })
  @ApiPageResponse(UserDto)
  list(@Query() query: ListUsersQueryDto): Promise<Page<UserDto>> {
    return this.users.list(query);
  }

  @Post()
  @RequirePermissions('user.manage')
  @ApiOperation({ summary: 'Create a user; optionally send a Supabase invitation (a failed invitation does not roll back the user)' })
  @ApiCreatedResponse({ type: CreateUserResultDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'DUPLICATE_EMAIL / DUPLICATE_EMPLOYEE_CODE' })
  async create(@CurrentUser() actor: AuthUser, @Body() dto: CreateUserDto, @Res({ passthrough: true }) res: Response): Promise<CreateUserResultDto> {
    const result = await this.users.create(actor, dto);
    res.setHeader('ETag', formatEtag(result.user.version));
    return result;
  }

  @Get(':id')
  @RequirePermissions('user.read')
  @ApiOperation({ summary: 'User with warehouse access; returns ETag' })
  @ApiOkResponse({ type: UserDetailDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  async findOne(@UuidParam('id') id: string, @Res({ passthrough: true }) res: Response): Promise<UserDetailDto> {
    const user = await this.users.findOne(id);
    res.setHeader('ETag', formatEtag(user.version));
    return user;
  }

  @Patch(':id')
  @RequirePermissions('user.manage')
  @ApiOperation({ summary: 'Update profile, role, department or active state' })
  @ApiHeader(IF_MATCH)
  @ApiOkResponse({ type: UserDetailDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'CANNOT_MODIFY_SELF / LAST_SUPER_ADMIN / EMAIL_LINKED / DUPLICATE_*' })
  @ApiPreconditionFailedResponse({ type: ApiErrorDto })
  async update(
    @CurrentUser() actor: AuthUser,
    @UuidParam('id') id: string,
    @Body() dto: UpdateUserDto,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<UserDetailDto> {
    const user = await this.users.update(actor, id, dto, ifMatch);
    res.setHeader('ETag', formatEtag(user.version));
    return user;
  }

  @Get(':id/warehouse-access')
  @RequirePermissions('user.read')
  @ApiOperation({ summary: 'Warehouses explicitly granted to the user' })
  @ApiOkResponse({ type: WarehouseAccessDto, isArray: true })
  async getWarehouseAccess(@UuidParam('id') id: string): Promise<WarehouseAccessDto[]> {
    await this.users.findOne(id); // 404 for unknown users
    return this.users.getWarehouseAccess(id);
  }

  @Put(':id/warehouse-access')
  @RequirePermissions('user.manage')
  @ApiOperation({ summary: 'Replace the warehouse access of a user (canAdjust requires canOperate)' })
  @ApiHeader(IF_MATCH)
  @ApiOkResponse({ type: WarehouseAccessDto, isArray: true })
  @ApiPreconditionFailedResponse({ type: ApiErrorDto })
  replaceWarehouseAccess(
    @CurrentUser() actor: AuthUser,
    @UuidParam('id') id: string,
    @Body() dto: ReplaceWarehouseAccessDto,
    @Headers('if-match') ifMatch: string | undefined,
  ): Promise<WarehouseAccessDto[]> {
    return this.users.replaceWarehouseAccess(actor, id, dto, ifMatch);
  }

  @Post(':id/invite')
  @HttpCode(200)
  @RequirePermissions('user.manage')
  @ApiOperation({ summary: 'Send the Supabase invitation e-mail and link the login' })
  @ApiOkResponse({ type: UserDetailDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'ALREADY_LINKED' })
  invite(@CurrentUser() actor: AuthUser, @UuidParam('id') id: string): Promise<UserDetailDto> {
    return this.users.invite(actor, id);
  }
}
