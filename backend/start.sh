#!/usr/bin/env bash
# Runs the backend against a local Postgres in Docker. Everything else comes from .env.
set -euo pipefail
cd "$(dirname "$0")"

local_psql() {
  docker compose exec -T db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -qtA "$@"
}

docker compose up -d --wait db

# Apply the scripts this local database hasn't run. Production scripts are still run by hand.
applied=""
if [[ $(local_psql -c "SELECT to_regclass('schema_migrations') IS NOT NULL") == t ]]; then
  applied=$(local_psql -c "SELECT version FROM schema_migrations")
fi
for script in migrations/[0-9]*.sql; do
  name=${script#migrations/}
  if ! grep -qx "$((10#${name%%_*}))" <<<"$applied"; then
    echo "Applying $name"
    local_psql -f - <"$script"
  fi
done

# Variables set here take precedence over the ones in .env.
export ENVIRONMENT=development
export DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5433/postgres?sslmode=disable"
exec uv run --env-file .env uvicorn app.main:app --reload
