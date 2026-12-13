// File: backend/src/modules/auth/auth.controller.ts
import { Body, Controller, Get, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiForbiddenResponse, ApiOkResponse, ApiOperation, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/decorators/auth.decorators';
import { ApiErrorDto } from '../../common/dto/api-error.dto';
import { MeDto, MyWarehouseDto, UpdateMeDto } from './dto/me.dto';
import { MeService } from './me.service';

/**
 * Sign-in and sign-out happen in Supabase Auth on the client; the API only verifies the access token.
 * These endpoints expose who the caller is and what they may do.
 */
@ApiTags('Auth')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ type: ApiErrorDto, description: 'Missing, invalid or expired token' })
@ApiForbiddenResponse({ type: ApiErrorDto, description: 'Login not provisioned in ASSET HUB, or user inactive' })
@Controller('auth')
export class AuthController {
  constructor(private readonly me: MeService) {}

  @Get('me')
  @ApiOperation({ summary: 'Current user: profile, role, permissions and accessible warehouses' })
  @ApiOkResponse({ type: MeDto })
  getMe(@CurrentUser() user: AuthUser): Promise<MeDto> {
    return this.me.getProfile(user);
  }

  @Patch('me')
  @ApiOperation({ summary: 'Update own preferences (locale, phone)' })
  @ApiOkResponse({ type: MeDto })
  updateMe(@CurrentUser() user: AuthUser, @Body() dto: UpdateMeDto): Promise<MeDto> {
    return this.me.updateProfile(user, dto);
  }

  @Get('me/warehouses')
  @ApiOperation({ summary: 'Warehouses the current user can see, with effective operate/adjust flags' })
  @ApiOkResponse({ type: MyWarehouseDto, isArray: true })
  getMyWarehouses(@CurrentUser() user: AuthUser): Promise<MyWarehouseDto[]> {
    return this.me.myWarehouses(user);
  }
}
