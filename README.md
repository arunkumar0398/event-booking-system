# Event Booking System

Express and PostgreSQL backend for organizers and customers.

## Setup

Use Node.js 22 or later and PostgreSQL. Install dependencies with `npm install`. Export variables from .env.example in your shell or use Node's `--env-file=.env` option. Apply schema.sql with psql against a fresh database. Run `node --env-file=.env src/seed.js` with SEED_EMAIL and SEED_PASSWORD set to create an organizer. Start with `node --env-file=.env src/server.js`.

## API

- POST /api/auth/register and /api/auth/login accept email and password. Registration creates customers.
- GET /api/events lists events.
- POST /api/events creates an organizer event with title, starts_at and capacity.
- PATCH /api/events/:id changes the owner's event title.
- POST /api/events/:id/bookings accepts quantity and an optional Idempotency-Key header.
- GET /api/bookings/me lists the customer's bookings.
- GET /health checks database connectivity.

Authenticated routes require an Authorization Bearer token from login.

## Design decisions

JavaScript and Express keep the initial implementation small. PostgreSQL transactions protect inventory and persist email jobs with the booking or event update. Row locks serialize bookings for the same event. A customer-scoped advisory lock and unique index protect idempotent retries. Reusing a key for a different request returns 409.

The worker polls jobs and uses SKIP LOCKED to coordinate workers. Resend sends email using the job ID as its provider idempotency key. Failed attempts retry after one minute. Sending while holding the job lock limits throughput and requires a lease-based worker for larger workloads. Provider acceptance does not establish inbox delivery.

JWT role checks and event ownership restrict mutations. Organizer accounts are created using the seed command. Passwords are hashed with bcrypt. The current implementation needs production rate limiting and stronger configuration validation.

## Deployment

Render configuration is in render.yaml. Supply DATABASE_URL, JWT_SECRET, RESEND_API_KEY and EMAIL_FROM. Use a verified sender and apply schema.sql before starting the service. The worker runs inside the web process, so hosting sleep can delay mail.

## Load testing

Run `node scripts/stress.js` with BASE_URL, EVENT_ID, TOKEN, USERS and REQUESTS set. Use a disposable event with sufficient capacity. The script sends concurrent requests using one customer token and reports status counts and p95 latency. Each worker sends REQUESTS sequential requests. Distinct user testing and inventory reconciliation are still needed.

## Status

Initial implementation committed. Deployment, database integration tests, real email delivery and benchmark results remain unverified. No optimized version has been measured yet.
