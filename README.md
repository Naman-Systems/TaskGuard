# TaskGuard
A durable job queue system built from scratch where workers pull jobs that survive crashes, support priorities and scheduling, retry with exponential backoff, and failed jobs move to a dead-letter queue for inspection and replay — no Celery, no Sidekiq, no BullMQ.
