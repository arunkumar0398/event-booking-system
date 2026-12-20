# Event Booking System

Express and PostgreSQL API for organizers to manage events and customers to book tickets.

**Live API** — [Swagger](https://event-booking-system-c3mw.onrender.com/docs/) · [Health](https://event-booking-system-c3mw.onrender.com/health) · [CI](https://github.com/arunkumar0398/event-booking-system/actions) · [Assessment audit](AUDIT.md)

## Quick start

1. Install Node.js 22+ and PostgreSQL, then run `npm install`.
2. Set `DATABASE_URL` and `JWT_SECRET` in the environment. Set `SEED_EMAIL` and `SEED_PASSWORD` to provision an organizer.
3. Configure `EMAIL_FROM` and the selected email provider credentials for real delivery. See [Email provider setup](#email-provider-setup).
4. Run `npm start` and open `http://localhost:3000/docs/`.

Run `npm test` with `DATABASE_URL` pointing to a fresh disposable database. Run each `BOOKING_MODE` separately with a fresh database.

## How it works

```mermaid
flowchart TD
  Client --> API[Express API]
  API --> Auth[JWT and role checks]
  Auth --> DB[(PostgreSQL)]
  DB --> Worker[Outbox worker]
  Worker --> Provider[Email provider]
```

Customers register and log in, browse events and book with an `Idempotency-Key`. Organizers can create and update their own events. Booking inventory and notification jobs commit together. The worker sends confirmations and event updates asynchronously.

## Performance at a glance

| Render loopback trial | Result |
|---|---|
| 250 simultaneous requests, control | 622/750 successful (82.9%) |
| 250 simultaneous requests, bounded admission | 750/750 successful (100%) |
| First tested overload after admission | 300 requests, 830/900 successful (92.2%) |

The paired trial used identical optimized SQL and three rounds per variant. Admission increased median run p95 from 7,699 to 7,947 ms. Results use shared Render compute with email sending disabled. Public ingress and a maximum supported load are unverified. See [raw paired results](benchmarks/render-admission.json) and [overload results](benchmarks/render-overload.json).

### Local containers

Run `docker compose up --build` and open `http://localhost:3000/docs/`. The Compose configuration uses development-only credentials and disables email delivery. Configure a verified sender and provider credentials before enabling the worker. The organizer login is `organizer@example.com` with password `local_organizer_password`. Use `docker compose down` to stop services. Adding `-v` also deletes the local database volume.

Customer history accepts `limit` (1–100, default 100) and `offset` (0–1,000,000, default 0). Results are ordered by creation time and ID, newest first. Offset pages can shift as new bookings arrive.

If rollback fails, the connection is discarded and the original transaction error is preserved. Benchmark bypasses require explicit benchmark configuration and a benchmark identity. Keep benchmark mode disabled in normal deployments.

## API and evidence

[Assessment review and consolidated performance report](AUDIT.md)

## Assessment evidence

| Requirement | Evidence | Scope |
|---|---|---|
| Roles and event ownership | [Routes](src/routes.js) and [integration tests](test/api.test.js) | Organizer and customer permissions, capacity and cancellation |
| Booking correctness | [Integration tests](test/api.test.js) | Contention, idempotent retries and late commits |
| Background notifications | [Worker tests](test/worker.test.js) and [hosted verification](#hosted-verification) | Real delivery to the onboarding inbox. Multiple customers verified at the queue level |
| Public API bursts | [Extended run](benchmarks/render-extended.json) | At 300 requests the original mode returned 81 successes and optimized returned 300. Both had errors at 500. Shared identity and no outbox |
| Repeated hosted bursts | [Raw runs](benchmarks/render-bursts.json) | Distinct identities, outbox enabled, loopback on Render |
| Sustained traffic | [Hosted trial](#render-multi-customer-trial) | 60 customers plus organizer edits. Baseline 2,168 bookings and optimized 2,401 |
| Deployment | [API docs](https://event-booking-system-c3mw.onrender.com/docs/) and [CI](https://github.com/arunkumar0398/event-booking-system/actions) | Check X-Revision on /health against main |
| Recording and submission | External deliverables | On hold |

## Booking admission and overload

After authentication, rate limiting and validation, each API process allows eight active booking transactions. This limits booking demand on the ten-connection pool, leaving room for other work when the pool is otherwise idle. Up to 256 additional requests wait in FIFO order for at most ten seconds. The queue size accommodates a 250-request burst while bounding memory. The deadline allows time for the five-second database acquisition window, but does not guarantee completion within a 15-second client timeout. Requests that disconnect while queued are removed. Transactions already in progress may commit after the client leaves.

A full queue, expired admission deadline or acquisition failure returns HTTP 503 with Retry-After of two seconds. Retry with jitter and the original Idempotency-Key. HTTP 429 remains the separate customer rate limit. PostgreSQL still enforces inventory and idempotency. The queue is process-local and shared across events, so one popular event can delay others. Admission can trade database wait time for API wait time. Measure successful responses and total latency together.

Enable REQUEST_LOGS=true to inspect booking.queueMs, booking.poolMs, booking.waiting and booking.reason. The waiting count is sampled just before acquisition. A pool_timeout means the pg pool reported its pending connection deadline. Other connection errors are classified separately. These measurements do not isolate database row-lock wait time.

### Paired Render measurements

Run `node scripts/isolated.js --admission` with DATABASE_URL in a disposable environment. Revision 46a95a0 ran three paired 250-customer bursts with identical optimized booking SQL, alternating order. The control bypassed admission and retained the former HTTP 500 behavior for acquisition failures. The bounded variant used the deployed gate. Both used distinct signed identities, the loopback router and isolated outbox writes on shared Render infrastructure. The trial endpoint and startup hook were temporary. See [raw results](benchmarks/render-admission.json).

| Round | Admission | HTTP 201 | HTTP 500 | Pool p95 ms | Queue p95 ms | Total p95 ms |
|---:|---|---:|---:|---:|---:|---:|
| 1 | control | 203 | 47 | 5001 | 0 | 7602 |
| 1 | bounded | 250 | 0 | 0 | 5911 | 8509 |
| 2 | bounded | 250 | 0 | 0 | 4950 | 7947 |
| 2 | control | 196 | 54 | 5004 | 0 | 7699 |
| 3 | control | 223 | 27 | 5088 | 0 | 8698 |
| 3 | bounded | 250 | 0 | 0 | 5238 | 7756 |

The control completed 622/750 requests (82.9%). All 128 HTTP 500s in this trial matched pending pool acquisition timeouts. Bounded admission completed 750/750 (100%), with zero observed pool waiters. The median run p95 for total latency rose from 7,699 to 7,947 ms (+3.2%). Control latency includes failed requests. Zero milliseconds indicates rounding. The main gain was completion rate. All six inventory checks matched, and the trial schema was removed. This validates bursts of 250 in these conditions. It establishes neither a maximum nor a public-network guarantee.

### Booking client and retry outcomes

Use [bookTickets](client/book.js) from a Node client with a trusted API base URL. Generate a key once per intended purchase and store it before sending. Reuse it with the same signed-in customer, event and quantity if the response is uncertain. Separate purchases need separate keys. Existing callers must opt in to this client.

```js
import {bookTickets} from './client/book.js';
const result = await bookTickets({base, eventId, token, quantity:1, key:savedPurchaseKey});
if (result.ok) console.log(result.data.id);
else console.log(result.status, result.attempts);
```

The client allows four attempts in a 60-second budget, with at most 15 seconds per attempt. It retries network errors, timeouts and HTTP 408, 429, 502, 503 or 504. It honors Retry-After in seconds or HTTP date form and adds random delay below 1, 2 and 4 seconds on successive retries. It stops if the next wait would exhaust the budget. A conflict or authentication failure requires caller intervention. After a transport failure, check booking history before starting a new purchase. The API itself does not automatically replay requests.

[Render measurements](benchmarks/render-retry.json) from e5d9331 used the same client against the loopback router with distinct signed customers, isolated tables, one ticket per customer and email delivery disabled. Run `node scripts/isolated.js --retry` with DATABASE_URL on disposable PostgreSQL. Three rounds rotated the stage order. First and final counts refer to the same logical purchases. The latency column is the median of three successful-purchase p95 values, including wait time and retries.

| Burst size | Purchases | First attempt succeeded | Eventually succeeded | Extra HTTP attempts | End-to-end p95 |
|---:|---:|---:|---:|---:|---:|
| 300 | 900 | 797 | 900 | 103 | 9143 ms |
| 400 | 1200 | 819 | 1200 | 451 | 12551 ms |
| 500 | 1500 | 765 | 1498 | 1289 | 15743 ms |

The same 3,600 logical purchases yielded 2,381 immediate successes and 3,598 eventual successes. Recovery added 1,843 HTTP attempts (+51.2%). In the third 500-customer burst, 21 first attempts timed out, 18 responses replayed existing bookings and two customers finished with HTTP 503. Across all stages every successful key matched its returned booking ID. Each booking had one ticket and one corresponding confirmation job. All nine inventory checks passed and the schema was removed. No inbox delivery was attempted.

This measures recovery over time, not simultaneous server capacity. The 500-customer stages needed 1,289 extra requests for 1,500 purchases. Additional retries could increase contention. Keep the cap and show a pending state to customers while resolving uncertain outcomes.

### Overload at 300, 400 and 500 customers

[Raw Render results](benchmarks/render-overload.json) from c4ebd97. Run `node scripts/isolated.js --overload` with DATABASE_URL on disposable PostgreSQL. Three rounds rotated the stage order. Each burst used distinct signed customers, a fresh event with sufficient inventory, and one ticket per request. The loopback API and load generator shared Render resources. Outbox writes were enabled with email delivery disabled. A 15-second client deadline applied. For transport errors the runner waited an additional 18 seconds before checking committed keys. The runner did not retry 503s. The table gives the median of the three successful-request p95 values to avoid counting fast rejections as faster bookings.

| Requests per burst | Bookings by round | HTTP 201 | HTTP 503 | Success rate | Successful p95 |
|---:|---|---:|---:|---:|---:|
| 300 | 277, 269, 284 | 830 | 70 | 92.2% | 7518 ms |
| 400 | 274, 278, 272 | 824 | 376 | 68.7% | 9628 ms |
| 500 | 264, 284, 274 | 822 | 678 | 54.8% | 10925 ms |

![Booking outcomes by burst size, including the previous 250-customer bounded trial](benchmarks/overload.svg)

The earlier bounded trial completed 750 of 750 requests at 250 customers. All three 300-customer bursts saw rejections, making 300 the first tested size with overload after admission was enabled. The precise threshold varies with arrival timing. Eight active and 256 waiting requests can coexist. More than 264 bookings can complete in a burst because slots reopen as requests finish.

Across the nine larger bursts, 2,476 of 3,600 requests booked tickets. All 1,124 rejected requests received HTTP 503 with Retry-After of two seconds due to a full queue. None had a matching booking. No HTTP 500s, transport failures or pool waiters were observed. Inventory reconciled at every stage. The temporary schema was removed. These results describe single attempts on the Render host and exclude public ingress and retry traffic.

### Earlier hosted bursts before admission

![HTTP 201 success by concurrency](benchmarks/render-bursts.svg)

| Mode | Requests per burst | Runs | HTTP 201 / attempts | 5xx | Timeout | Network | Median p95 ms | Failed responses with committed bookings |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| baseline | 200 | 3 | 600 / 600 | 0 | 0 | 0 | 8495 | 0 |
| optimized | 200 | 3 | 591 / 600 | 9 | 0 | 0 | 7549 | 0 |
| baseline | 250 | 3 | 589 / 750 | 161 | 0 | 0 | 6831 | 0 |
| optimized | 250 | 1 | 232 / 250 | 18 | 0 | 0 | 7304 | 0 |

| HTTP 201 by round | Round 1 | Round 2 | Round 3 |
|---|---:|---:|---:|
| Baseline 200 | 200 | 200 | 200 |
| Optimized 200 | 197 | 200 | 194 |
| Baseline 250 | 188 | 199 | 202 |
| Optimized 250 | Skipped | 232 | Skipped |

All 188 unsuccessful requests returned HTTP 500. No failed request had a matching committed key after the wait, so no hosted replay was needed. Inventory reconciled at every stage and the trial schema was removed. At 200, optimized median p95 was 11.1% lower but success fell from 100% to 98.5%. Faster failures can lower mixed latency. The single optimized 250 run is subject to selection bias. This experiment does not demonstrate higher reliable capacity. Neither mode reached the 300 stage under the stop rule.

For the historical workload, use revision [ead338a](https://github.com/arunkumar0398/event-booking-system/commit/ead338ae7d070699cab5f2d309aed9476db7640f) in an isolated checkout. Current main applies bounded admission to both modes. Run `node scripts/isolated.js --burst` with DATABASE_URL on a disposable PostgreSQL instance with schema creation privileges. The one-time Render run on ead338a used a temporary schema, separate loopback API, one signed customer per request, unique keys, and a fresh event per stage. Outbox writes were enabled and email processing disabled. Three rounds alternated which mode ran first. Each mode stopped at its first imperfect stage in each round. Missing stages were never attempted. The application and generator shared resources. Public ingress, login and event updates are excluded.

A 15-second client timeout differs from the five-second pool acquisition limit. HTTP 5xx alone cannot establish the underlying cause. Latency includes unsuccessful calls. After imperfect bursts the runner waited 18 seconds and checked committed keys and inventory, then replayed up to three failed requests with known commits. A later commit beyond that window remains possible. Original public runs used different settings. Do not interpolate their breaking points using this series.

The local regression holds an event row lock past a 750 ms client deadline, checks that PostgreSQL still has a blocked request, releases the lock and replays the original key. Both modes returned HTTP 200 with one booking, one ticket deducted and one confirmation job. Clients should retain their original key after uncertain outcomes.

For higher traffic, monitor connection wait time and row-lock waits separately. The single event inventory row serializes writes. Conditional updates reduce database round trips but cannot remove that contention. Consider bounded admission per event before increasing pool size. Move the worker to separate compute and verify provider rate limits before measuring full delivery throughput.

## External booking check

[Measured results](benchmarks/external.json) from temporary revision d41eece. A separate client used curl in parallel over public HTTPS to Render. A temporary credential protected a test adapter that selected a distinct signed customer per request, assigned a unique key and invoked the booking router against a disposable schema. Each stage used a fresh event and one ticket per request. The router persisted jobs with delivery disabled. No client retries were used. All synthetic data was removed and the adapter was retired.

| Requests launched | HTTP 201 | Client p95 seconds |
|---:|---:|---:|
| 10 | 10 | 4.64 |
| 100 | 100 | 5.34 |
| 250 | 250 | 8.89 |
| 300 | 300 | 10.18 |

All 660 bookings reconciled with distinct customers per event, inventory and 660 queued confirmations. One burst per size does not establish peak capacity. Internet transport and connection scheduling spread arrivals. The 300-request success here is compatible with rejections on more concentrated loopback bursts. This adapter bypassed ordinary login and client token provisioning.

## Setup

Use Node.js 22 or later and PostgreSQL. Install dependencies with `npm install`. Set DATABASE_URL, JWT_SECRET, the selected provider key and EMAIL_FROM in the environment, then run `npm start`. Startup runs migrations and optional organizer provisioning. Set SEED_EMAIL and SEED_PASSWORD securely to provision the organizer. For local environment files, use `node --env-file=.env` with the individual startup commands in package.json.

## API

- POST /api/auth/register and /api/auth/login accept email and password. Registration creates customers.
- GET /api/events lists events.
- POST /api/events creates an organizer event with title, starts_at and capacity.
- PATCH /api/events/:id updates title, venue, description, start time or capacity.
- DELETE /api/events/:id cancels an owned event.
- GET /api/events/:id returns event details. GET /api/events/:id/bookings lists bookings for the owner.
- GET /api/auth/me returns the authenticated profile.
- POST /api/events/:id/bookings accepts quantity and an optional Idempotency-Key header.
- GET /api/bookings/me lists the customer's bookings.
- GET /health checks database connectivity.

Authenticated routes require an Authorization Bearer token from login.

## Design decisions

JavaScript and Express keep the initial implementation small. PostgreSQL transactions protect inventory and persist email jobs with the booking or event update. Row locks serialize bookings for the same event. A customer-scoped advisory lock and unique index protect idempotent retries. Reusing a key for a different request returns 409.

The worker claims jobs using SKIP LOCKED and a 60-second lease, then releases the database lock before sending. Up to four sends run concurrently per process. Resend receives the job ID as its idempotency key. Failures retry with exponential backoff starting at 15 seconds, capped at one hour. After eight failures the job is marked failed for operator review. Expired leases allow recovery after a crash. Provider idempotency has a limited retention window, so delivery is at least once and duplicates remain possible. Provider acceptance does not establish inbox delivery.

JWT role checks and event ownership restrict mutations. Organizer accounts are created using the seed command. Passwords are hashed with bcrypt. Per-process request limits are described below. A shared limiter is needed across replicas.

## Deployment

Supply DATABASE_URL, JWT_SECRET, the selected provider key and EMAIL_FROM. Use a verified sender and apply schema.sql before starting the service. The worker runs inside the web process, so hosting sleep can delay mail.

## Load testing

Use `DISPOSABLE_DB=yes DATABASE_URL=postgresql://...@127.0.0.1/... node scripts/sustained.js` against a freshly migrated local disposable database. The runner starts a local API, creates distinct test customers and sends bookings alongside organizer updates for five seconds at each concurrency level. It reports response counts, combined p95 and inventory reconciliation. It leaves test records in the disposable database and disables email delivery while retaining outbox writes. Never run against production.

## Measured local comparison

See comparison.json for a single run of scripts/benchmark.js on local Node 24 and PostgreSQL 19. Each stage fires one simultaneous request per simulated user using a single customer identity with unique idempotency keys. The worker has no email credentials during the benchmark. Jobs are persisted. These measurements include the load generator and API sharing one machine.

| Concurrent requests | Baseline p95 | Optimized p95 |
|---:|---:|---:|
| 100 | 292 ms | 225 ms |
| 200 | 731 ms | 452 ms |
| 500 | 1749 ms | 1136 ms |
| 1000 | 2201 ms | 3097 ms |

All requests returned 201 and inventory reconciled at each stage. No dropped requests were observed. At 1000 the optimized run was slower. These single bursts cannot establish sustained capacity or a failure threshold. The hosted extended test below records observed request failures.

The baseline locks and reads the event before updating inventory. Set BOOKING_MODE=optimized to use a conditional inventory update and remove one database round trip. Run the benchmark against a fresh disposable database with DATABASE_URL set. It creates schema and test data. Both modes use the same host and workload. Both modes return 404 for missing events and 409 for unavailable inventory.

## Render deployment

Live API: https://event-booking-system-c3mw.onrender.com

The health endpoint checks PostgreSQL connectivity. Startup initializes the schema under an advisory lock and optionally provisions an organizer when SEED_EMAIL and SEED_PASSWORD are set. Set the selected provider key and EMAIL_FROM in Render to enable actual email delivery. See [provider setup](#email-provider-setup). Keep all credentials in environment settings.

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

The first tested stage with errors was 300 for baseline and 500 for optimized. These are observed burst results, not precise capacity limits. At 300 the optimized version returned all 300 successes. At 300 baseline requests the immediate snapshot showed 291 tickets sold versus 81 acknowledged bookings. The exact commit times relative to the client deadline were not recorded. The inventory snapshots in the JSON were taken immediately after responses and can lag ongoing transactions. Retrying with the same idempotency key is essential.

This test excludes email jobs and uses one customer identity. The hosted load generator shares resources with the API. A separate load generator, repeated runs, sustained traffic and event-update load would provide stronger capacity evidence. Benchmark access has been disabled following the run.

## Interactive API demo

[Swagger UI](https://event-booking-system-c3mw.onrender.com/docs/) · [OpenAPI JSON](https://event-booking-system-c3mw.onrender.com/openapi.json) · [Download the Postman collection](https://event-booking-system-c3mw.onrender.com/postman.json)

Swagger uses the current host and locally served UI assets. Log in, copy the token into Authorize, and switch tokens when changing roles. The live service persists changes and queues email. Use a disposable event.

In Postman, import EventBooking.postman_collection.json and select a private environment. Set organizerEmail, organizerPassword, customerEmail and customerPassword locally. Use a seeded organizer. Register a new customer only once. Run requests individually in order. Login saves each token to the selected environment. Creating an event sets a future date, eventId and bookingKey. Book once for HTTP 201, then replay for HTTP 200 with the same booking ID. Update the venue to trigger notifications. Cancellation is optional and irreversible through this API. Clear local credentials and tokens before sharing an environment. The Resend test sender only delivers to the account owner.

## Architecture and reliability

```mermaid
flowchart TD
  Client --> API
  API --> Auth[JWT and role checks]
  Auth --> DB[(PostgreSQL)]
  DB --> Worker[Leased outbox worker]
  Worker --> Provider[Resend or SendGrid]
```

```mermaid
erDiagram
  USERS ||--o{ EVENTS : organizes
  USERS ||--o{ BOOKINGS : makes
  EVENTS ||--o{ BOOKINGS : receives
```

Bookings and outbox entries commit together. Event changes enqueue one notification per distinct booked customer in the same transaction. Jobs retain recipient and message snapshots independently of subsequent edits. Workers poll every second and process at most 40 jobs per polling cycle. Set WORKER_ENABLED=false only for isolated testing or a separately operated worker. A sleeping web instance delays delivery. Monitor failed_at and last_error in jobs, correct provider configuration, and manually requeue after investigation. Do not expose job payloads publicly. The retry lease exceeds the provider request timeout. Horizontal workers coordinate through PostgreSQL.

Worker integration tests use an isolated temporary schema and a fake sender to verify exclusive claims and dead-letter behavior. Real delivery is separately verified through the hosted inbox check. Run `npm test` only against a disposable database because API tests create schema and records.

## Sustained local results

See benchmarks/local-sustained.json. Each stage ran for five seconds with distinct customer identities, concurrent bookings and organizer updates approximately every 250 ms. The API and generator shared a machine. Email jobs were persisted and delivery disabled. These short local stages do not establish a production limit.

| Customers | Bookings | Updates | Combined p95 | Inventory |
|---:|---:|---:|---:|---|
| 10 | 5259 | 19 | 24 ms | reconciled |
| 30 | 5124 | 18 | 52 ms | reconciled |
| 60 | 5706 | 17 | 77 ms | reconciled |

## Operating the API

- Use GET /live for process liveness and GET /health for database readiness. A database failure returns 503. On Render, compare X-Revision on /health with the expected Git SHA. A missing header leaves the revision unverified.
- Login and registration share 30 requests per normalized email per minute. Booking allows 600 per customer per minute. A fixed window keeps memory bounded and returns 429 with Retry-After. Counters reset on restart and are local to each replica. Account-based limits can be exhausted by other callers. Add upstream abuse protection before scaling. Only explicitly enabled, signed benchmark identities bypass booking limits.
- The ten-connection pool allows five seconds to acquire a connection, twelve seconds per SQL statement and fifteen seconds idle in a transaction. Slow migrations may require a separate maintenance window. SIGTERM and SIGINT stop polling and drain requests and current work with a 25-second deadline. Expired leases recover interrupted jobs.
- Set REQUEST_LOGS=true for request ID, route, method and status logs. The API returns X-Request-Id and disables framing, MIME sniffing and referrer sharing.
- Run `node scripts/queue.js status` with operator database access. For a failed job inspect its last_error and confirm provider delivery history first. Correct the cause, then use `node scripts/queue.js retry <job-uuid>` for that unsent job only. This resets its failure count and preserves the provider key. Provider HTTP 429 Retry-After can extend the usual delay to 24 hours. A retry after provider key expiry can duplicate mail.
- The API reads JWT_SECRET and DATABASE_URL at startup. Keep email credentials configured when running the worker. Run integration tests only with an empty disposable database.

### Booking transaction

```mermaid
sequenceDiagram
  Customer->>API: Book with idempotency key
  API->>PostgreSQL: Begin and lock customer key
  alt Existing matching booking
    PostgreSQL-->>API: Original booking
    API-->>Customer: 200 after commit
  else Fresh booking
    API->>PostgreSQL: Reserve inventory and insert booking and job
    PostgreSQL-->>API: Commit
    API-->>Customer: 201
  end
```

### Notification delivery

```mermaid
sequenceDiagram
  Worker->>PostgreSQL: Claim due job with lease
  PostgreSQL-->>Worker: Return payload and release row lock
  Worker->>Provider: Send with stable job ID
  alt Accepted
    Worker->>PostgreSQL: Mark sent if lease token matches
  else Failure
    Worker->>PostgreSQL: Schedule retry or mark failed
  end
```

## Paired local comparison

Use a fresh local PostgreSQL database, run `node src/migrate.js`, and set DISPOSABLE_DB=yes. Run `node scripts/compare.js` once per BOOKING_MODE in the order below. Each invocation uses a separate event, 60 signed customer identities, an organizer and the same database. The generator and API share a host. The script writes outbox jobs with delivery disabled. It leaves synthetic records behind.

Each customer waits 110 ms after each response. One organizer waits 250 ms between updates. Requests start for 60 seconds and finish before reconciliation. The client timeout is 15 seconds. Timeouts and network errors are separate counts and trigger an extra 20-second wait before the snapshot. The percentiles combine booking and update requests. Booking throughput includes the final drain. This paced workload measures steady traffic below the per-customer throttle. It cannot identify saturation or predict hosted concurrency. Other local verification ran during part of the experiment.

| Run | Mode | Bookings | Updates | Bookings/s | p50 ms | p95 ms | p99 ms |
|---:|---|---:|---:|---:|---:|---:|---:|
| 1 | baseline | 31108 | 230 | 517 | 3 | 19 | 44 |
| 2 | optimized | 30786 | 223 | 512 | 3 | 26 | 51 |
| 3 | optimized | 30988 | 225 | 515 | 3 | 22 | 38 |
| 4 | baseline | 30433 | 223 | 506 | 3 | 33 | 52 |
| 5 | baseline | 29452 | 214 | 489 | 4 | 50 | 75 |
| 6 | optimized | 29922 | 214 | 497 | 4 | 41 | 64 |

All six runs returned only HTTP 201 for bookings and 200 for updates. Each inventory balance matched persisted quantities and successful booking responses. See [raw measurements](benchmarks/paired-local.json).

The baseline median was 506 bookings/s with a median run p95 of 33 ms. The optimized median was 512 bookings/s with a median run p95 of 26 ms. 

![Combined p95 by local run](benchmarks/latency.svg)

## Regression evidence

Node 24 local test coverage across loaded source files was 83.00% of lines in baseline mode and 82.63% in optimized mode. Each mode passed the API, limiter and worker suites. The migration also ran twice over an older jobs table with one pending row and retained the row. The worker test injects failures and checks retry timing, expired lease recovery and terminal failures. The API test verifies one queued notification per distinct customer across repeated bookings. A queued message does not guarantee delivery.

Run `DISPOSABLE_DB=yes node scripts/queue-benchmark.js` on a migrated local disposable database. Four consumers drained 1,000 unique jobs in 2.789 seconds with a simulated 10 ms send, or 359 jobs/s. The [queue benchmark](benchmarks/queue.json) bypasses the production polling delay and provider. The web worker processes at most 40 per polling cycle and provider rate limits may lower delivery throughput.

## Customer history query profile

GET /api/bookings/me filters on customer_id. The existing partial idempotency index excludes bookings without keys. A separate B-tree on (customer_id, created_at) includes every booking and supports future chronological scans. It adds storage and index maintenance on inserts. Current responses retain unspecified ordering.

Run `DISPOSABLE_DB=yes node scripts/profile.js` after migration on disposable PostgreSQL at 127.0.0.1. A temporary table holds 100,000 synthetic bookings across 1,000 customers. Seven EXPLAIN ANALYZE executions per variant returned 100 rows each. The first local median fell from 6.808 ms for a sequential scan to 0.040 ms for a bitmap heap scan. A repeat measured 8.304 and 0.044 ms. These are database execution times on synthetic data. Network, authentication and serialization are excluded. See [initial plans](benchmarks/profile.jsonl). The startup migration builds the index synchronously. For a large existing installation, prebuild it concurrently outside the migration transaction to avoid blocking writes.

## Render multi-customer trial

The temporary deployment at 0cf04d3 started a separate loopback Express process using the booking router on the Render host. Its generated PostgreSQL schema had its own users, events, bookings and outbox. Both stages shared compute and PostgreSQL infrastructure with the service. No external mail was sent by the trial. The startup trigger was temporary. Use `node scripts/isolated.js` only in a disposable environment with DATABASE_URL and schema creation privileges.

Each stage used 60 distinct customer tokens and one organizer for 60 seconds, including outbox writes. Customers paused 500 ms after each response and the organizer paused two seconds. Latency combines bookings and updates. Throughput includes final requests completing. This single baseline-first comparison excludes public ingress, login, email processing and public server middleware. It measures a paced workload and cannot establish the maximum user count. The earlier public burst results used a different workload.

| Mode | Bookings | Updates | Elapsed ms | Bookings/s | p50 ms | p95 ms | p99 ms |
|---|---:|---:|---:|---:|---:|---:|---:|
| Baseline | 2168 | 18 | 62168 | 35 | 1094 | 1980 | 3396 |
| Optimized | 2401 | 20 | 61150 | 39 | 898 | 1799 | 2899 |

Both inventory checks passed with no observed failures. Render logged successful schema cleanup and exit code zero. The optimized stage completed 10.7% more bookings and reduced combined p95 by 9.1%. Variation between runs remains unmeasured on this host.

### Event change detection

Event updates compare supplied fields using PostgreSQL's typed IS DISTINCT FROM while holding the event row lock. This detects subsecond timestamp changes and distinguishes NULL from text. Equivalent instants with different timezone offsets do not enqueue an update. The API tests cover these cases. Notifications are queued once per distinct booked customer.

## Email provider setup

The worker defaults to Resend. Set EMAIL_PROVIDER=resend, RESEND_API_KEY and EMAIL_FROM for that route. An onboarding sender can deliver only to the account owner. A deployment can instead use [SendGrid Single Sender Verification](https://www.twilio.com/docs/sendgrid/for-developers/sending-email/sender-identity) for testing without DNS access.

1. Verify a sender address you control in SendGrid and confirm it through its inbox. Check account sending eligibility. Use domain authentication for production.
2. Create a restricted Mail Send key. Store SENDGRID_API_KEY as a secret in Render, set EMAIL_PROVIDER=sendgrid and set EMAIL_FROM to the verified bare email address. Keep VERIFY_EMAIL_TO unset. Save together and redeploy. Never put keys in Git, logs or Postman collections.
3. Use two controlled customer accounts and a disposable event. Book twice as A with different keys and once as B, then change the venue. Confirm three confirmations and two update messages in the inboxes and compare with provider events. A successful API submission alone cannot prove inbox delivery.

Both providers receive plain text with one recipient per job. Explicit selection prevents switching providers automatically after ambiguous responses. Resend uses an idempotency header. SendGrid custom_args.job_id is for correlation only. A retry after provider acceptance can duplicate SendGrid mail. Review any pending jobs before changing sender or replaying deliveries. Tests inject a simulated provider. The previously verified hosted delivery used Resend.

## Database recovery

The regression workflow uses the PostgreSQL service container's own pg_dump and pg_restore on the disposable CI database. It compares counts and ordered row fingerprints across users, events, bookings and jobs. No production data or archives leave that container. This validates the restore procedure against test data only.

Before the Render database expires, provision a durable destination, pause writes and mail processing for cutover, take an encrypted backup using a matching PostgreSQL client and restore to an empty database with pg_restore --exit-on-error --no-owner --no-acl. Verify counts, remaining inventory, roles and unsent jobs. Switch DATABASE_URL, check readiness and run a controlled smoke test before resuming workers. Retain the original securely until validation finishes. Avoid running two workers against separate copies of the same unsent jobs.
