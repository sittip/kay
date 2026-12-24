import { pageQuery, type PageQuery } from '@jtrip/validation';
import { Controller, Get, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Doc, Id, User, ZQuery, type AuthUser } from '../../common/http.js';
import { NotificationsService } from './notifications.service.js';

@ApiTags('Notifications')
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @Doc('Your notifications, newest first, with the unread count')
  list(@User() user: AuthUser, @ZQuery(pageQuery) q: PageQuery) {
    return this.notifications.list(user.id, q);
  }

  @Post('read')
  @Doc('Mark all as read', { status: 204 })
  readAll(@User() user: AuthUser): Promise<void> {
    return this.notifications.markRead(user.id);
  }

  @Post(':id/read')
  @Doc('Mark one as read', { status: 204 })
  read(@User() user: AuthUser, @Id() id: string): Promise<void> {
    return this.notifications.markRead(user.id, id);
  }
}
