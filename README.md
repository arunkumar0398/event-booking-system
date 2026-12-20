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

## Measured local comparison

See comparison.json for a single run of scripts/benchmark.js on local Node 24 and PostgreSQL 19. Each stage fires one simultaneous request per simulated user using a single customer identity with unique idempotency keys. The worker has no email credentials during the benchmark. Jobs are persisted. These measurements include the load generator and API sharing one machine.

| Concurrent requests | Baseline p95 | Optimized p95 |
|---:|---:|---:|
| 100 | 292 ms | 225 ms |
| 200 | 731 ms | 452 ms |
| 500 | 1749 ms | 1136 ms |
| 1000 | 2201 ms | 3097 ms |

All requests returned 201 and inventory reconciled at each stage. No dropped requests were observed. At 1000 the optimized run was slower. These single bursts cannot establish sustained capacity or a failure threshold. The hosted extended test below records observed request failures.

The baseline locks and reads the event before updating inventory. Set BOOKING_MODE=optimized to use a conditional inventory update and remove one database round trip. Run the benchmark against a fresh disposable database with DATABASE_URL set. It creates schema and test data. Both modes use the same host and workload. The optimized route currently returns 409 for a missing event as well as insufficient inventory.

## Render deployment

Live API: https://event-booking-system-c3mw.onrender.com

The health endpoint checks PostgreSQL connectivity. Startup initializes the schema under an advisory lock and optionally provisions an organizer when SEED_EMAIL and SEED_PASSWORD are set. Set RESEND_API_KEY and EMAIL_FROM in Render to enable actual email delivery. Configure a verified sender in Resend. Keep all credentials in environment settings.

The free database dashboard shows expiry on January 19, 2027. Export or migrate data before expiry if the service must remain available.

Run scripts/live-check.js with BASE_URL, ORGANIZER_EMAIL, ORGANIZER_PASSWORD, CUSTOMER_EMAIL and CUSTOMER_PASSWORD set securely. Register the customer first using an inbox you control. The script creates an event, books a ticket, retries and updates the event. It leaves demo records and queues notification jobs. Verify both emails in the inbox after configuring the provider.

Local and hosted benchmark results are documented below. The face-and-screen recording and assessment submission remain outstanding.

## Hosted verification

The booking confirmation and event update emails reached the controlled Gmail inbox through Resend's onboarding sender. This testing sender is restricted to the Resend account owner. A verified domain is needed for arbitrary recipients.

The hosted comparison is recorded in benchmarks/render-comparison.json. It ran on the Render service against its public URL with one benchmark customer and a separate event per stage. Each stage fired a single burst. Benchmark requests suppressed email jobs to avoid flooding the inbox. Thus these numbers exclude outbox insertion and do not measure sustained capacity.

| Concurrent requests | Baseline p95 | Optimized p95 |
|---:|---:|---:|
| 10 | 2309 ms | 607 ms |
| 25 | 1339 ms | 801 ms |
| 50 | 1993 ms | 1401 ms |
| 100 | 4566 ms | 2823 ms |
| 200 | 8806 ms | 6023 ms |

At 200 requests p95 improved by 31.6%. All requests returned 201 and inventory reconciled. No request drops were observed within this bounded test. The first run at 10 may include warmup effects. Repeat sustained tests on an isolated deployment to refine capacity estimates. Render's free instance can sleep and measurements vary.

Production booking mode is set with BOOKING_MODE=optimized. BENCHMARK_ENABLED must remain false or unset outside a controlled run. The opt-in runner creates test records and logs results. Remove VERIFY_EMAIL_TO after the one-time email check.

## Extended hosted stress test

The extended run is in benchmarks/render-extended.json. Requests used a 15-second abort timeout. The error bucket includes fetch exceptions, so it cannot distinguish network errors from timeouts. The results were collected on the free Render service against its public URL.

| Requests | Baseline 201 / errors | Optimized 201 / errors | Baseline p95 | Optimized p95 |
|---:|---:|---:|---:|---:|
| 300 | 81 / 219 | 300 / 0 | 15102 ms | 12827 ms |
| 500 | 86 / 414 | 0 / 500 | 15694 ms | 17105 ms |

The first tested stage with errors was 300 for baseline and 500 for optimized. These are observed burst results, not precise capacity limits. At 300 the optimized version returned all 300 successes. Some requests committed after the client stopped waiting. The inventory snapshots in the JSON were taken immediately after responses and can lag ongoing transactions. Retrying with the same idempotency key is essential.

This test excludes email jobs and uses one customer identity. The hosted load generator shares resources with the API. A separate load generator, repeated runs, sustained traffic and event-update load would provide stronger capacity evidence. Benchmark access has been disabled following the run.

## Interactive API demo

[Swagger UI](https://event-booking-system-c3mw.onrender.com/docs/) · [OpenAPI JSON](https://event-booking-system-c3mw.onrender.com/openapi.json) · [Download the Postman collection](https://event-booking-system-c3mw.onrender.com/postman.json)

Swagger uses the current host and locally served UI assets. Log in, copy the token into Authorize, and switch tokens when changing roles. The live service persists changes and queues email. Use a disposable event.

In Postman, import EventBooking.postman_collection.json and select a private environment. Set organizerEmail, organizerPassword, customerEmail and customerPassword locally. Use a seeded organizer. Register a new customer only once. Run requests individually in order. Login saves each token to the selected environment. Creating an event sets a future date, eventId and bookingKey. Book once for HTTP 201, then replay for HTTP 200 with the same booking ID. Update the venue to trigger notifications. Cancellation is optional and irreversible through this API. Clear local credentials and tokens before sharing an environment. The Resend test sender only delivers to the account owner.
