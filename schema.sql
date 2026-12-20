CREATE TABLE users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE NOT NULL, password_hash text NOT NULL, role text NOT NULL CHECK(role IN ('organizer','customer')));
CREATE TABLE events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organizer_id uuid NOT NULL REFERENCES users, title text NOT NULL, starts_at timestamptz NOT NULL, capacity int NOT NULL CHECK(capacity>0), remaining int NOT NULL CHECK(remaining>=0 AND remaining<=capacity));
CREATE TABLE bookings(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid NOT NULL REFERENCES events, customer_id uuid NOT NULL REFERENCES users, quantity int NOT NULL CHECK(quantity>0), created_at timestamptz DEFAULT now());
CREATE INDEX bookings_event ON bookings(event_id);
CREATE TABLE jobs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), recipient text NOT NULL, subject text NOT NULL, body text NOT NULL, attempts int NOT NULL DEFAULT 0, available_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz);

ALTER TABLE bookings ADD COLUMN idempotency_key text;
CREATE UNIQUE INDEX bookings_idempotency ON bookings(customer_id,idempotency_key) WHERE idempotency_key IS NOT NULL;

ALTER TABLE events ADD COLUMN IF NOT EXISTS cancelled_at timestamptz, ADD COLUMN IF NOT EXISTS venue text, ADD COLUMN IF NOT EXISTS description text;

ALTER TABLE jobs ADD COLUMN lease_token uuid, ADD COLUMN leased_until timestamptz,
  ADD COLUMN failed_at timestamptz, ADD COLUMN last_error text;
CREATE INDEX jobs_pending ON jobs(available_at, id) WHERE sent_at IS NULL AND failed_at IS NULL;
CREATE INDEX bookings_customer_history ON bookings(customer_id,created_at);
