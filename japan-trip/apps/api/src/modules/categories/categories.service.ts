import type { Category } from '@jtrip/shared-types';
import type { CategoryInput } from '@jtrip/validation';
import { Injectable } from '@nestjs/common';
import { tripAccess } from '../../common/access.js';
import { Db } from '../../common/db.js';
import { notFound } from '../../common/errors.js';
import type { AuthUser } from '../../common/http.js';

const COLUMNS = 'id, trip_id AS "tripId", code, name, icon';

/** Defaults (trip_id NULL) are visible to every trip and cannot be changed; a trip adds its own. */
@Injectable()
export class CategoriesService {
  constructor(private readonly db: Db) {}

  list(user: AuthUser, tripId: string): Promise<Category[]> {
    return this.db.asUser(user.id, async (tx) => {
      await tripAccess(tx, user.id, tripId);
      return tx.many<Category>(`SELECT ${COLUMNS} FROM jtrip.expense_categories WHERE (trip_id IS NULL OR trip_id = $1) AND deleted_at IS NULL ORDER BY sort_order, created_at`, [tripId]);
    });
  }

  create(user: AuthUser, tripId: string, input: CategoryInput): Promise<Category> {
    return this.db.asUser(user.id, async (tx) => {
      await tripAccess(tx, user.id, tripId, 'ADMIN');
      return tx.one<Category>(`INSERT INTO jtrip.expense_categories (trip_id, name) VALUES ($1, $2) RETURNING ${COLUMNS}`, [tripId, input.name]);
    });
  }

  update(user: AuthUser, tripId: string, id: string, input: CategoryInput): Promise<Category> {
    return this.db.asUser(user.id, async (tx) => {
      await tripAccess(tx, user.id, tripId, 'ADMIN');
      const row = await tx.maybe<Category>(`UPDATE jtrip.expense_categories SET name = $3 WHERE trip_id = $1 AND id = $2 AND deleted_at IS NULL RETURNING ${COLUMNS}`, [tripId, id, input.name]);
      if (!row) throw notFound('Category');
      return row;
    });
  }

  /** Soft delete: past expenses keep their label. */
  async remove(user: AuthUser, tripId: string, id: string): Promise<void> {
    await this.db.asUser(user.id, async (tx) => {
      await tripAccess(tx, user.id, tripId, 'ADMIN');
      await tx.run('UPDATE jtrip.trip_budgets SET deleted_at = now() WHERE trip_id = $1 AND category_id = $2 AND deleted_at IS NULL', [tripId, id]);
      if (!(await tx.run('UPDATE jtrip.expense_categories SET deleted_at = now() WHERE trip_id = $1 AND id = $2 AND deleted_at IS NULL', [tripId, id]))) throw notFound('Category');
    });
  }
}
