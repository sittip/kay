# Japan Trip Expense Calculator

An installable web app for groups traveling to Japan: budget in baht, pay in yen, split fairly, settle with few payments.

## Run it

```sh
cp docker/.env.example docker/.env      # fill in the two secrets
docker compose -f docker/docker-compose.yml up --build
```

Open http://localhost:8080. Confirmation emails land in http://localhost:8025.

## Develop

```sh
npm ci
docker compose -f docker/docker-compose.yml up -d db mail auth
npm run build                           # shared packages first
cp .env.example .env                    # see below
npm run db:migrate                      # needs DATABASE_URL in the shell
npm run dev:api                         # http://localhost:3000/api/docs
npm run dev:web                         # http://localhost:5173
```

For the local containers set in `.env`: `DATABASE_URL` with the password from `docker/.env`, `SUPABASE_URL` and `SUPABASE_AUTH_URL` = `http://localhost:9999`, `SUPABASE_JWT_SECRET` = `JWT_SECRET` from `docker/.env`, `SUPABASE_JWT_ISSUER=http://auth:9999`, `STORAGE_DRIVER=local`, `SMTP_URL=smtp://127.0.0.1:1025`.

## Test

| Command | Needs |
| --- | --- |
| `npm run test:unit` | nothing |
| `npm run test:int` | PostgreSQL in `TEST_DATABASE_URL`; creates and drops its own databases |
| `npm run test:e2e` | the `db`, `mail` and `auth` containers and `npm run build` |

## Documentation

[Architecture](docs/architecture.md), [database](docs/database.md), [ER diagram](docs/er-diagram.md), [API](docs/api-specification.md), [workflows](docs/workflow.md), [deployment](docs/deployment.md), [build phases](docs/phases.md)
