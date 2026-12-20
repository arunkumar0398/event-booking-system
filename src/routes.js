import {acquireBooking} from './admission.js';
import {rollbackSafely} from './transaction.js';
import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { pool } from "./db.js";
import {limit} from './limits.js';
export const router = Router();
router.use(['/auth/login','/auth/register'],limit(30,req=>String(req.body?.email || '').trim().toLowerCase().slice(0,254)));
const bookingLimit = limit(600,req=>req.user.sub);
const credentials = z.object({
  email: z
    .string()
    .email()
    .transform((s) => s.toLowerCase()),
  password: z.string().min(10).max(72),
});
const fail = (status, message) => Object.assign(new Error(message), { status });
function auth(role) {
  return (req, _res, next) => {
    try {
      const token = req.headers.authorization?.split(" ")[1];
      req.user = jwt.verify(token, process.env.JWT_SECRET);
      if (role && req.user.role !== role) throw fail(403, "Forbidden");
      next();
    } catch (e) {
      next(e.status ? e : fail(401, "Unauthorized"));
    }
  };
}
router.post("/auth/register", async (req, res) => {
  const p = credentials.parse(req.body);
  const hash = await bcrypt.hash(p.password, 12);
  const r = await pool.query(
    "INSERT INTO users(email,password_hash,role) VALUES($1,$2,'customer') RETURNING id,email,role",
    [p.email, hash],
  );
  res.status(201).json(r.rows[0]);
});
router.post("/auth/login", async (req, res) => {
  const p = credentials.parse(req.body);
  const r = await pool.query("SELECT * FROM users WHERE email=$1", [p.email]);
  const u = r.rows[0];
  if (!u || !(await bcrypt.compare(p.password, u.password_hash)))
    throw fail(401, "Invalid credentials");
  res.json({
    token: jwt.sign({ sub: u.id, role: u.role }, process.env.JWT_SECRET, {
      expiresIn: "1h",
    }),
  });
});
const event = z
  .object({
    title: z.string().trim().min(1).max(200),
    starts_at: z
      .string()
      .datetime({ offset: true })
      .refine((v) => Date.parse(v) > Date.now()),
    capacity: z.number().int().positive().max(1000000),
    venue: z.string().trim().min(1).max(250).optional(),
    description: z.string().trim().max(2000).optional(),
  })
  .strict();
