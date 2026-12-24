import type { Profile } from '@jtrip/shared-types';
import { updateProfileSchema, type UpdateProfileInput } from '@jtrip/validation';
import { Controller, Get, Patch } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Doc, User, ZBody, type AuthUser } from '../../common/http.js';
import { UsersService } from './users.service.js';

@ApiTags('Users')
@Controller('users/me')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @Doc('Your profile')
  get(@User() user: AuthUser): Promise<Profile> {
    return this.users.profile(user.id);
  }

  @Patch()
  @Doc('Update your profile')
  update(@User() user: AuthUser, @ZBody(updateProfileSchema) body: UpdateProfileInput): Promise<Profile> {
    return this.users.update(user.id, body);
  }
}
