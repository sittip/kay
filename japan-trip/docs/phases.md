# Build phases

Test results are from the last full run: 44 unit, 54 integration and 13 end-to-end tests, all passing.

| Phase | Implementation summary | Files created | Database changes | API changes | Tests |
| --- | --- | --- | --- | --- | --- |
| 1. Architecture and database | Monorepo, schema, security model | `packages/*`, `database/*`, `docs/*` | Migrations 0001 to 0005, 19 tables, 53 policies | none | Migrations up, down, up; schema drift |
| 2. Authentication and users | Register, confirm, sign in, reset, change password, profile | `modules/auth`, `modules/users`, `pages/auth.tsx` | `profiles` | `/auth/*`, `/users/me` | Token checks; full email flow in the browser |
| 3. Trips and members | Trips, copy, cover, archive, roles, invitations, ownership | `modules/trips`, `members`, `invitations`, `pages/trips`, `members`, `invite` | `trips`, `trip_members`, `trip_invitations` | `/trips/*`, `/invitations/*` | Roles, isolation, invitation rules |
| 4. Budgets | Whole trip, category, shared, individual, alerts | `modules/budgets`, `pages/budget.tsx` | `trip_budgets` | `/trips/:id/budgets`, `/budgets/:id` | Calculation, alerts, privacy |
| 5. Expenses and currency | Personal and shared, rates, lock, void, refund, receipts | `modules/expenses`, `currency`, `categories`, `payment-methods`, expense pages | `expenses`, `expense_attachments`, `exchange_rates`, categories, methods | `/expenses/*`, `/currency/*`, `/attachments/*` | Conversion, rate lock, history, refunds, concurrent edits |
| 6. Splitting and settlement | Equal, amount, percent; fewest payments; confirmation | `financial-engine`, `modules/settlements`, `pages/split`, `settlements` | `expense_splits`, `settlements`, total check | `/settlements/*` | Rounding, all split methods, simultaneous settlement |
| 7. Cash wallet | Wallets, exchange, automatic cash expenses | `modules/wallets`, `pages/wallets.tsx` | `cash_wallets`, `cash_transactions` | `/wallets/*`, `/cash-transactions/*` | Balance never negative, exchange undo |
| 8. Shopping and transport | Tax, discount, tax-free, purchase; routes | `modules/shopping`, `transport`, their pages | `shopping_items`, `transport_expenses` | `/shopping/*`, `/transport/*` | Tax rules, purchase to expense |
| 9. Dashboard and reports | 10 figures, 5 charts, 9 reports, PDF, Excel, CSV | `modules/dashboard`, `reports`, `components/charts.tsx` | view `active_expenses` | `/dashboard`, `/reports/*` | Totals, filters, exports in Thai and Japanese |
| 10. PWA and offline | Install, update prompt, offline notice, no queued writes | `vite.config.ts`, `components/pwa.tsx`, `lib/connection.ts` | none | `/health` | Installability, offline behavior, empty API cache |
| 11. Testing and deployment | Docker, Vercel, CI, notifications, audit log | `docker/*`, `vercel.json`, `tests/e2e/*`, workflow | `notifications`, `audit_logs` | `/notifications`, `/audit-logs` | Accessibility (axe, WCAG 2.1 A and AA) on every page, desktop and phone |

## Remaining tasks

- Deploy to a real Supabase project and Vercel; see [deployment](./deployment.md).
- Try installing on a real iPhone and Android phone. So far only Chromium's installability check has run.
