import { pool } from "./db.js";
import { readFile } from "node:fs/promises";
const c = await pool.connect();
try {
  await c.query("BEGIN");
  await c.query("SELECT pg_advisory_xact_lock(78422911)");
  const r = await c.query("SELECT to_regclass('public.users') AS users");
  if (!r.rows[0].users)
    await c.query(
      await readFile(new URL("../schema.sql", import.meta.url), "utf8"),
    );
  else
    await c.query(
      "ALTER TABLE events ADD COLUMN IF NOT EXISTS cancelled_at timestamptz, ADD COLUMN IF NOT EXISTS venue text, ADD COLUMN IF NOT EXISTS description text;",
    );
  await c.query(`ALTER TABLE jobs
    ADD COLUMN IF NOT EXISTS lease_token uuid,
    ADD COLUMN IF NOT EXISTS leased_until timestamptz,
    ADD COLUMN IF NOT EXISTS failed_at timestamptz,
    ADD COLUMN IF NOT EXISTS last_error text;
    CREATE INDEX IF NOT EXISTS jobs_pending ON jobs(available_at, id)
      WHERE sent_at IS NULL AND failed_at IS NULL;`);
  await c.query("CREATE INDEX IF NOT EXISTS bookings_customer_history ON bookings(customer_id,created_at)");
  await c.query("COMMIT");
} catch (e) {
  await c.query("ROLLBACK");
  throw e;
} finally {
  c.release();
  await pool.end();
}
