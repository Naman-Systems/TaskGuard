# TaskGuard

A durable background job queue built from scratch on PostgreSQL. No BullMQ, no Celery — just `SELECT FOR UPDATE SKIP LOCKED` and raw SQL.

## What it does

- Jobs survive worker crashes (visibility timeout sweeper reclaims stuck jobs)
- Multiple workers run concurrently without double-processing any job
- Failed jobs retry with exponential backoff
- Permanently failed jobs land in a dead-letter queue with replay support
- Idempotency keys prevent duplicate side effects

## Quick start

```bash
cp .env.example .env
docker-compose up -d

# run migrations
docker-compose exec db psql -U postgres -d taskguard -f /migrations/001_create_jobs.sql
docker-compose exec db psql -U postgres -d taskguard -f /migrations/002_create_dead_letter.sql

# seed test jobs
node scripts/seed_jobs.js

# inspect queue
curl http://localhost:3000/queue/stats
```

## API

| Endpoint | Description |
|----------|-------------|
| `POST /jobs/enqueue` | Enqueue a new job |
| `GET /queue/stats` | Queue depth, in-flight, dead-letter counts |
| `GET /queue/dead-letter` | List failed jobs |
| `POST /queue/dead-letter/:id/replay` | Re-enqueue a failed job |

## Scale workers

```bash
docker-compose up --scale worker=3
```

## Stack

- Node.js 20 + Express
- PostgreSQL 16 (no ORM, raw `pg`)
- Docker Compose
