# Architecture

```mermaid
flowchart LR
  subgraph Device
    PWA[React PWA<br/>app shell cached, no trip data]
  end
  subgraph Server
    API[NestJS API<br/>modular monolith]
    Engine[financial-engine]
  end
  subgraph Supabase
    Auth[Auth]
    DB[(PostgreSQL<br/>schema jtrip, RLS)]
    Files[(Storage<br/>private bucket)]
  end
  FX[Frankfurter<br/>market rates]
  PWA -- "/api, same origin" --> API
  API --> Engine
  API --> Auth
  API -- "as jtrip_api + user id" --> DB
  API -- secret key --> Files
  API --> FX
```

## Repository

| Folder | Content |
| --- | --- |
| `apps/web` | React 19, Vite, Tailwind, Radix-based components in the shadcn/ui style, TanStack Query, Recharts |
| `apps/api` | NestJS modules: auth, users, trips, members, invitations, categories, payment-methods, budgets, currency, expenses, settlements, wallets, shopping, transport, dashboard, reports, notifications, audit, settings |
| `packages/shared-types` | Enums and response types used by both sides |
| `packages/validation` | Zod schemas used by both sides: the form and the endpoint check the same rules |
| `packages/financial-engine` | Pure decimal arithmetic: conversion, splitting, refunds, balances, budgets, shopping prices |
| `database` | SQL migrations, reference data, generated `schema.sql` |

This folder is independent of the inventory app elsewhere in the repository: own packages, own lockfile, own CI workflow, own database schema.

## Decisions

**The browser talks only to our API.** It has no Supabase key at all, so there is no key to leak and no second way to the data. The access token stays in memory; the refresh token is an HttpOnly cookie. Nothing secret is in local storage.

**Permissions are checked twice.** The service checks the role. Then every query of a user runs in a transaction as the restricted database role `jtrip_api`, with the user's id set, so row level security applies as well. A forgotten check in the code still returns nothing. A few operations need more than one user may do (accepting an invitation, transferring ownership); they are marked `asSystem` in the code.

**The server computes all money.** The form shows a preview made by the same engine, but sends only what was typed. Shares are recalculated, and a deferred database trigger refuses a transaction whose shares do not add up to the expense.

**Decimals, not floats.** `NUMERIC` in the database, decimal strings on the wire, `decimal.js` in between. What is left after rounding goes to the largest remainder, so shares always add up exactly.

**History does not move.** Each expense stores its own rate and converted amount. Changing the trip rate affects new expenses only.

**Concurrency.** Money operations of a trip take a lock for that trip, so two people cannot spend the same cash or settle the same debt twice. Expense edits also use a version number.

**Online only.** The service worker caches the app shell and never an API answer. Reads pause while offline and are repeated afterwards. Writes are refused at once and never queued: buttons are disabled, and the API client rejects them as a second guard.

**Private things are private to everyone.** A personal expense, private wallet, shopping list or individual budget is not visible to the trip owner either, including in reports and the activity log. A personal expense paid from a shared wallet shows its amount there as "Private expense", because the balance would not add up otherwise.

## Known limits

- Exports hold the text in the languages of the bundled fonts: Latin, Thai and Japanese.
- Notifications are in the app. Only invitations are also emailed, and only when `SMTP_URL` is set.
- The interface is in English.
- Rate limits are counted per server instance. On Vercel the platform firewall is the right place for a global limit.