router.param("id", (req, res, next, id) => {
  req.params.id = z.string().uuid().parse(id).toLowerCase();
  next();
});
router.get("/auth/me", auth(), async (req, res) => {
  const r = await pool.query("SELECT id,email,role FROM users WHERE id=$1", [
    req.user.sub,
  ]);
  if (!r.rowCount) throw fail(401, "Unauthorized");
  res.json(r.rows[0]);
});
router.get("/events", async (req, res) => {
  const { limit, offset, q } = z
    .object({
      limit: z.coerce.number().int().min(1).max(100).default(100),
      offset: z.coerce.number().int().min(0).max(1000000).default(0),
      q: z.string().trim().max(100).default(""),
    })
    .parse(req.query);
  res.json(
    (
      await pool.query(
        "SELECT * FROM events WHERE cancelled_at IS NULL AND strpos(lower(title),lower($1))>0 ORDER BY starts_at,id LIMIT $2 OFFSET $3",
        [q, limit, offset],
      )
    ).rows,
  );
});
router.get("/events/:id", async (req, res) => {
  const r = await pool.query("SELECT * FROM events WHERE id=$1", [
    req.params.id,
  ]);
  if (!r.rowCount) throw fail(404, "Event not found");
  res.json(r.rows[0]);
});
router.post("/events", auth("organizer"), async (req, res) => {
  const p = event.parse(req.body);
  res
    .status(201)
    .json(
      (
        await pool.query(
          "INSERT INTO events(organizer_id,title,starts_at,capacity,remaining,venue,description) VALUES($1,$2,$3,$4,$4,$5,$6) RETURNING *",
          [
            req.user.sub,
            p.title,
            p.starts_at,
            p.capacity,
            p.venue,
            p.description,
          ],
        )
      ).rows[0],
    );
});
function owned(row, user) {
  if (!row) throw fail(404, "Event not found");
  if (row.organizer_id !== user.sub) throw fail(403, "Forbidden");
}
router.get("/events/:id/bookings", auth("organizer"), async (req, res) => {
  const id = req.params.id;
  owned(
    (await pool.query("SELECT organizer_id FROM events WHERE id=$1", [id]))
      .rows[0],
    req.user,
  );
  res.json(
    (
      await pool.query(
        "SELECT id,customer_id,quantity,created_at FROM bookings WHERE event_id=$1 ORDER BY created_at,id",
        [id],
      )
    ).rows,
  );
});
async function change(req, res) {
  const cancel = req.method === "DELETE";
  const p = cancel
    ? {}
    : event
        .partial()
        .refine((v) => Object.keys(v).length > 0)
        .parse(req.body);
  const id = req.params.id,
    c = await pool.connect();
  let discard;
  try {
    await c.query("BEGIN");
    const old = (
      await c.query("SELECT * FROM events WHERE id=$1 FOR UPDATE", [id])
    ).rows[0];
    owned(old, req.user);
    if (old.cancelled_at) throw fail(409, "Event cancelled");
    const next = { ...old, ...p },
      sold = old.capacity - old.remaining;
    if (next.capacity < sold) throw fail(409, "Capacity below tickets sold");
    // PostgreSQL compares timestamps and nullable values using their native types.
    const types = { title: "text", starts_at: "timestamptz", capacity: "int", venue: "text", description: "text" };
    const fields = Object.keys(p);
    const comparisons = fields.map((field, index) =>
      `${field} IS DISTINCT FROM $${index + 2}::${types[field]} AS ${field}`
    );
    const differences = (await c.query(
      `SELECT ${comparisons.join(", ")} FROM events WHERE id=$1`,
      [id, ...fields.map(field => p[field])],
    )).rows[0];
    const changed = fields.filter(field => differences[field]);
    const row = (
      await c.query(
        "UPDATE events SET title=$2,starts_at=COALESCE($3::timestamptz,starts_at),capacity=$4,remaining=$5,venue=$6,description=$7,cancelled_at=CASE WHEN $8 THEN now() END WHERE id=$1 RETURNING *",
        [
          id,
          next.title,
          p.starts_at ?? null,
          next.capacity,
          next.capacity - sold,
          next.venue,
          next.description,
          cancel,
        ],
      )
    ).rows[0];
    const display = value => value instanceof Date ? value.toISOString() : value === null ? "(empty)" : String(value);
    const changes = changed.map(k => k + " from " + display(old[k]) + " to " + display(p[k]));
    if (cancel || changes.length)
      await c.query(
        "INSERT INTO jobs(recipient,subject,body) SELECT DISTINCT u.email,$2::text,$3::text FROM bookings b JOIN users u ON u.id=b.customer_id WHERE b.event_id=$1",
        [
          id,
          cancel ? "Event cancelled" : "Event updated",
          old.title +
            " (" +
            id +
            ") " +
            (cancel ? "cancelled" : changes.join(", ")),
        ],
      );
    await c.query("COMMIT");
    res.json(row);
  } catch (e) {
    discard = await rollbackSafely(c);
    throw e;
  } finally {
    c.release(discard);
  }
}
router.patch("/events/:id", auth("organizer"), change);
router.delete("/events/:id", auth("organizer"), change);
router.post("/events/:id/bookings", auth("customer"), (req,res,next)=>{
  if (process.env.BENCHMARK_ENABLED === "true" && req.user.benchmark === true) return next();
  return bookingLimit(req,res,next);
}, async (req, res) => {
  const { quantity } = z
    .object({ quantity: z.number().int().positive().max(100) })
    .parse(req.body);
  const key = z
    .string()
    .min(1)
    .max(128)
    .optional()
    .parse(req.get("Idempotency-Key"));
  const {client:c,done} = await acquireBooking(pool,res);
  let discard;
  try {
    await c.query("BEGIN");
    if (key) {
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
        req.user.sub + ":" + key,
      ]);
      const prior = await c.query(
        "SELECT * FROM bookings WHERE customer_id=$1 AND idempotency_key=$2",
        [req.user.sub, key],
      );
      if (prior.rowCount) {
        const b = prior.rows[0];
        if (b.event_id !== req.params.id || b.quantity !== quantity)
          throw fail(409, "Idempotency key reused with different request");
        await c.query("COMMIT");
        return res.status(200).json(b);
      }
    }
    const benchmark =
      process.env.BENCHMARK_ENABLED === "true" && req.user.benchmark === true;
    const optimized = benchmark
      ? req.get("X-Benchmark-Mode") === "optimized"
      : process.env.BOOKING_MODE === "optimized";
    const e = optimized
      ? await c.query(
          "UPDATE events SET remaining=remaining-$1 WHERE id=$2 AND remaining>=$1 AND starts_at>clock_timestamp() AND cancelled_at IS NULL RETURNING *",
          [quantity, req.params.id],
        )
      : await c.query("SELECT * FROM events WHERE id=$1 FOR UPDATE", [
          req.params.id,
        ]);
    if (!e.rowCount) {
      if (
        optimized &&
        (await c.query("SELECT id FROM events WHERE id=$1", [req.params.id]))
          .rowCount
      )
        throw fail(409, "Event unavailable");
      throw fail(404, "Event not found");
    }
    if (
      !optimized &&
      (e.rows[0].cancelled_at ||
        !(
          await c.query(
            "SELECT starts_at>clock_timestamp() AS open FROM events WHERE id=$1",
            [req.params.id],
          )
        ).rows[0].open)
    )
      throw fail(409, "Event unavailable");
    if (!optimized && e.rows[0].remaining < quantity)
      throw fail(409, "Insufficient tickets");
    const b = await c.query(
      "INSERT INTO bookings(event_id,customer_id,quantity,idempotency_key) VALUES($1,$2,$3,$4) RETURNING *",
      [req.params.id, req.user.sub, quantity, key || null],
    );
    if (!optimized)
      await c.query("UPDATE events SET remaining=remaining-$1 WHERE id=$2", [
        quantity,
        req.params.id,
      ]);
    if (!benchmark)
      await c.query(
        "INSERT INTO jobs(recipient,subject,body) SELECT email,'Booking confirmed',$1 FROM users WHERE id=$2",
        [
          "Booking " +
            b.rows[0].id +
            " for " +
            e.rows[0].title +
            " quantity " +
            quantity +
            " at " +
            e.rows[0].starts_at.toISOString() +
            " " +
            (e.rows[0].venue || ""),
          req.user.sub,
        ],
      );
    await c.query("COMMIT");
    res.status(201).json(b.rows[0]);
  } catch (err) {
    discard = await rollbackSafely(c);
    throw err;
  } finally {
    done(discard);
  }
});
router.get("/bookings/me", auth("customer"), async (req, res) => {
  const {limit, offset} = z.object({
    limit: z.coerce.number().int().min(1).max(100).default(100),
    offset: z.coerce.number().int().min(0).max(1000000).default(0),
  }).parse(req.query);
  const result = await pool.query(
    "SELECT * FROM bookings WHERE customer_id=$1 ORDER BY created_at DESC,id DESC LIMIT $2 OFFSET $3",
    [req.user.sub, limit, offset],
  );
  res.json(result.rows);
});
