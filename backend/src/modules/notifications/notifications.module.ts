// File: backend/src/modules/notifications/notifications.module.ts
// In-app notifications (V3-C): written in the same transaction as the event that causes them
// (a repair request, an assignment, a status change), read by the bell in the header.
import { Controller, Get, HttpCode, Injectable, Module, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsOptional } from 'class-validator';
import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/decorators/auth.decorators';
import { ApiPageResponse, Page, PaginationQueryDto, toPage } from '../../common/dto/pagination.dto';
import { QueryBoolean } from '../../common/dto/transforms';
import { UuidParam } from '../../common/pipes/uuid-param';
import { DatabaseService } from '../../database/database.service';
import { iso, notFound } from '../master-data/shared';
import type { Queryable } from '../stock/stock-rules';

export interface NotificationInput {
  type: string; // e.g. REPAIR_REQUESTED, REPAIR_ASSIGNED, REPAIR_STATUS
  title: string;
  body?: string | null;
  link?: string | null;
  entityType?: string | null;
  entityId?: string | null;
}

export class ListNotificationsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ type: Boolean, description: 'Only unread notifications' })
  @IsOptional()
  @QueryBoolean()
  unread?: boolean;
}

export class NotificationDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'REPAIR_REQUESTED' }) type!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ nullable: true, type: String }) body!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'In-app path, e.g. /repairs/<id>' }) link!: string | null;
  @ApiProperty({ nullable: true, type: String }) entityType!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) entityId!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) readAt!: string | null;
}

export class UnreadCountDto {
  @ApiProperty() unread!: number;
}

interface NotificationRow {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  entity_type: string | null;
  entity_id: string | null;
  created_at: Date;
  read_at: Date | null;
}

@Injectable()
export class NotificationsService {
  constructor(private readonly db: DatabaseService) {}

  /** Notifies each user once (duplicates and the excluded actor are dropped). */
  async notify(client: Queryable, userIds: readonly (string | null | undefined)[], n: NotificationInput, exclude?: string): Promise<number> {
    const ids = [...new Set(userIds.filter((id): id is string => !!id && id !== exclude))];
    if (!ids.length) return 0;
    await client.query(
      `INSERT INTO notifications(user_id, type, title, body, link, entity_type, entity_id)
       SELECT u, $2, $3, $4, $5, $6, $7 FROM unnest($1::uuid[]) AS u`,
      [ids, n.type, n.title, n.body ?? null, n.link ?? null, n.entityType ?? null, n.entityId ?? null],
    );
    return ids.length;
  }

  async list(user: AuthUser, query: ListNotificationsQueryDto): Promise<Page<NotificationDto>> {
    const filter = query.unread ? 'AND read_at IS NULL' : '';
    const { rows: count } = await this.db.query<{ total: number }>(`SELECT count(*)::int AS total FROM notifications WHERE user_id = $1 ${filter}`, [user.id]);
    const { rows } = await this.db.query<NotificationRow>(
      `SELECT id, type, title, body, link, entity_type, entity_id, created_at, read_at
         FROM notifications WHERE user_id = $1 ${filter}
        ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`,
      [user.id, query.pageSize, (query.page - 1) * query.pageSize],
    );
    return toPage(rows.map(toDto), count[0].total, query);
  }

  async unreadCount(user: AuthUser): Promise<UnreadCountDto> {
    const { rows } = await this.db.query<{ n: number }>('SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL', [user.id]);
    return { unread: rows[0].n };
  }

  async markRead(user: AuthUser, id: string): Promise<NotificationDto> {
    const { rows } = await this.db.query<NotificationRow>(
      `UPDATE notifications SET read_at = coalesce(read_at, now()) WHERE id = $1 AND user_id = $2
       RETURNING id, type, title, body, link, entity_type, entity_id, created_at, read_at`,
      [id, user.id],
    );
    if (!rows[0]) throw notFound('Notification', id);
    return toDto(rows[0]);
  }

  async markAllRead(user: AuthUser): Promise<void> {
    await this.db.query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [user.id]);
  }
}

function toDto(r: NotificationRow): NotificationDto {
  return {
    id: r.id,
    type: r.type,
    title: r.title,
    body: r.body,
    link: r.link,
    entityType: r.entity_type,
    entityId: r.entity_id,
    createdAt: r.created_at.toISOString(),
    readAt: iso(r.read_at),
  };
}

@ApiTags('Notifications')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @ApiOperation({ summary: 'My notifications, newest first' })
  @ApiPageResponse(NotificationDto)
  list(@CurrentUser() user: AuthUser, @Query() query: ListNotificationsQueryDto): Promise<Page<NotificationDto>> {
    return this.notifications.list(user, query);
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'Number of my unread notifications (polled by the bell)' })
  @ApiOkResponse({ type: UnreadCountDto })
  unreadCount(@CurrentUser() user: AuthUser): Promise<UnreadCountDto> {
    return this.notifications.unreadCount(user);
  }

  @Post('read-all')
  @HttpCode(204)
  @ApiOperation({ summary: 'Mark all my notifications read' })
  @ApiNoContentResponse()
  async readAll(@CurrentUser() user: AuthUser): Promise<void> {
    await this.notifications.markAllRead(user);
  }

  @Post(':id/read')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark one of my notifications read' })
  @ApiOkResponse({ type: NotificationDto })
  read(@CurrentUser() user: AuthUser, @UuidParam('id') id: string): Promise<NotificationDto> {
    return this.notifications.markRead(user, id);
  }
}

@Module({
  controllers: [NotificationsController],
  providers: [NotificationsService],
  exports: [NotificationsService],
})
export class NotificationsModule {}
