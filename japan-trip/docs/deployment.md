# Deployment

## Vercel and Supabase

One Vercel project serves both the app and the API from one address, so there is no CORS and the session cookie stays first-party.

### 1. Vercel project

1. Import the repository and set **Root Directory** to `japan-trip`.
2. In the project's **Storage** tab, create a **Supabase** database and connect it to Production. This adds the database addresses and keys by itself.
3. Add these variables for Production:

| Variable | Value |
| --- | --- |
| `WEB_URL` | `https://your-address` |
| `DATABASE_SSL` | `true` |
| `DATABASE_POOL_MAX` | `3` |
| `SMTP_URL`, `MAIL_FROM` | Optional, for invitation emails |

With a Supabase project made elsewhere, also set `DATABASE_URL` (transaction pooler, port 6543), `DATABASE_MIGRATION_URL` (session pooler, port 5432), `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY`. Never give the secret key a `VITE_` name. Projects that sign tokens with a shared secret also need `SUPABASE_JWT_SECRET`.

The certificates of Supabase's database servers are included; `DATABASE_SSL_CA` replaces them.

### 2. Supabase settings

1. **Authentication > Sign In / Providers > Email**: keep **Confirm email** switched on. Invitations are matched by email address, so an unconfirmed address must not be able to sign in.
2. **Authentication > URL Configuration**: Site URL = your address, Redirect URLs = `https://your-address/**`.
3. **Authentication > Emails > SMTP**: set your own mail server. Supabase's built-in one is for testing: it sends only to members of your Supabase organization, and only a few emails an hour. Until this is done, other people cannot register.
4. **Authentication > Rate Limits**: Supabase sees the API's address, not each visitor's. Raise the sign-in and token limits to suit your number of users; the API has its own limits per visitor.

The storage bucket is created as private with the first upload.

A production build applies pending migrations and stops if one fails. Preview builds never migrate. Give previews their own Supabase project, or they will use production data.

### 3. Check

- `https://your-address/api/health` answers `{"status":"ok"}`.
- Register, confirm by email, create a trip, add a receipt.
- On a phone: install from the browser menu, or with Share > Add to Home Screen on iPhone.

## Docker

```sh
cp docker/.env.example docker/.env      # fill in the two secrets
docker compose -f docker/docker-compose.yml up --build
```

App: http://localhost:8080. Emails sent by the app: http://localhost:8025. The compose file is for one machine and catches all email. For a public server, put a TLS proxy in front, set `WEB_URL` to the https address, `TRUST_PROXY=2` on the API (your proxy and nginx), make nginx pass on the visitor's address, and set a real SMTP server on the `auth` and `api` services.

## Operation

- **Backups**: Supabase daily backups, or `pg_dump` of the schemas `auth` and `jtrip`. Receipts are in the storage bucket and need their own copy.
- **Rolling back**: promote the previous Vercel deployment. The database is not rolled back with it, so a migration must keep working with the previous version of the app.
- **Market rates down**: the app keeps working; it asks for a rate when none is stored for the date.
