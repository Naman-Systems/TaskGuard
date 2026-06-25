📬 Reliable Job Queue with Dead-Letter Recovery
Small Name: QueueX (or JobVault / ReliQueue / TaskGuard)

📌 What It Is

"Build your own background-job engine — everything every framework hides from you"

A durable job queue system built from scratch where workers pull jobs that survive crashes, support priorities and scheduling, retry with exponential backoff, and failed jobs move to a dead-letter queue for inspection and replay — no Celery, no Sidekiq, no BullMQ.

🚫 Why This Isn't a Generic Project

"Using Celery or Sidekiq teaches you the API, not the mechanics. Building the queue yourself forces you to exactly-once delivery myths, retry storms, and what 'reliable' really means when machines crash mid-task."


✅ Core Requirements
#Requirement01Workers pull jobs from a durable queue (not an in-memory list) — jobs must survive a crash02Support job priorities and scheduled (delayed) execution, not just immediate dispatch03Implement automatic retries with exponential backoff on failure, capped at a max attempt count04Jobs that exceed max retries move to a dead-letter queue that can be inspected and replayed05Guarantee a job is never processed by two workers at once, even if a worker dies mid-job (visibility timeout pattern)06Expose an endpoint or CLI to inspect queue depth, in-flight jobs, and dead-letter contents07Demonstrate idempotency: re-running a job that partially completed does not double-apply side effects

🎯 Stretch Goals

Add job dependencies (job B only runs after job A succeeds)
Build a simple web UI to visualize queue health in real time


🧠 Skills You'll Master

Distributed locking
Fault tolerance
Idempotency
Queueing theory
Observability


🛠️ Suggested Tech Stack (your style)
ComponentToolBackendFastAPI or Node.js (Express)Durable StoragePostgreSQL (jobs table as queue) or Redis (with AOF persistence)Worker ProcessSeparate worker service polling the queueLockingSELECT FOR UPDATE SKIP LOCKED (Postgres)SchedulingCron-style delayed dispatch with scheduled_at columnDashboardStreamlit or simple React UIDeployRailway.app / Docker Compose
