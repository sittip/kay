# API specification

Machine-readable: [`openapi.json`](./openapi.json), generated from the code and checked in CI. Running API: `/api/docs` (Swagger UI; `SWAGGER_ENABLED=false` turns it off).

## Conventions

- **Authentication.** `Authorization: Bearer <access token>` on everything except sign-in, registration, password reset, settings and health. The refresh token is an HttpOnly, SameSite=Strict cookie that only `/api/auth` receives.
- **Money and rates are decimal strings**, for example `"1234.50"`. They are never JSON numbers.
- **Rates** are always "units of the trip's base currency for one unit of the other currency".
- **Errors** have one shape: `{ statusCode, code, message, details?: [{ path, message }] }`. `code` is stable; `message` is for people.
- **404 for another trip.** Someone who is not a member gets 404, not 403, so ids cannot be probed.
- **Editing an expense** needs the `version` you read. If someone saved in between, the answer is 409 and nothing changes.
- **Retries.** Send the same `clientRequestId` again and the expense, refund, repayment or cash entry is recorded once.
- **Limits.** 300 requests a minute per address, 10 a minute for sign-in and password endpoints. Uploads: 4 MB, JPG, PNG, WebP or PDF.

| Status | Meaning |
| --- | --- |
| 400 | The input does not match the schema; `details` names the fields |
| 401 / 403 / 404 | Not signed in / your role is too low / not found, or not yours to see |
| 409 | Someone else changed it first |
| 422 | Valid input that breaks a rule, for example shares that do not add up |
| 429 | Too many requests |

## Operations

### Authentication

| Method | Path | What it does |
| --- | --- | --- |
| `POST` | `/api/auth/register` | Create an account |
| `POST` | `/api/auth/login` | Sign in with email and password |
| `POST` | `/api/auth/refresh` | Exchange the refresh cookie for a new access token |
| `POST` | `/api/auth/logout` | Sign out of this device |
| `POST` | `/api/auth/forgot-password` | Email a password reset link |
| `POST` | `/api/auth/reset-password` | Set a new password with the token from the reset link |
| `POST` | `/api/auth/change-password` | Change the password of the signed-in user |

### Users

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/users/me` | Your profile |
| `PATCH` | `/api/users/me` | Update your profile |

### Trips

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/trips` | Trips you belong to |
| `POST` | `/api/trips` | Create a trip. You become its owner |
| `GET` | `/api/trips/{id}` | One trip |
| `PATCH` | `/api/trips/{id}` | Update trip settings (Admin) |
| `DELETE` | `/api/trips/{id}` | Delete a trip (Owner) |
| `POST` | `/api/trips/{id}/duplicate` | Copy settings, categories and budgets into a new trip |
| `POST` | `/api/trips/{id}/transfer-ownership` | Make another member the owner (Owner). You become an admin |
| `GET` | `/api/trips/{id}/cover` | Cover image |
| `PUT` | `/api/trips/{id}/cover` | Replace the cover image (Admin). JPG, PNG or WebP up to 4 MB |
| `DELETE` | `/api/trips/{id}/cover` | Remove the cover image (Admin) |

### Members

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/trips/{id}/members` | Members, including people who left |
| `PATCH` | `/api/trips/{id}/members/{memberId}` | Change a role (Admin) |
| `DELETE` | `/api/trips/{id}/members/{memberId}` | Remove a member (Admin), or leave the trip yourself |
| `GET` | `/api/trips/{id}/members/{memberId}/activity` | What a member did in this trip (Admin, or your own) |

### Invitations

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/trips/{id}/invitations` | Invitations of a trip (Admin) |
| `POST` | `/api/trips/{id}/invitations` | Invite by email, or create an open link (Admin) |
| `DELETE` | `/api/trips/{id}/invitations/{invitationId}` | Withdraw an invitation (Admin) |
| `GET` | `/api/invitations` | Open invitations sent to your email address |
| `POST` | `/api/invitations/by-id/{id}/accept` | Accept an invitation from your list |
| `POST` | `/api/invitations/by-id/{id}/reject` | Decline an invitation from your list |
| `GET` | `/api/invitations/{token}` | See what an invitation link is for |
| `POST` | `/api/invitations/{token}/accept` | Accept an invitation link |
| `POST` | `/api/invitations/{token}/reject` | Decline an invitation link |

