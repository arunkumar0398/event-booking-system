import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import bcrypt from "bcryptjs";
import { pool } from "../src/db.js";

test("roles, concurrent inventory and retry protection", async () => {
  if (!process.env.DATABASE_URL)
    throw new Error("Use a disposable DATABASE_URL");
  await pool.query(await readFile("schema.sql", "utf8"));
  const password = "test-password-123";
  await pool.query(
    "INSERT INTO users(email,password_hash,role) VALUES('organizer@example.com',$1,'organizer')",
    [await bcrypt.hash(password, 10)],
  );
  const child = spawn(process.execPath, ["src/server.js"], {
    env: {
      ...process.env,
      PORT: "3199", WORKER_ENABLED: "false", VERIFY_EMAIL_TO: "", BENCHMARK_ENABLED: "false",
      JWT_SECRET: "test-only-secret-for-integration-tests",
    },
    stdio: "ignore",
  });
  const base = "http://127.0.0.1:3199";
  const call = async (path, body, token, key) => {
    const r = await fetch(base + "/api" + path, {
      method: body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(key ? { "Idempotency-Key": key } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, body: await r.json() };
  };
  try {
    for (let i = 0; i < 60; i++) {
      try {
        await fetch(base + "/health");
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    const org = (
      await call("/auth/login", { email: "organizer@example.com", password })
    ).body.token;
    assert.equal(
      (
        await call("/auth/register", {
          email: "customer@example.com",
          password,
        })
      ).status,
      201,
    );
    const customer = (
      await call("/auth/login", { email: "customer@example.com", password })
    ).body.token;
    const event = {
      title: "Test event",
      starts_at: "2030-01-01T12:00:00Z",
      capacity: 5,
    };
    assert.equal((await call("/events", event, customer)).status, 403);
    const created = await call("/events", event, org);
    assert.equal(created.status, 201);
    const path = "/events/" + created.body.id + "/bookings";
    assert.equal((await call(path, { quantity: 1 }, org)).status, 403);
    const retries = await Promise.all(
      Array.from({ length: 5 }, () =>
        call(path, { quantity: 1 }, customer, "same-key"),
      ),
    );
    assert.equal(retries.filter((r) => r.status === 201).length, 1);
    assert.equal(new Set(retries.map((r) => r.body.id)).size, 1);
    const results = await Promise.all(
      Array.from({ length: 12 }, () => call(path, { quantity: 1 }, customer)),
    );
    assert.equal(results.filter((r) => r.status === 201).length, 4);
    assert.equal(results.filter((r) => r.status === 409).length, 8);
    assert.equal(
      (
        await pool.query("SELECT remaining FROM events WHERE id=$1", [
          created.body.id,
        ])
      ).rows[0].remaining,
      0,
    );
    assert.equal(
      Number((await pool.query("SELECT count(*) FROM jobs")).rows[0].count),
      5,
    );
    const request = async (url, method, token, body) => {
      const r = await fetch(base + "/api" + url, {
        method,
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
      return { status: r.status, data: await r.json() };
    };
    const url = "/events/" + created.body.id;
    assert.equal(
      (await call("/auth/me", null, customer)).body.role,
      "customer",
    );
    assert.equal((await call(url)).body.remaining, 0);
    assert.equal((await call("/events/invalid")).status, 400);
    assert.equal((await call("/events?q=Test&limit=1")).body.length, 1);
    await pool.query(
      "INSERT INTO users(email,password_hash,role) SELECT 'other@example.com',password_hash,role FROM users WHERE role='organizer' LIMIT 1",
    );
    const other = (
      await call("/auth/login", { email: "other@example.com", password })
    ).body.token;
    for (const method of ["PATCH", "DELETE"])
      assert.equal(
        (await request(url, method, other, { title: "Forbidden" })).status,
        403,
      );
    assert.equal((await call(path, null, other)).status, 403);
    assert.equal((await call(path, null, org)).body.length, 5);
    assert.equal(
      (await request(url, "PATCH", org, { capacity: 4 })).status,
      409,
    );
    assert.equal(
      (
        await request(url, "PATCH", org, {
          capacity: 8,
          venue: "Hall A",
          description: "Talk",
          starts_at: "2031-01-01T00:00:00Z",
        })
      ).data.remaining,
      3,
    );
    assert.equal((await call(path, { quantity: 0 }, customer)).status, 400);
    assert.equal(
      (await call(path, { quantity: 2 }, customer, "same-key")).status,
      409,
    );
    assert.equal((await call(path, { quantity: 1 })).status, 401);
    assert.equal((await request(url, "DELETE", org)).status, 200);
    assert.equal((await call(path, { quantity: 1 }, customer)).status, 409);
    assert.equal((await call("/events")).body.length, 0);
    assert.equal((await pool.query("SELECT * FROM jobs")).rowCount, 7);
    assert.equal(
      (
        await call(
          "/events",
          { ...event, starts_at: "2020-01-01T00:00:00Z" },
          org,
        )
      ).status,
      400,
    );
    const second = {email:'second@example.com',password};
    await call('/auth/register',second);
    const token = (await call('/auth/login',second)).body.token;
    const target = '/events/'+(await call('/events',event,org)).body.id;
    for(const t of [customer,customer,token])
      assert.equal((await call(target+'/bookings',{quantity:1},t)).status,201);
    assert.equal((await request(target,'PATCH',org,{venue:'New Hall'})).status,200);
    const history = await call('/bookings/me?limit=2&offset=0',null,customer);
    const nextPage = await call('/bookings/me?limit=2&offset=2',null,customer);
    assert.equal(history.body.length,2);
    assert.equal(nextPage.body.length,2);
    assert.equal(new Set([...history.body,...nextPage.body].map(b=>b.id)).size,4);
    assert.equal((await call('/bookings/me?limit=101',null,customer)).status,400);
    assert.equal((await call('/bookings/me?offset=-1',null,customer)).status,400);
    const jobs = await pool.query("SELECT recipient FROM jobs WHERE subject='Event updated' AND body LIKE '%New Hall%' ORDER BY recipient");
    assert.deepEqual(jobs.rows.map(r=>r.recipient),['customer@example.com',second.email]);
    // Native comparisons preserve subsecond timestamps and distinguish NULL from text.
    const precise = await call('/events',{...event,starts_at:'2031-01-01T00:00:00.001Z'},org);
    const precisePath='/events/'+precise.body.id;
    assert.equal((await call(precisePath+'/bookings',{quantity:1},customer)).status,201);
    const updates=async()=>Number((await pool.query(
      "SELECT count(*) FROM jobs WHERE subject='Event updated' AND body LIKE $1",
      ['%'+precise.body.id+'%'])).rows[0].count);
    assert.equal(await updates(),0);
    assert.equal((await request(precisePath,'PATCH',org,{starts_at:'2031-01-01T00:00:00.999Z'})).status,200);
    assert.equal(await updates(),1);
    assert.equal((await request(precisePath,'PATCH',org,{venue:'null',description:'null'})).status,200);
    assert.equal(await updates(),2);
    assert.equal((await request(precisePath,'PATCH',org,{venue:'null',description:'null',starts_at:'2030-12-31T19:00:00.999-05:00'})).status,200);
    assert.equal(await updates(),2);
    // Force a client deadline while the booking transaction waits for inventory.
    const slowId=(await call('/events',event,org)).body.id;
    const slowPath='/events/'+slowId+'/bookings';
    const blocker=await pool.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT id FROM events WHERE id=$1 FOR UPDATE',[slowId]);
      const timed=assert.rejects(fetch(base+'/api'+slowPath,{
        method:'POST',signal:AbortSignal.timeout(750),
        headers:{Authorization:'Bearer '+customer,'Content-Type':'application/json','Idempotency-Key':'lost-response'},
        body:JSON.stringify({quantity:1})
      }),{name:'TimeoutError'});
      await timed;
      const waiting=await blocker.query('SELECT pid FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))');
      assert.ok(waiting.rowCount>0);
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
    const recovered=await call(slowPath,{quantity:1},customer,'lost-response');
    assert.equal(recovered.status,200);
    assert.equal((await call('/events/'+slowId)).body.remaining,4);
    assert.equal((await pool.query('SELECT id FROM bookings WHERE event_id=$1',[slowId])).rowCount,1);
    assert.equal((await pool.query('SELECT id FROM jobs WHERE body LIKE $1',['%'+recovered.body.id+'%'])).rowCount,1);
    const expired = await call("/events", event, org);
    await pool.query(
      "UPDATE events SET starts_at=now()-interval '1 day' WHERE id=$1",
      [expired.body.id],
    );
    assert.equal(
      (
        await call(
          "/events/" + expired.body.id + "/bookings",
          { quantity: 1 },
          customer,
        )
      ).status,
      409,
    );
  } finally {
    child.kill();
    await pool.end();
  }
});
