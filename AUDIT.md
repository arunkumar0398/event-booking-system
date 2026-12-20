# Event Booking System · assessment review

## Follow-up code checkpoint · 20 December 2026

Added safe rollback handling that discards a connection when rollback fails, bounded and ordered customer history pagination, and a local Compose setup. The OpenAPI description and tests cover pagination. Both booking modes passed 16/16 tests against separate fresh disposable PostgreSQL databases. Docker was unavailable in this environment, so the Compose startup has not been exercised.

Two-inbox delivery remains unverified. No provider credentials or two controlled inboxes were available locally. The benchmark controls remain opt-in for isolated trials. No additional messages were sent and recording and submission remain on hold.

## Verification checkpoint · 20 December 2026

At 19:34 IST approximately, the deployed health endpoint returned HTTP 200 with `{"status":"ok"}` and revision `95fed9868887159db89dddd955b2a18f7957370d`. An earlier request returned a Render 502 with `x-render-routing: no-deploy` during startup. Swagger and event listing subsequently returned 200. This is a point-in-time check.

The repository API reported public visibility. Anonymous reviewer access was not independently tested. Both booking modes passed 15/15 local tests against separate fresh disposable PostgreSQL databases. No additional inbox delivery or submission was performed. The saved guided rehearsal uses local execution and previously measured benchmarks. The final face-and-screen submission remains on hold.

Initially reviewed application revision [1d316a4](https://github.com/arunkumar0398/event-booking-system/commit/1d316a4a3cb53aed04dc825050eac73f016e7053) on 20 December 2026. This is a second pass by the implementation assistant. It includes code inspection, a fresh local test run and recalculation from saved measurements. No new hosted stress run or inbox delivery was performed for this review.

**Decision** — The strongest evidence is the paired admission experiment. The application is demonstrable with a controlled inbox. General email delivery and the recorded submission remain incomplete.

## Assignment checklist

| Requirement | Finding | Evidence |
|---|---|---|
| Organizer and customer roles | Implemented. Registration creates customers. Seeded organizers manage their own events. Browsing is public. | [Routes](src/routes.js), [API tests](test/api.test.js) |
| Booking correctness | Transactional inventory, customer-scoped idempotency and booking history. An idempotency key is optional, so clients must supply it for replay protection. | [Schema](schema.sql), [timeout test](test/api.test.js) |
| Real asynchronous confirmation | Resend integration and previously observed receipt in the onboarding account. General recipients need a verified sender. | [Worker](src/worker.js), [delivery check](src/verify-email.js) |
| Notify all booked customers | A transaction enqueues one job per distinct email for changed fields. The test covers two customers and repeated purchases. Actual delivery to two inboxes remains unverified. Subsecond and nullable comparisons have regression coverage. | [API tests](test/api.test.js), [worker tests](test/worker.test.js) |
| Online deployment and design rationale | Render API, OpenAPI, Postman and [README](README.md). Health checks PostgreSQL only. | [Health](https://event-booking-system-c3mw.onrender.com/health), [Swagger](https://event-booking-system-c3mw.onrender.com/docs/) |
| Baseline, optimization and degradation | Historical public runs and controlled comparisons exist. The baseline is a selectable SQL path. The artifacts do not establish that it is an unchanged snapshot of the first LLM implementation. | Measurements below |
| English face-and-screen demo, 2–5 minutes | On hold. Must show deployed calls, actual degradation, reasoning and measured improvement. | No recording evaluated |
| Reviewer access and submission | On hold. Owner access to CI does not establish reviewer access. | No visibility change or submission |

## Consolidated measurements

**The most defensible comparison holds SQL and traffic fixed.** Across three 250-customer bursts per variant, bounded admission raised successful responses from 622/750 to 750/750, a gain of 17.1 percentage points. All 128 control failures matched pool acquisition timeouts. The median of run-level p95 latencies rose 3.2%, from 7,699 to 7,947 ms. Failed responses are included. The queue absorbed waiting time.

| Experiment | Result | Interpretation |
|---|---|---|
| [Historical public URL](benchmarks/render-extended.json) | 300 requests yielded 81 baseline and 300 optimized HTTP 201s. At 500 the counts were 86 and 0. | Shared identity, no outbox, one burst per configuration. The baseline snapshot at 300 already showed 291 sold. A missing response cannot be counted as a lost sale. |
| [Earlier distinct users](benchmarks/render-bursts.json) | At 200 the two SQL paths completed 600/600 and 591/600. | Faster conditional updates alone did not establish greater capacity. |
| [Admission comparison](benchmarks/render-admission.json) | 82.9% to 100% at 250 using identical optimized SQL. | Strongest paired evidence. One process, eight active transactions, 256 waiting slots. |
| [Single attempts](benchmarks/render-overload.json) | Success at 300, 400 and 500 was 92.2%, 68.7% and 54.8%. | All 1,124 rejections returned 503 with a two-second retry instruction. 300 was the first tested size with rejections after admission. |
| [Client recovery](benchmarks/render-retry.json) | 2,381 immediate successes became 3,598 of 3,600 after retries. At 500, 1,498/1,500 finished, with median successful p95 of 15.743 seconds. | 5,443 HTTP attempts, 51.2% extra traffic. Two final 503s. The client is opt-in. Compare first and final counts from this same run. |
| [Paced hosted traffic](README.md#render-multi-customer-trial) | 60 identities, 2,168 versus 2,401 bookings in nominal 60-second stages, plus organizer changes. | One trial per mode. Throughput under pacing cannot identify burst capacity. |

![Single-attempt overload curve](benchmarks/overload.svg)

The last five experiments used Render loopback with shared compute. They bypassed external ingress and email sending. Distinct customers were simulated with signed tokens. A subsequent [external HTTPS check](README.md#external-booking-check) completed all four stages through 300 requests. The public-network breaking point remains unknown. The observed 250-customer result is a tested point, not a service guarantee.

## Findings and recommended order

1. **Delivery coverage.** An optional SendGrid adapter now supports single-sender testing. Use a verified sender and two controlled inboxes. Book twice as A and once as B, then change the venue. Verify three confirmations and one update per inbox. Check the provider and inboxes separately from queue state.
2. **Change detection fixed.** [Event updates](src/routes.js) now compare supplied fields using PostgreSQL IS DISTINCT FROM under the event row lock. This preserves timestamp precision and distinguishes NULL from text. Tests cover millisecond changes, NULL to literal "null", equivalent timezone offsets and unchanged updates.
3. **Historical reproducibility.** Current admission changes the original workload. Preserve revision references with recordings and run historical code only against disposable infrastructure. Repeat public traffic from a separate generator with equivalent outbox behavior before asserting a public capacity increase.
4. **Operational limits.** [Worker leases](src/worker.js) reduce duplicate processing but a crash after provider acceptance can cause a later retry. Stable job IDs help only within provider retention. Web-process sleep delays dispatch. Monitor failed and delayed jobs and check provider history before manual replay.

## Verification

Run `node --test test/evidence.test.js` to check the saved response totals, inventory snapshots, overload headers and retry accounting. This validates aggregate consistency. Raw request traces are unavailable. Run `npm test` separately for each BOOKING_MODE on a fresh empty PostgreSQL database each time. Both modes passed 13 tests each during this review, including three evidence checks and event-change regression coverage. No provider credentials are required for these tests.
