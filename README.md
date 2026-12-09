# DefCoin One

## Run the frontend locally

### Prerequisites

- [Node.js](https://nodejs.org/) 26, the version Vercel builds with. With nvm: `nvm install 26`.
- [pnpm](https://pnpm.io/installation): `npm install -g pnpm`. Any recent pnpm works, since it
  switches to the version pinned in `frontend/package.json`.

### Start the app

From the repo root:

```bash
cd frontend
pnpm install
pnpm dev
```

The app listens on <http://localhost:5173> and reloads when you change the code. Stop it with `Ctrl+C`.

Requests to `/api` are forwarded to the backend on <http://127.0.0.1:8000>, so start the backend too
(see below). Logging in needs its database tables and `APP_PASSWORD_HASH`. The session cookie is
`Secure`: Chrome and Firefox accept it on `http://localhost`, Safari may not.

### The API client

`frontend/openapi.json` is the contract with the backend. After changing the API, from `backend/`:

```bash
uv run python -m app.cli export-openapi
```

Commit the file. `pnpm dev`, `build`, `typecheck` and `test` generate the typed client in
`src/client/` from it (`pnpm generate` does only that). A backend test fails if it is out of date.

### Run the checks

From `frontend/`:

```bash
pnpm format      # format and apply safe lint fixes
pnpm lint        # report only
pnpm typecheck
pnpm test
```

### Build for production

```bash
pnpm build       # type checks, then writes dist/
pnpm preview     # serves dist/ on http://localhost:4173
```

`pnpm preview` sends the headers from `vercel.json` and proxies `/api` like `pnpm dev`. To log in
through it, start the backend with `ALLOWED_ORIGINS=http://localhost:4173`.

### Add a component

Components come from [shadcn/ui](https://ui.shadcn.com/) on Base UI and are copied into
`src/components/ui/`:

```bash
pnpm exec shadcn add dialog
```

## Run the backend locally

### Prerequisites

- [uv](https://docs.astral.sh/uv/getting-started/installation/), which also downloads Python 3.14 if you don't have it:

  ```bash
  curl -LsSf https://astral.sh/uv/install.sh | sh
  ```

- Docker with Compose, for the local database (`start.sh`) and to run the container.

### Connect the database

In the PlanetScale dashboard, create a role for the app with only the `pg_read_all_data` and
`pg_write_all_data` permissions. Don't use the default `postgres` role. Then, from `backend/`:

```bash
cp .env.example .env   # git-ignored
```

Set `DATABASE_URL` in `.env`, using the role's user (`role.branch_id`), password and host, with
port `6432`:

```
DATABASE_URL=postgresql://ROLE.BRANCH_ID:PASSWORD@HOST:6432/postgres
```

### Create the tables

Run the scripts in `backend/migrations/` once, by hand, with a role that can create tables. See
[backend/migrations/README.md](backend/migrations/README.md).

### Set up login

From `backend/`:

```bash
uv sync --locked
uv run python -m app.cli hash-password      # asks for the password, prints its hash
uv run python -m app.cli generate-api-key   # prints a key for scripts, and its hash
```

Put the two hashes in `.env` as `APP_PASSWORD_HASH` (in single quotes) and `API_KEY_HASH`. Keep
the password and the API key in your password manager; neither can be recovered from its hash.
Production uses its own values, set as secrets on the GitHub `production` environment (without
quotes).

Changing the password does not end existing sessions. To end them all, run
`DELETE FROM sessions;` on the database.

### Start the app

With Docker running, from the repo root:

```bash
cd backend
uv sync --locked
./start.sh
```

`start.sh` runs the app against a local Postgres, not PlanetScale:

- Starts the database in `compose.yaml` on `127.0.0.1:5433`.
- Runs any scripts in `migrations/` that the local database hasn't run.
- Starts the app with `DATABASE_URL` pointing at the local database. This overrides `.env`, so
  you don't need to change it. All other values, including R2, still come from `.env`.

The local database starts empty. If `.env` has the production R2 values, images you paste are
uploaded to the production bucket, but only the local database records them.

The data is kept in a Docker volume. `docker compose stop` stops the database;
`docker compose down -v` deletes it and its data. Both run from `backend/`.

To run against the `DATABASE_URL` in `.env` instead:

```bash
ENVIRONMENT=development uv run --env-file .env uvicorn app.main:app --reload
```

The app listens on <http://127.0.0.1:8000> and reloads when you change the code. Stop it with `Ctrl+C`.

In a second terminal:

```bash
curl http://127.0.0.1:8000/api/v1/healthz   # {"status":"ok"}

read -rs API_KEY   # paste the key; it stays out of your shell history
curl -H "Authorization: Bearer $API_KEY" http://127.0.0.1:8000/api/v1/status
```

Every route except `/api/v1/healthz` and `/api/v1/auth/login` needs the API key or a session
cookie. To try the cookie:

```bash
read -rs PASSWORD
curl -c cookies.txt -H 'Origin: http://localhost:5173' -H 'Content-Type: application/json' \
  -d "{\"password\":\"$PASSWORD\"}" http://localhost:8000/api/v1/auth/login
curl -b cookies.txt http://localhost:8000/api/v1/auth/session
rm cookies.txt
```

If the database status is `error`, the app's terminal shows the reason.

Interactive API docs are at <http://127.0.0.1:8000/docs>.

| Variable | Values | Default |
|---|---|---|
| `ENVIRONMENT` | `development`, `production` | `production`, which turns off `/docs` and `/openapi.json` |
| `DATABASE_URL` | `postgresql://…` | none; `/api/v1/status` reports `not_configured` |
| `APP_PASSWORD_HASH` | Argon2id hash | none; login returns 503 |
| `API_KEY_HASH` | SHA-256 in hex | none; API key access is off |
| `ALLOWED_ORIGINS` | comma-separated origins | local origins in development, none in production |

### Run the checks

From `backend/`:

```bash
uv run ruff format
uv run ruff check --fix
uv run mypy
uv run pytest
```

Tests that need a real Postgres are skipped unless `TEST_DATABASE_URL` is set. CI sets it. They
create and drop their own schema. For a throwaway local server:

```bash
docker run -d --rm --name defcoin-test-pg -e POSTGRES_PASSWORD=postgres -p 127.0.0.1:55432:5432 postgres:18
TEST_DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:55432/postgres?sslmode=disable' uv run pytest
docker stop defcoin-test-pg
```

### Run the container

This builds the same image DigitalOcean builds. It runs in production mode, so `/docs` returns 404. From the repo root:

```bash
docker build -t defcoin-api backend
docker run --rm -p 8080:8080 defcoin-api
```

Then open <http://127.0.0.1:8080/api/v1/healthz>.