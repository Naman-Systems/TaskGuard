# Deployment Guide

TaskGuard is designed to run as two separate services — **api** and **worker** — backed by a single PostgreSQL instance. This guide covers deployment on Railway (primary target) and a generic Docker/VPS path.

---

## Architecture overview

```
Internet
    │
    ▼
[ API service ]  ← POST /jobs/enqueue, GET /queue/stats, replay
    │
    │  shared DATABASE_URL
    ▼
[ PostgreSQL ]
    ▲
    │  shared DATABASE_URL
[ Worker service(s) ]  ← poll loop + sweeper
```

The API and worker are stateless processes. Scale either independently. Only the database holds state.

---

## Option A — Railway (recommended)

Railway can run both services from the same GitHub repository using separate start commands.

### 1. Create a Railway project

1. Go to [railway.app](https://railway.app) and sign in.
2. Click **New Project → Deploy from GitHub repo**.
3. Select `NamanBharsakale/TaskGuard`.

### 2. Add a PostgreSQL database

Inside your project:
1. Click **+ New → Database → Add PostgreSQL**.
2. Railway provisions a Postgres 16 instance and injects `DATABASE_URL` automatically.

### 3. Deploy the API service

Railway auto-detects the repo. Configure the service:

| Setting | Value |
|---------|-------|
| **Start command** | `node src/api/index.js` |
| **Root directory** | `/` |
| **Port** | `3000` (Railway auto-exposes this) |

Add environment variables in the Railway dashboard:

```
PORT=3000
NODE_ENV=production
```

`DATABASE_URL` is injected by Railway from the Postgres service — no manual entry needed.

### 4. Deploy the worker service

Click **+ New → Empty Service** in the same project.

| Setting | Value |
|---------|-------|
| **Start command** | `node src/worker/index.js` |
| **Root directory** | `/` |

Add environment variables:

```
NODE_ENV=production
WORKER_ID=railway-worker-1
VISIBILITY_TIMEOUT_SEC=120
SWEEP_INTERVAL_MS=30000
BASE_RETRY_DELAY_MS=5000
MAX_RETRY_DELAY_MS=300000
POLL_INTERVAL_MS=1000
```

Railway injects `DATABASE_URL` automatically.

### 5. Run migrations

Open the Railway dashboard → select the **API** service → **Shell** tab:

```bash
node scripts/migrate.js
```

Or run migrations via the Postgres service's shell directly in Railway.

### 6. Verify

Railway provides a public URL for the API service (e.g., `https://taskguard-api.up.railway.app`).

```bash
curl https://taskguard-api.up.railway.app/queue/stats
```

### 7. Scale workers on Railway

Add another **Empty Service** with the same worker start command, or use Railway's replica count setting if available on your plan. Each worker uses its hostname as `WORKER_ID` by default.

---

## Option B — VPS / Docker Compose in production

For a single VPS (DigitalOcean, Hetzner, Linode, etc.).

### 1. Provision the server

Minimum specs for light workloads:
- **2 vCPU, 2 GB RAM** (1 GB is workable for dev)
- Ubuntu 22.04 or Debian 12
- Docker + Docker Compose installed

```bash
# Install Docker
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER
newgrp docker

# Install Docker Compose plugin
sudo apt install docker-compose-plugin
```

### 2. Clone and configure

```bash
git clone https://github.com/NamanBharsakale/TaskGuard.git
cd TaskGuard
cp .env.example .env
```

Edit `.env` with production values:

```env
DATABASE_URL=postgresql://postgres:STRONG_PASSWORD@db:5432/taskguard
PORT=3000
NODE_ENV=production
WORKER_ID=prod-worker-1
VISIBILITY_TIMEOUT_SEC=120
SWEEP_INTERVAL_MS=30000
BASE_RETRY_DELAY_MS=5000
MAX_RETRY_DELAY_MS=300000
POLL_INTERVAL_MS=1000
```

> **Security:** Change `STRONG_PASSWORD` to a random password (e.g., `openssl rand -hex 32`). Update `docker-compose.yml`'s `POSTGRES_PASSWORD` to match.

### 3. Update docker-compose for production

In `docker-compose.yml`, change the Postgres password to match your `.env`:

```yaml
  db:
    environment:
      POSTGRES_PASSWORD: STRONG_PASSWORD   # match DATABASE_URL
```

Remove the `ports: - '5432:5432'` line from the `db` service — Postgres should not be exposed to the internet in production.

### 4. Build and start

```bash
docker-compose up -d --build
```

### 5. Run migrations

```bash
docker-compose exec db psql -U postgres -d taskguard -f /migrations/001_create_jobs.sql
docker-compose exec db psql -U postgres -d taskguard -f /migrations/002_create_dead_letter.sql
docker-compose exec db psql -U postgres -d taskguard -f /migrations/003_create_side_effects.sql
docker-compose exec db psql -U postgres -d taskguard -f /migrations/004_add_dead_letter_indexes.sql
docker-compose exec db psql -U postgres -d taskguard -f /migrations/005_jobs_status_index.sql
docker-compose exec db psql -U postgres -d taskguard -f /migrations/006_side_effects_dedup_key.sql
```

### 6. Put a reverse proxy in front of the API

Use nginx to terminate TLS and proxy to the API container:

```nginx
server {
    listen 80;
    server_name yourdomain.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    server_name yourdomain.com;

    ssl_certificate     /etc/letsencrypt/live/yourdomain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/yourdomain.com/privkey.pem;

    location / {
        proxy_pass http://localhost:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
```

Install certbot for free TLS:
```bash
sudo apt install certbot python3-certbot-nginx
sudo certbot --nginx -d yourdomain.com
```

### 7. Scale workers

```bash
docker-compose up -d --scale worker=3
```

Each container gets a unique hostname → unique `WORKER_ID`. No config changes needed.

### 8. Deployments (zero-downtime)

```bash
git pull origin main
docker-compose up -d --build --no-deps api
docker-compose up -d --build --no-deps worker
```

`--no-deps` prevents restarting the database. The API and worker restart with new images while the DB stays up.

---

## Environment variables reference

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `DATABASE_URL` | ✅ | — | Full Postgres connection string |
| `PORT` | API only | `3000` | HTTP listen port |
| `NODE_ENV` | — | — | Set to `production` to suppress dev hints |
| `WORKER_ID` | Worker | `hostname-pid` | Unique identity written to `locked_by` |
| `POLL_INTERVAL_MS` | Worker | `1000` | Milliseconds between poll cycles |
| `VISIBILITY_TIMEOUT_SEC` | Worker | `120` | Seconds before a stuck job is reclaimed |
| `SWEEP_INTERVAL_MS` | Worker | `30000` | Milliseconds between sweeper runs |
| `BASE_RETRY_DELAY_MS` | Worker | `5000` | Base backoff delay |
| `MAX_RETRY_DELAY_MS` | Worker | `300000` | Maximum backoff delay (5 min) |

---

## Running migrations safely

Migrations are plain SQL files designed to be **idempotent** — every `CREATE TABLE` uses `IF NOT EXISTS`, every `CREATE INDEX` uses `IF NOT EXISTS`. Running them multiple times is safe.

**Never run migrations against a live production database without a backup:**

```bash
# Backup first
docker-compose exec db pg_dump -U postgres taskguard > backup_$(date +%Y%m%d_%H%M%S).sql

# Then migrate
node scripts/migrate.js
```

---

## Health checks

**API health:**
```bash
curl https://yourdomain.com/queue/stats
# Should return JSON with status counts, not an error
```

**Worker health:**
Check `docker-compose logs worker` — you should see periodic poll output and the sweeper log line every 30s. If the worker is silent for more than a minute, it has likely lost the DB connection.

**Dead-letter growth:**
```bash
curl https://yourdomain.com/queue/dead-letter | jq length
```
If this number is growing, a handler is consistently failing. Inspect `last_error` to diagnose.

---

## Production hardening checklist

Before going live:

- [ ] `POSTGRES_PASSWORD` is a strong random string (not `postgres`)
- [ ] Postgres port `5432` is NOT exposed to the internet
- [ ] API runs behind HTTPS (nginx + certbot or Railway's built-in TLS)
- [ ] Inspect and replay endpoints are behind authentication (API key or VPN)
- [ ] `docker-compose restart: unless-stopped` is set on all services (already done)
- [ ] Database backups scheduled (`pg_dump` via cron or managed backup)
- [ ] `NODE_ENV=production` set on both services
- [ ] Dead-letter queue monitored (`/queue/stats` polled by an alerting system)
- [ ] `VISIBILITY_TIMEOUT_SEC` is longer than your longest expected job duration

---

## Monitoring queue health

Set up a cron job or uptime monitor to poll `/queue/stats` every minute:

```bash
# Example: alert if dead_letter > 10
STATS=$(curl -s https://yourdomain.com/queue/stats)
DL=$(echo $STATS | jq '.dead_letter')
if [ "$DL" -gt 10 ]; then
  echo "Dead-letter queue has $DL jobs — investigate!" | mail -s "TaskGuard Alert" ops@yourcompany.com
fi
```

Or use a purpose-built tool (Datadog, Grafana + Prometheus, Better Uptime) with the stats endpoint as the data source.
