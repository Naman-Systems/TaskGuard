# TaskGuard

> A durable background job queue built from scratch — no BullMQ, no Celery, just PostgreSQL and raw SQL.

TaskGuard is what you build when you want to understand what every job queue framework hides from you: distributed locking with `SELECT FOR UPDATE SKIP LOCKED`, crash recovery via visibility timeouts, exponential backoff with jitter, dead-letter queues, and idempotency that survives replay.

---

## How it works

```
POST /jobs/enqueue
        │
        ▼
  ┌─────────────┐        INSERT INTO jobs
  │   API       │ ──────────────────────────────────────────┐
  │  (Express)  │                                           │
  └─────────────┘                                           ▼
                                                    ┌──────────────┐
                                                    │  PostgreSQL  │
  ┌─────────────┐   SELECT FOR UPDATE SKIP LOCKED   │  jobs table  │
  │  Worker 1   │ ◄─────────────────────────────────┤              │
  └──────┬──────┘                                   └──────────────┘
         │                                                  ▲
  ┌─────────────┐   SELECT FOR UPDATE SKIP LOCKED           │
  │  Worker 2   │ ◄─────────────────────────────────────────┘
  └─────────────┘
         │
         ├─ success       → UPDATE status = 'completed'
         ├─ failure + retries left → UPDATE status = 'pending', scheduled_at = now + backoff
         └─ failure + no retries  → INSERT dead_letter_jobs, DELETE from jobs
```

Workers claim jobs inside a single `BEGIN/COMMIT` transaction. `SKIP LOCKED` means two workers never grab the same job — no coordination layer needed beyond the database itself.

---

## Features

| Feature | How |
|---------|-----|
| **Durable** | Jobs live in PostgreSQL. A process crash never loses a job. |
| **Priority + scheduled** | `ORDER BY priority DESC, scheduled_at ASC` in the claim query. |
| **Exponential backoff** | `BASE * 2^attempt` with ±25% jitter to prevent retry storms. |
| **Dead-letter queue** | Jobs that exhaust retries move to `dead_letter_jobs` for inspection and replay. |
| **Visibility timeout** | Sweeper reclaims jobs locked by crashed workers after a configurable timeout. |
| **Idempotency** | Two layers: `idempotency_key` on the job + `dedup_key` inside handlers. |
| **Inspect API** | Queue stats, dead-letter list, and one-click replay via HTTP. |
| **Multi-worker** | `docker-compose up --scale worker=3` — each container gets a unique ID automatically. |

---

## Quick start

```bash
git clone https://github.com/NamanBharsakale/TaskGuard.git
cd TaskGuard
cp .env.example .env
docker-compose up -d
```

Run migrations:
```bash
docker-compose exec db psql -U postgres -d taskguard -f /migrations/001_create_jobs.sql
docker-compose exec db psql -U postgres -d taskguard -f /migrations/002_create_dead_letter.sql
docker-compose exec db psql -U postgres -d taskguard -f /migrations/003_create_side_effects.sql
docker-compose exec db psql -U postgres -d taskguard -f /migrations/004_add_dead_letter_indexes.sql
docker-compose exec db psql -U postgres -d taskguard -f /migrations/005_jobs_status_index.sql
docker-compose exec db psql -U postgres -d taskguard -f /migrations/006_side_effects_dedup_key.sql
```

Or use the migrate script (requires local Node.js + `.env` pointing to the DB):
```bash
npm install
node scripts/migrate.js
```

Seed and inspect:
```bash
node scripts/seed_jobs.js
curl http://localhost:3000/queue/stats
```

---

## API reference

### `POST /jobs/enqueue`

Enqueue a new job. If `idempotency_key` already exists, returns the existing job — no duplicate created.

```bash
curl -X POST http://localhost:3000/jobs/enqueue \
  -H 'Content-Type: application/json' \
  -d '{
    "type": "send_email",
    "payload": { "to": "user@example.com", "subject": "Hello" },
    "priority": 5,
    "scheduled_at": "2025-06-01T10:00:00Z",
    "max_attempts": 3,
    "idempotency_key": "welcome-user-42"
  }'
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `type` | string | ✅ | Handler name (`send_email`, `idempotent_write`, …) |
| `payload` | object | ✅ | Arbitrary JSON passed to the handler |
| `priority` | integer | — | −100 to 100, higher runs first (default: `0`) |
| `scheduled_at` | ISO 8601 | — | Run no earlier than this time (default: now) |
| `max_attempts` | integer | — | 1–20 (default: `3`) |
| `idempotency_key` | string | — | At most 255 chars; prevents duplicate enqueue |

**Responses:** `201` new job created · `200` duplicate key, existing job returned · `400` validation error

---

### `GET /queue/stats`

```bash
curl http://localhost:3000/queue/stats
```

```json
{
  "pending": 12,
  "running": 2,
  "scheduled": 5,
  "completed": 847,
  "failed": 0,
  "dead_letter": 3
}
```

---

### `GET /queue/dead-letter`

```bash
curl http://localhost:3000/queue/dead-letter
```

Returns the 100 most recent dead-letter jobs ordered by `failed_at DESC`.

---

### `POST /queue/dead-letter/:id/replay`

Re-enqueues a dead-letter job with a fresh attempt count and a new UUID.

```bash
curl -X POST http://localhost:3000/queue/dead-letter/<uuid>/replay
```

**Response:** `201 { "job_id": "new-uuid", "status": "pending" }` · `404` if not found

---

## Job lifecycle

```
[pending] ──► [running] ──► [completed]
                  │
                  ├─ failure, retries left ──► [pending] (scheduled_at = now + backoff)
                  │
                  └─ failure, no retries  ──► [dead_letter_jobs]
                                                      │
                                                   replay ──► [pending]