### Categories

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/trips/{id}/categories` | Defaults and the ones this trip added |
| `POST` | `/api/trips/{id}/categories` | Add one to the trip (Admin) |
| `PATCH` | `/api/trips/{id}/categories/{itemId}` | Rename one this trip added (Admin) |
| `DELETE` | `/api/trips/{id}/categories/{itemId}` | Remove one this trip added (Admin) |

### Payment methods

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/trips/{id}/payment-methods` | Defaults and the ones this trip added |
| `POST` | `/api/trips/{id}/payment-methods` | Add one to the trip (Admin) |
| `PATCH` | `/api/trips/{id}/payment-methods/{itemId}` | Rename one this trip added (Admin) |
| `DELETE` | `/api/trips/{id}/payment-methods/{itemId}` | Remove one this trip added (Admin) |

### Budgets

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/trips/{id}/budgets` | Overall, category, shared and your individual budgets with actual spending |
| `POST` | `/api/trips/{id}/budgets` | Plan a budget |
| `PATCH` | `/api/budgets/{id}` | Change a budget |
| `DELETE` | `/api/budgets/{id}` | Remove a budget |

### Expenses

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/trips/{id}/expenses` | Search, filter and sort expenses |
| `POST` | `/api/trips/{id}/expenses` | Add an expense (Editor) |
| `GET` | `/api/expenses/{id}` | One expense with shares, receipts and refunds |
| `PATCH` | `/api/expenses/{id}` | Edit an expense (Admin, or the Editor who added or paid it) |
| `DELETE` | `/api/expenses/{id}` | Delete an expense |
| `POST` | `/api/expenses/{id}/void` | Void an expense: it stays in the history but no longer counts |
| `POST` | `/api/expenses/{id}/refund` | Record a full or partial refund |
| `POST` | `/api/expenses/{id}/attachments` | Attach a receipt. JPG, PNG, WebP or PDF up to 4 MB |
| `GET` | `/api/attachments/{id}` | Receipt file |
| `DELETE` | `/api/attachments/{id}` | Remove a receipt |

### Currency

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/currency/rates` | The rate to use for a date |
| `POST` | `/api/currency/rates` | Enter a rate for a date in one trip (Admin) |
| `GET` | `/api/currency/rates/history` | Stored rates, newest first |
| `PUT` | `/api/trips/{id}/exchange-rate` | Set, lock or unlock the trip rate (Admin) |

### Settlements

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/trips/{id}/settlements` | Balances, suggested payments and repayment history |
| `POST` | `/api/trips/{id}/settlements` | Record a full or partial repayment |
| `POST` | `/api/settlements/{id}/confirm` | Confirm that the money arrived (receiver or Admin) |
| `POST` | `/api/settlements/{id}/cancel` | Cancel a repayment that is still pending |

### Cash wallet

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/trips/{id}/wallets` | Your wallets and the shared ones, with balances |
| `POST` | `/api/trips/{id}/wallets` | Create a cash wallet (Editor) |
| `POST` | `/api/trips/{id}/wallets/exchange` | Exchange cash into a wallet, from another wallet or from outside |
| `PATCH` | `/api/wallets/{id}` | Rename a wallet, or share it with the trip (its owner) |
| `DELETE` | `/api/wallets/{id}` | Delete an empty wallet (its owner) |
| `GET` | `/api/wallets/{id}/transactions` | Transactions with the running balance, newest first |
| `POST` | `/api/wallets/{id}/transactions` | Deposit or withdraw cash |
| `DELETE` | `/api/cash-transactions/{id}` | Undo a deposit, withdrawal or exchange |

### Shopping calculator

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/trips/{id}/shopping` | Your shopping list with totals and what is left of the shopping budget |
| `POST` | `/api/trips/{id}/shopping` | Add a product (Editor). Discount, tax and final price are computed |
| `PATCH` | `/api/shopping/{id}` | Change a product |
| `DELETE` | `/api/shopping/{id}` | Remove a product |
| `POST` | `/api/shopping/{id}/purchase` | Mark as bought: records a personal shopping expense |

### Transportation

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/trips/{id}/transport` | Transport expenses with totals per mode |
| `POST` | `/api/trips/{id}/transport` | Add a transport expense (Editor) |
| `PATCH` | `/api/transport/{id}` | Change mode, provider or route |

### Dashboard

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/trips/{id}/dashboard` | Summary cards and chart data |

### Reports

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/trips/{id}/reports/{type}` | A report as columns, rows and totals |
| `GET` | `/api/trips/{id}/reports/{type}/export` | Download a report as PDF, XLSX or CSV |

### Notifications

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/notifications` | Your notifications, newest first, with the unread count |
| `POST` | `/api/notifications/read` | Mark all as read |
| `POST` | `/api/notifications/{id}/read` | Mark one as read |

### Audit log

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/trips/{id}/audit-logs` | Who changed what |

### Application settings

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/settings` | Application settings the client needs |
| `GET` | `/api/health` | Liveness and database check |
