<div align="center">

# TaskGuard

**A durable background job queue built from scratch with just PostgreSQL and raw SQL.**
No BullMQ. No Celery. No Redis. Just `SELECT … FOR UPDATE SKIP LOCKED` and careful failure handling.

![Node.js](https://img.shields.io/badge/Node.js-20-339933?logo=node.js&logoColor=white)
![Express](https://img.shields.io/badge/Express-4-000000?logo=express&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)

[Quick start](#quick-start) · [How it works](#how-it-works) · [API](#api-reference) · [Design decisions](#design-decisions) · [Guarantees](#guarantees-and-limitations)

</div>

---

## Why this exists

Job queue frameworks hide the hard parts. TaskGuard implements them by hand so every mechanism is visible and testable:

- **Safe concurrent claiming** with row locks, with no coordinator process
- **Crash recovery** through visibility timeouts
- **Retry storms avoided** with exponential backoff and jitter
- **Poison jobs quarantined** in a dead-letter queue with one-call replay
- **Idempotency that survives retries, sweeps and replays**

Everything lives in one database, so enqueueing a job can share a transaction with your application data.

---

## Features

| Feature | How it works |
|---------|--------------|
| **Durable** | Jobs live in PostgreSQL. A process crash never loses a job. |
| **Priority + scheduling** | Claim query orders by `priority DESC, scheduled_at ASC`. |
| **Exponential backoff** | `BASE * 2^(attempt-1)` capped at `MAX`, with ±25% jitter. |
| **Dead-letter queue** | Jobs that exhaust retries move to `dead_letter_jobs` for inspection and replay. |
| **Visibility timeout** | A sweeper reclaims jobs held by crashed workers after a configurable timeout. |
| **Two-layer idempotency** | `idempotency_key` dedupes enqueues; `dedup_key` dedupes side effects inside handlers. |
| **Inspect API** | Queue stats, dead-letter listing and replay over HTTP. |
| **Horizontal scaling** | `docker-compose up --scale worker=3`. Each container derives a unique worker ID. |

---

## How it works

```mermaid
flowchart LR
    C[Client] -->|POST /jobs/enqueue| A[API · Express]
    A -->|INSERT| DB[(PostgreSQL<br/>jobs table)]
    W1[Worker 1] -->|claim: FOR UPDATE SKIP LOCKED| DB
    W2[Worker 2] -->|claim: FOR UPDATE SKIP LOCKED| DB
    W3[Worker N] -->|claim: FOR UPDATE SKIP LOCKED| DB
    S[Sweeper] -->|reclaim stale running jobs| DB
    DB -.->|retries exhausted| DLQ[(dead_letter_jobs)]
    A -->|GET stats · replay| DB
```

Workers claim a job inside a single `BEGIN … COMMIT` transaction. `SKIP LOCKED` makes a second worker skip rows another worker has locked instead of waiting on them, so two workers never grab the same job and no coordination layer is needed beyond the database.

### Job lifecycle

```mermaid
stateDiagram-v2
    [*] --> pending: enqueue
    pending --> running: claimed by worker
    running --> completed: handler succeeds
    running --> pending: fails, retries left<br/>(scheduled_at = now + backoff)
    running --> dead_letter: fails, no retries left
    running --> pending: sweeper<br/>(older than VISIBILITY_TIMEOUT_SEC)
    dead_letter --> pending: replay (new UUID, attempts reset)
    completed --> [*]
```

---

## Quick start

**Prerequisites:** Docker and Docker Compose. Node.js 20 is only needed for the helper scripts.

```bash
git clone https://github.com/NamanBharsakale/TaskGuard.git
cd TaskGuard
cp .env.example .env
docker-compose up -d
```

**Run migrations**

```bash
npm install
node scripts/migrate.js        # needs .env pointing at the DB
```

<details>
<summary>Or apply the SQL files manually</summary>

```bash
for f in 001_create_jobs 002_create_dead_letter 003_create_side_effects \
         004_add_dead_letter_indexes 005_jobs_status_index 006_side_effects_dedup_key; do
  docker-compose exec db psql -U postgres -d taskguard -f /migrations/$f.sql
done
```

</details>

**Seed some jobs and look at the queue**

```bash
node scripts/seed_jobs.js
curl http://localhost:3000/queue/stats
```

---

## API reference

### `POST /jobs/enqueue`

Enqueue a job. If `idempotency_key` already exists, the existing job is returned and no duplicate is created.

```bash
curl -X POST http://localhost:3000/jobs/enqueue \
  -H 'Content-Type: application/json' \
  -d '{
    "type": "send_email",
    "payload": { "to": "user@example.com", "subject": "Hello" },
    "priority": 5,
    "scheduled_at": "2026-12-01T10:00:00Z",
    "max_attempts": 3,
    "idempotency_key": "welcome-user-42"
  }'
```

| Field | Type | Required | Description |
|-------|------|:--------:|-------------|
| `type` | string | ✅ | Handler name (`send_email`, `idempotent_write`, …) |
| `payload` | object | ✅ | Arbitrary JSON passed to the handler |
| `priority` | integer | | −100 to 100, higher runs first (default `0`) |
| `scheduled_at` | ISO 8601 | | Run no earlier than this time (default: now) |
| `max_attempts` | integer | | 1–20 (default `3`) |
| `idempotency_key` | string | | Up to 255 chars; prevents duplicate enqueue |

**Responses:** `201` job created · `200` duplicate key, existing job returned · `400` validation error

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

### `GET /queue/dead-letter`

Returns the 100 most recent dead-letter jobs, ordered by `failed_at DESC`.

```bash
curl http://localhost:3000/queue/dead-letter
```

### `POST /queue/dead-letter/:id/replay`

Re-enqueues a dead-letter job with a fresh attempt count and a new UUID.

```bash
curl -X POST http://localhost:3000/queue/dead-letter/<uuid>/replay
```

**Responses:** `201 { "job_id": "<new-uuid>", "status": "pending" }` · `404` not found

---

## Design decisions

### Claiming jobs without double-processing

The heart of the system is one query, run inside a transaction (simplified here; see `src/worker/claim.js` for the real one):

```sql
SELECT id
FROM jobs
WHERE status = 'pending'
  AND scheduled_at <= now()
ORDER BY priority DESC, scheduled_at ASC
LIMIT 1
FOR UPDATE SKIP LOCKED;
```

`FOR UPDATE` locks the chosen row; `SKIP LOCKED` tells every other worker to move on to the next candidate rather than block. The worker then marks the row `running` and commits, and the lock is released.

### Surviving crashes: the visibility timeout

If a worker dies mid-job, the row stays `running` forever. The sweeper periodically finds jobs that have been `running` longer than `VISIBILITY_TIMEOUT_SEC` and returns them to `pending`. Set the timeout **longer than your slowest handler**, or healthy jobs will be reclaimed and run twice.

### Retries that don't stampede

Delays grow exponentially and are randomised by ±25%, so a burst of jobs that failed together (say, a downstream outage) doesn't retry in lockstep.

| Failed attempt | Base delay | With ±25% jitter |
|:---:|:---:|:---:|
| 1 | 5 s | 3.75 – 6.25 s |
| 2 | 10 s | 7.5 – 12.5 s |
| 3 | 20 s | 15 – 25 s |

Defaults: `BASE=5s`, `MAX=300s`, `max_attempts=3`. With `max_attempts=3`, a third failure goes straight to the dead-letter queue, so only the first two delays are used. Raise `max_attempts` to see more of the curve.

### Idempotency at two layers

1. **Enqueue-level:** `idempotency_key` is unique, so a client retrying a request can't create duplicate jobs.
2. **Handler-level:** `dedup_key` is recorded in a side-effects table, so a job that re-runs (after a sweep, retry or replay) doesn't repeat its external effect.

---

## Guarantees and limitations

**Delivery is at-least-once.** A job can run more than once if a worker crashes after doing the work but before marking it complete, or if the sweeper reclaims a slow job. That's why **handlers must be idempotent**.

| Guarantee | Holds because |
|-----------|---------------|
| No two workers hold the same job at once | Row locks with `SKIP LOCKED` |
| No job is lost on crash | State is in PostgreSQL, and the sweeper reclaims stale jobs |
| No duplicate enqueue for the same key | Unique `idempotency_key` |
| Exhausted jobs are never silently dropped | Moved to `dead_letter_jobs`, replayable |

**Current limitations**

- Workers **poll** (`POLL_INTERVAL_MS`), so there is up to one interval of latency on an idle queue.
- A job has no per-handler execution timeout; only the sweeper's visibility timeout bounds it.
- The inspect API ships without authentication. Put it behind a gateway or add auth before exposing it publicly.

---

## Adding a job type

1. Create `src/handlers/your_type.js` and export an `async function (job) {}`.
2. Register it in `src/worker/execute.js`.
3. Make it **idempotent**. It may run more than once.

```js
// src/handlers/resize_image.js
async function resizeImage(job) {
  const { imageId, width } = job.payload;

  const done = await db.query(
    'SELECT 1 FROM resized WHERE image_id = $1 AND width = $2',
    [imageId, width]
  );
  if (done.rows.length) return;               // idempotent guard

  await sharp(imageId).resize(width).save();  // actual work
}

module.exports = resizeImage;
```

---

## Configuration

All settings are environment variables. See `.env.example`.

| Variable | Default | Description |
|----------|---------|-------------|
| `DATABASE_URL` | none | PostgreSQL connection string |
| `PORT` | `3000` | API listen port |
| `WORKER_ID` | `hostname-pid` | Unique worker identity (auto-derived in Docker) |
| `POLL_INTERVAL_MS` | `1000` | How often each worker polls for jobs |
| `VISIBILITY_TIMEOUT_SEC` | `120` | Seconds before a stuck `running` job is reclaimed |
| `SWEEP_INTERVAL_MS` | `30000` | How often the sweeper checks for stuck jobs |
| `BASE_RETRY_DELAY_MS` | `5000` | Base delay for exponential backoff |
| `MAX_RETRY_DELAY_MS` | `300000` | Cap on retry delay (5 min) |

---

## Scaling workers

```bash
docker-compose up --scale worker=3
```

Three workers poll independently, and `SKIP LOCKED` guarantees no job is processed by two of them at once. Each container's hostname becomes its `WORKER_ID`.

---

## Testing

Each script exercises one failure mode end to end against a running stack.

| Script | What it proves |
|--------|----------------|
| `node scripts/seed_jobs.js` | Enqueues sample jobs (email, idempotent write, scheduled) |
| `node scripts/test_retry.js` | A failing job exhausts its retries and lands in the dead-letter queue |
| `node scripts/test_sweeper.js` | A stuck `running` job is reclaimed by the sweeper |
| `node scripts/test_replay.js` | Fail → dead-letter → replay → pending |
| `node scripts/test_idempotency.js` | No double write across re-run and replay |
| `node scripts/test_multi_worker.js` | 20 jobs across 3 workers, each processed exactly once |
| `node scripts/inspect_dead_letter.js` | CLI viewer for dead-letter contents |

---

## Project structure

```
src/
├── api/
│   ├── index.js               Express app
│   └── routes/
│       ├── enqueue.js         POST /jobs/enqueue
│       └── inspect.js         Queue inspection + replay
├── worker/
│   ├── index.js               Poll loop entry point
│   ├── claim.js               SELECT FOR UPDATE SKIP LOCKED
│   ├── execute.js             Job type → handler dispatch
│   ├── retry.js               Backoff + dead-letter move
│   └── sweeper.js             Visibility-timeout reclaim
├── handlers/
│   ├── send_email.js          Sample handler
│   ├── idempotent_write.js    Idempotency demo
│   └── failing_job.js         Always fails (for testing)
└── db.js                      pg Pool singleton
migrations/                    Numbered SQL files
scripts/                       Operational and test scripts
```

---

## Tech stack

- **Node.js 20** + **Express 4**: API and worker processes
- **PostgreSQL 16**: the queue itself, via `pg` with no ORM
- **Docker Compose**: local development and multi-worker testing
- **Railway**: production deployment target

---

## Roadmap

- [ ] `LISTEN/NOTIFY` to wake workers instantly instead of polling
- [ ] Per-job execution timeouts
- [ ] Auth on the inspect API
- [ ] Prometheus metrics (queue depth, retry rate, job latency)
- [ ] Recurring (cron-style) jobs