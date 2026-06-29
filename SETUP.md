# Local Setup Guide

This guide walks you through running TaskGuard on your local machine — both the Docker Compose path (recommended) and the bare-metal path (if you prefer running Node and Postgres directly).

---

## Prerequisites

| Tool | Minimum version | Check |
|------|----------------|-------|
| Node.js | 20 | `node --version` |
| npm | 9 | `npm --version` |
| Docker | 24 | `docker --version` |
| Docker Compose | 2.20 | `docker compose version` |
| Git | any | `git --version` |

---

## Option A — Docker Compose (recommended)

Everything runs in containers. You don't need a local Postgres installation.

### 1. Clone and configure

```bash
git clone https://github.com/NamanBharsakale/TaskGuard.git
cd TaskGuard
cp .env.example .env
```

The default `.env.example` values work out of the box for Docker Compose. No edits needed for local development.

### 2. Start all services

```bash
docker-compose up -d
```

This starts three containers:
- **db** — PostgreSQL 16 on port `5432`
- **api** — Express API on port `3000`
- **worker** — background job worker (no exposed port)

The `db` container has a healthcheck — the API and worker wait for Postgres to be fully ready before starting.

### 3. Run migrations

```bash
docker-compose exec db psql -U postgres -d taskguard -f /migrations/001_create_jobs.sql
docker-compose exec db psql -U postgres -d taskguard -f /migrations/002_create_dead_letter.sql
docker-compose exec db psql -U postgres -d taskguard -f /migrations/003_create_side_effects.sql
docker-compose exec db psql -U postgres -d taskguard -f /migrations/004_add_dead_letter_indexes.sql
docker-compose exec db psql -U postgres -d taskguard -f /migrations/005_jobs_status_index.sql
docker-compose exec db psql -U postgres -d taskguard -f /migrations/006_side_effects_dedup_key.sql
```

> **Tip:** The `./migrations` directory is bind-mounted into the `db` container at `/migrations`, so the files are always in sync with your working tree.

### 4. Verify it's working

```bash
curl http://localhost:3000/queue/stats
```

Expected response:
```json
{"pending":0,"running":0,"scheduled":0,"completed":0,"failed":0,"dead_letter":0}
```

### 5. Seed test jobs

```bash
# Install dependencies first (needed for the local scripts)
npm install

node scripts/seed_jobs.js
```

Then watch the worker process them:
```bash
docker-compose logs -f worker
```

### 6. Useful commands

```bash
# View all logs
docker-compose logs -f

# Stop everything (keeps data)
docker-compose down

# Stop everything AND delete the database volume
docker-compose down -v

# Rebuild images after code changes
docker-compose up -d --build

# Scale to 3 workers
docker-compose up -d --scale worker=3

# Open a psql shell
docker-compose exec db psql -U postgres -d taskguard
```

---

## Option B — Bare metal (Node + local Postgres)

Use this if you prefer to run Node and Postgres directly without Docker.

### 1. Install and start PostgreSQL 16

**macOS (Homebrew):**
```bash
brew install postgresql@16
brew services start postgresql@16
createdb taskguard
```

**Ubuntu / Debian:**
```bash
sudo apt update
sudo apt install postgresql-16
sudo systemctl start postgresql
sudo -u postgres createdb taskguard
sudo -u postgres psql -c "CREATE USER postgres WITH PASSWORD 'postgres';"
sudo -u postgres psql -c "GRANT ALL PRIVILEGES ON DATABASE taskguard TO postgres;"
```

**Windows:**
Download and install from [postgresql.org/download/windows](https://www.postgresql.org/download/windows/). Use pgAdmin or psql to create the `taskguard` database.

### 2. Clone and install dependencies

```bash
git clone https://github.com/NamanBharsakale/TaskGuard.git
cd TaskGuard
npm install
```

### 3. Configure environment

```bash
cp .env.example .env
```

Edit `.env` to point to your local Postgres:

```env
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/taskguard
PORT=3000
WORKER_ID=local-worker
VISIBILITY_TIMEOUT_SEC=120
SWEEP_INTERVAL_MS=30000
BASE_RETRY_DELAY_MS=5000
MAX_RETRY_DELAY_MS=300000
POLL_INTERVAL_MS=1000
```

Adjust `DATABASE_URL` to match your Postgres user, password, and host.

### 4. Run migrations

```bash
node scripts/migrate.js
```

You should see:
```
running 001_create_jobs.sql
done    001_create_jobs.sql
running 002_create_dead_letter.sql
...
```

### 5. Start the API

```bash
npm run start:api
# api listening on port 3000
```

### 6. Start the worker (separate terminal)

```bash
npm run start:worker
# worker local-worker starting, poll interval 1000ms
# sweeper started — visibility timeout=120s, sweep interval=30000ms
```

### 7. Verify

```bash
curl http://localhost:3000/queue/stats
node scripts/seed_jobs.js
```

---

## Running the test scripts

All scripts require `DATABASE_URL` in your environment (loaded from `.env` by dotenv).

For scripts that hit the HTTP API (`test_replay.js`, `test_idempotency.js`, `test_multi_worker.js`), the API must be running on `localhost:3000`.

```bash
# Seed sample jobs
node scripts/seed_jobs.js

# Watch retry → dead-letter cycle (worker must be running)
node scripts/test_retry.js

# Insert a stuck running job for the sweeper to reclaim
node scripts/test_sweeper.js

# Full replay flow (API + worker must be running)
node scripts/test_replay.js

# Prove idempotency holds across re-run and replay
node scripts/test_idempotency.js

# 20 jobs across multiple workers — check for double-processing
# (run with docker-compose up --scale worker=3 first)
node scripts/test_multi_worker.js

# CLI dead-letter inspector
node scripts/inspect_dead_letter.js
```

---

## Connecting to the database directly

**Via Docker Compose:**
```bash
docker-compose exec db psql -U postgres -d taskguard

# Useful queries
SELECT status, COUNT(*) FROM jobs GROUP BY status;
SELECT * FROM dead_letter_jobs ORDER BY failed_at DESC LIMIT 10;
SELECT * FROM side_effects ORDER BY created_at DESC LIMIT 10;
```

**Via bare metal:**
```bash
psql postgresql://postgres:postgres@localhost:5432/taskguard
```

---

## Troubleshooting

### `ECONNREFUSED` when connecting to Postgres

The database isn't ready yet. Wait 5–10 seconds and retry. If using Docker, check `docker-compose ps` — the `db` container should show `healthy`.

### `relation "jobs" does not exist`

Migrations haven't been run yet. Follow step 3 of your chosen setup path.

### Worker exits immediately

Check for a missing `DATABASE_URL`. Run `docker-compose logs worker` or check your terminal for the error. The worker process exits on startup DB connection failure.

### Port 3000 already in use

Change `PORT=3001` in `.env` and restart the API. Update any curl commands accordingly.

### `idempotency_key` column does not exist

You're running an older migration. Run all migrations in order (001 through 006).
