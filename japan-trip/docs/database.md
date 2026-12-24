# Database

PostgreSQL 16 or newer. 19 tables in the private schema `jtrip`, which Supabase's Data API does not expose. The full result is in [`schema.sql`](../database/schema/schema.sql); relations are in the [ER diagram](./er-diagram.md).

## Migrations

| File | Content |
| --- | --- |
| `0001_foundation` | Schema, role `jtrip_api`, currencies, profiles |
| `0002_trips_members` | Trips, members, invitations |
| `0003_expenses` | Categories, payment methods, rates, wallets, expenses, shares, receipts, transport |
| `0004_money_modules` | Budgets, settlements, cash transactions, shopping, notifications, audit log |
| `0005_security_audit` | Rights, row level security policies, audit triggers |

```sh
DATABASE_URL=... npm run db:migrate     # apply, then refresh the reference data
DATABASE_URL=... npm run db:rollback    # undo the last one
DATABASE_URL=... npm run db:schema      # rewrite schema.sql after a new migration
```

The migrating user needs the right to create roles. Supabase's `postgres` user has it. A migration that has been deployed is never edited: add a new file.

## Rules the database enforces

- **Shares equal the expense**, in both currencies, checked when a transaction commits.
- **One trip.** Composite foreign keys keep every payer, participant, wallet and refund in the same trip.
- **Exactly one owner** per trip, and one active membership per person.
- **Row level security** on every table with user data (53 policies). `jtrip_api` cannot log in and owns nothing.
- **Audit.** Triggers record each change with its author, before and after. `jtrip_api` cannot change or delete entries. Entries about private items carry their owner and are shown to nobody else.
- **Soft delete.** Trips, expenses and wallets get `deleted_at`; money rows are not physically removed.

## Money columns

| Kind | Type |
| --- | --- |
| Amounts | `NUMERIC(14,2)` |
| Rates | `NUMERIC(18,8)`, base currency per 1 unit |
| Percentages | `NUMERIC(7,4)` |

An expense has `amount` in its own currency, `base_amount` in the trip's budget currency and `local_amount` in the currency of the destination. A refund is an expense with negative amounts that points to the original, so every total is a plain sum.
