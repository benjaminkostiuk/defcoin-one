# Database scripts

The schema is the numbered scripts in this folder, run by hand in order. `schema_migrations`
records which ones a database has run.

For the local development database, `backend/start.sh` runs the pending scripts for you.

## Rules

- Never edit a script that has run. Add the next number.
- Run a new script before approving the deploy that needs it.
- Keep each change compatible with the code already running.
- Wrap a script in `BEGIN;` and `COMMIT;`, and record its number first, so running it twice
  fails without changing anything.
- Update `app/db/models.py` to match. A test compares the models with these scripts.