[running] older than VISIBILITY_TIMEOUT_SEC ──► sweeper ──► [pending]
```

---

## Backoff schedule

Default: `BASE=5s`, `MAX=300s`, `max_attempts=3`

| Attempt | Base delay | With ±25% jitter |
|---------|-----------|-----------------|
| 1 | 5 s | 3.75 s – 6.25 s |
| 2 | 10 s | 7.5 s – 12.5 s |
| 3 | 20 s | 15 s – 25 s |

After attempt 3 → **dead-letter**.

---

## Adding a job type

1. Create `src/handlers/your_type.js` — export an `async function(job) {}`
2. Register it in `src/worker/execute.js`
3. Make it **idempotent** — it may run more than once

```js
// src/handlers/resize_image.js
async function resizeImage(job) {
  const { imageId, width } = job.payload;
  const already = await db.query('SELECT id FROM resized WHERE image_id=$1 AND width=$2', [imageId, width]);
  if (already.rows.length) return;           // idempotent guard
  await sharp(imageId).resize(width).save(); // actual work
}
module.exports = resizeImage;
```

---

## Configuration

All settings via environment variables — see `.env.example`.

| Variable | Default | Description |
|----------|---------|-------------|
| `DATABASE_URL` | — | PostgreSQL connection string |
| `PORT` | `3000` | API listen port |
| `WORKER_ID` | `hostname-pid` | Unique worker identity (auto-derived in Docker) |
| `POLL_INTERVAL_MS` | `1000` | How often each worker polls for new jobs |
| `VISIBILITY_TIMEOUT_SEC` | `120` | Seconds before a stuck running job is reclaimed |
| `SWEEP_INTERVAL_MS` | `30000` | How often the sweeper checks for stuck jobs |
| `BASE_RETRY_DELAY_MS` | `5000` | Base delay for exponential backoff |
| `MAX_RETRY_DELAY_MS` | `300000` | Cap for retry delay (5 min) |

---

## Scale workers

```bash
docker-compose up --scale worker=3
```

Three workers poll independently. `SELECT FOR UPDATE SKIP LOCKED` guarantees no job is processed by two workers simultaneously. Each container's hostname becomes its `WORKER_ID` automatically.

---

## Test scripts

| Script | What it verifies |
|--------|-----------------|
| `node scripts/seed_jobs.js` | Enqueues sample jobs (email, idempotent write, scheduled) |
| `node scripts/test_retry.js` | Watches a failing job exhaust retries and land in dead-letter |
| `node scripts/test_sweeper.js` | Inserts a stuck running job; sweeper reclaims it |
| `node scripts/test_replay.js` | Full end-to-end: fail → dead-letter → replay → pending |
| `node scripts/test_idempotency.js` | Proves no double-write across re-run and replay |
| `node scripts/test_multi_worker.js` | 20 jobs across 3 workers — every job processed exactly once |
| `node scripts/inspect_dead_letter.js` | CLI viewer for dead-letter contents |

---

## Stack

- **Node.js 20** + **Express 4** — API and worker processes
- **PostgreSQL 16** — the queue itself (`pg` library, no ORM)
- **Docker Compose** — local development and multi-worker testing
- **Railway** — production deployment target

---

## Project structure

```
src/
  api/
    index.js              Express app
    routes/enqueue.js     POST /jobs/enqueue
    routes/inspect.js     GET/POST queue inspection + replay
  worker/
    index.js              Poll loop entry point
    claim.js              SELECT FOR UPDATE SKIP LOCKED
    execute.js            Job type → handler dispatch
    retry.js              Backoff + dead-letter move
    sweeper.js            Visibility timeout reclaim
  handlers/
    send_email.js         Sample handler
    idempotent_write.js   Idempotency demo
    failing_job.js        Always fails (for testing)
  db.js                   pg Pool singleton
migrations/               SQL files, numbered in order
scripts/                  Operational + test scripts
```
