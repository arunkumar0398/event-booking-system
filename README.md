# Event Booking System

Status: planning and setup. The API, infrastructure and benchmarks are not yet implemented.

## Goals

Organizers manage their own events. Customers browse events and book available tickets. Successful bookings trigger confirmation emails and event changes notify booked customers.

## Initial design

- Node.js, TypeScript and Express expose authenticated REST endpoints.
- PostgreSQL stores users, events, bookings and durable notification jobs. Inventory updates and job creation belong in the same transaction as the booking.
- Role and ownership checks protect organizer operations. Customer registration must not grant organizer privileges.
- A background worker claims jobs with bounded concurrency and retries failed delivery. A transactional email provider sends real emails.
- Booking requests support idempotency and enforce capacity in the database.
- Preserve the initial implementation and benchmark results before optimization. Run equivalent tests against the optimized implementation and report successes, failures, timeouts, latency and inventory correctness.

## Delivery checkpoints

1. Provision database, email provider and hosting. Deploy a health endpoint.
2. Implement authentication, event management and booking with tests.
3. Implement durable notifications and verify actual email delivery.
4. Measure baseline, optimize, repeat the same stress scenario and record results.
5. Document decisions, record the required face-and-screen demo and submit.

## Open setup decisions

Provider accounts, verified sender, credentials and deployment configuration remain to be established. No performance numbers or delivery guarantees have been verified yet.
