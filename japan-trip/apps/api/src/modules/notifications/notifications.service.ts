import type { Notification, Page } from '@jtrip/shared-types';
import type { PageQuery } from '@jtrip/validation';
import { Injectable } from '@nestjs/common';
import { Db, type Tx } from '../../common/db.js';

export interface NewNotification { tripId: string; type: string; title: string; body: string; link?: string }

@Injectable()
export class NotificationsService {
  constructor(private readonly db: Db) {}

  /** Written in the caller's transaction: no notification for something that rolled back. */
  async send(tx: Tx, userIds: string[], n: NewNotification): Promise<void> {
    if (!userIds.length) return;
    await tx.run(
      `INSERT INTO jtrip.notifications (user_id, trip_id, type, title, body, link) SELECT u, $2, $3, $4, $5, $6 FROM unnest($1::uuid[]) u`,
      [[...new Set(userIds)], n.tripId, n.type, n.title, n.body, n.link ?? null],
    );
  }

  list(userId: string, q: PageQuery): Promise<Page<Notification> & { unread: number }> {
    return this.db.asUser(userId, async (tx) => {
      const items = await tx.many<Notification>(
        `SELECT id, trip_id AS "tripId", type, title, body, link, read_at AS "readAt", created_at AS "createdAt"
         FROM jtrip.notifications WHERE user_id = $1 ORDER BY created_at DESC, id LIMIT $2 OFFSET $3`,
        [userId, q.pageSize, (q.page - 1) * q.pageSize],
      );
      const c = await tx.one<{ total: number; unread: number }>(`SELECT count(*) AS total, count(*) FILTER (WHERE read_at IS NULL) AS unread FROM jtrip.notifications WHERE user_id = $1`, [userId]);
      return { items, ...c, page: q.page, pageSize: q.pageSize };
    });
  }

  async markRead(userId: string, id?: string): Promise<void> {
    await this.db.asUser(userId, (tx) => tx.run(`UPDATE jtrip.notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL AND ($2::uuid IS NULL OR id = $2)`, [userId, id ?? null]));
  }
}
