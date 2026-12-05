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
(see below) when you need data. The hello screen works without it.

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

`pnpm preview` does not apply the rewrites in `vercel.json`.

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

- Docker, only if you want to run the container.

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

### Start the app

From the repo root:

```bash
cd backend
uv sync --locked
ENVIRONMENT=development uv run --env-file .env uvicorn app.main:app --reload
```

`./start.sh` runs the last line for you.

The app listens on <http://127.0.0.1:8000> and reloads when you change the code. Stop it with `Ctrl+C`.

In a second terminal:

```bash
curl http://127.0.0.1:8000/                 # {"message":"Hello World"}
curl http://127.0.0.1:8000/api/v1/healthz   # {"status":"ok"}
curl http://127.0.0.1:8000/api/v1/status    # "database":{"status":"ok",...}
```

If the database status is `error`, the app's terminal shows the reason.

Interactive API docs are at <http://127.0.0.1:8000/docs>.

| Variable | Values | Default |
|---|---|---|
| `ENVIRONMENT` | `development`, `production` | `production`, which turns off `/docs` and `/openapi.json` |
| `DATABASE_URL` | `postgresql://…` | none; `/api/v1/status` reports `not_configured` |

### Run the checks

From `backend/`:

```bash
uv run ruff format
uv run ruff check --fix
uv run mypy
uv run pytest
```

One test needs a real Postgres and is skipped unless `TEST_DATABASE_URL` is set. CI sets it.

### Run the container

This builds the same image DigitalOcean builds. It runs in production mode, so `/docs` returns 404. From the repo root:

```bash
docker build -t defcoin-api backend
docker run --rm -p 8080:8080 defcoin-api
```

Then open <http://127.0.0.1:8080/api/v1/healthz>.