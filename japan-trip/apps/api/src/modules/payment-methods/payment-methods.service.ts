import type { PaymentMethod } from '@jtrip/shared-types';
import type { PaymentMethodInput } from '@jtrip/validation';
import { Injectable } from '@nestjs/common';
import { tripAccess } from '../../common/access.js';
import { Db } from '../../common/db.js';
import { notFound } from '../../common/errors.js';
import type { AuthUser } from '../../common/http.js';

const COLUMNS = 'id, trip_id AS "tripId", type, name';

/** Defaults (trip_id NULL) are visible to every trip and cannot be changed; a trip adds its own. */
@Injectable()
export class PaymentMethodsService {
  constructor(private readonly db: Db) {}

  list(user: AuthUser, tripId: string): Promise<PaymentMethod[]> {
    return this.db.asUser(user.id, async (tx) => {
      await tripAccess(tx, user.id, tripId);
      return tx.many<PaymentMethod>(`SELECT ${COLUMNS} FROM jtrip.payment_methods WHERE (trip_id IS NULL OR trip_id = $1) AND deleted_at IS NULL ORDER BY sort_order, created_at`, [tripId]);
    });
  }

  create(user: AuthUser, tripId: string, input: PaymentMethodInput): Promise<PaymentMethod> {
    return this.db.asUser(user.id, async (tx) => {
      await tripAccess(tx, user.id, tripId, 'ADMIN');
      return tx.one<PaymentMethod>(`INSERT INTO jtrip.payment_methods (trip_id, name, type) VALUES ($1, $2, $3) RETURNING ${COLUMNS}`, [tripId, input.name, input.type]);
    });
  }

  update(user: AuthUser, tripId: string, id: string, input: PaymentMethodInput): Promise<PaymentMethod> {
    return this.db.asUser(user.id, async (tx) => {
      await tripAccess(tx, user.id, tripId, 'ADMIN');
      const row = await tx.maybe<PaymentMethod>(`UPDATE jtrip.payment_methods SET name = $3, type = $4 WHERE trip_id = $1 AND id = $2 AND deleted_at IS NULL RETURNING ${COLUMNS}`, [tripId, id, input.name, input.type]);
      if (!row) throw notFound('Payment method');
      return row;
    });
  }

  /** Soft delete: past expenses keep their label. */
  async remove(user: AuthUser, tripId: string, id: string): Promise<void> {
    await this.db.asUser(user.id, async (tx) => {
      await tripAccess(tx, user.id, tripId, 'ADMIN');
      if (!(await tx.run('UPDATE jtrip.payment_methods SET deleted_at = now() WHERE trip_id = $1 AND id = $2 AND deleted_at IS NULL', [tripId, id]))) throw notFound('Payment method');
    });
  }
}
