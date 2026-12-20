// Local disposable PostgreSQL only. Starts an isolated API process; never sends email.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { pool } from '../src/db.js';

const url = new URL(process.env.DATABASE_URL || 'postgres://invalid');
if (process.env.DISPOSABLE_DB !== 'yes' || !['localhost','127.0.0.1'].includes(url.hostname))
  throw new Error('Set DISPOSABLE_DB=yes and use a local disposable DATABASE_URL');
const secret = randomUUID();
const port = 43127;
const child = spawn(process.execPath, ['src/server.js'], { env: { ...process.env,
  PORT: String(port), JWT_SECRET: secret, WORKER_ENABLED: 'false', BOOKING_MODE: 'optimized',
  BENCHMARK_ENABLED: 'false', VERIFY_EMAIL_TO: '', RESEND_API_KEY: '', EMAIL_FROM: '' },
  stdio: 'ignore' });
const base = 'http://127.0.0.1:' + port;
const sign = (id, role) => jwt.sign({ sub: id, role }, secret, { expiresIn: '1h' });
const call = (path, token, method, body, key) => fetch(base + '/api' + path, {
  method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
    ...(key ? { 'Idempotency-Key': key } : {}) }, body: JSON.stringify(body),
  signal: AbortSignal.timeout(15000)
});
try {
  let ready = false;
  for (let i=0;i<100;i++) {
    try { if ((await fetch(base + '/health')).ok) { ready=true; break; } } catch {}
    if (child.exitCode !== null) break;
    await new Promise(r => setTimeout(r, 100));
  }
  if (!ready) throw new Error('Local API failed to start');
  const run = randomUUID();
  const org = (await pool.query("INSERT INTO users(email,password_hash,role) VALUES($1,'unused','organizer') RETURNING id", [run+'@example.invalid'])).rows[0].id;
  const customers = [];
  for (let i=0;i<60;i++) {
    const id = (await pool.query("INSERT INTO users(email,password_hash,role) VALUES($1,'unused','customer') RETURNING id", [run+'-'+i+'@example.invalid'])).rows[0].id;
    customers.push(sign(id,'customer'));
  }
  for (const users of [10,30,60]) {
    const event = (await pool.query("INSERT INTO events(organizer_id,title,starts_at,capacity,remaining) VALUES($1,'Load test',now()+interval '1 day',100000,100000) RETURNING id", [org])).rows[0].id;
    const counts = {}, latencies = [];
    const end = Date.now()+5000;
    const record = async (path,token,method,body,key) => {
      const start=Date.now();
      try { const r=await call(path,token,method,body,key); await r.arrayBuffer(); counts[r.status]=(counts[r.status]||0)+1; }
      catch { counts.error=(counts.error||0)+1; }
      latencies.push(Date.now()-start);
    };
    await Promise.all([
      ...customers.slice(0,users).map(async token => {
        while(Date.now()<end) await record('/events/'+event+'/bookings',token,'POST',{quantity:1},randomUUID());
      }),
      (async()=>{ let i=0; while(Date.now()<end) {
        await record('/events/'+event,sign(org,'organizer'),'PATCH',{venue:'Room '+(++i)});
        await new Promise(r=>setTimeout(r,250));
      }})()
    ]);
    const row=(await pool.query('SELECT e.remaining, coalesce(sum(b.quantity),0)::int AS booked FROM events e LEFT JOIN bookings b ON b.event_id=e.id WHERE e.id=$1 GROUP BY e.id',[event])).rows[0];
    latencies.sort((a,b)=>a-b);
    console.log(JSON.stringify({users,seconds:5,counts,p95ms:latencies[Math.ceil(latencies.length*.95)-1],booked:row.booked,inventoryReconciles:row.remaining+row.booked===100000}));
  }
} finally { child.kill(); await pool.end(); }
