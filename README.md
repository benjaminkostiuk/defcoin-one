# DefCoin One

## Run the backend locally

### Prerequisites

- [uv](https://docs.astral.sh/uv/getting-started/installation/), which also downloads Python 3.14 if you don't have it:

  ```bash
  curl -LsSf https://astral.sh/uv/install.sh | sh
  ```

- Docker, only if you want to run the container.

### Start the app

From the repo root:

```bash
cd backend
uv sync --locked
ENVIRONMENT=development uv run uvicorn app.main:app --reload
```

The app listens on <http://127.0.0.1:8000> and reloads when you change the code. Stop it with `Ctrl+C`.

In a second terminal:

```bash
curl http://127.0.0.1:8000/                 # {"message":"Hello World"}
curl http://127.0.0.1:8000/api/v1/healthz   # {"status":"ok"}
```

Interactive API docs are at <http://127.0.0.1:8000/docs>.

| Variable | Values | Default |
|---|---|---|
| `ENVIRONMENT` | `development`, `production` | `production`, which turns off `/docs` and `/openapi.json` |

### Run the checks

From `backend/`:

```bash
uv run ruff format
uv run ruff check --fix
uv run mypy
uv run pytest
```

### Run the container

This builds the same image DigitalOcean builds. It runs in production mode, so `/docs` returns 404. From the repo root:

```bash
docker build -t defcoin-api backend
docker run --rm -p 8080:8080 defcoin-api
```

Then open <http://127.0.0.1:8080/api/v1/healthz>.