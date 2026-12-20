import {bookTickets} from '../client/book.js';
// Local disposable PostgreSQL only. Starts an isolated API process; never sends email.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { pool } from '../src/db.js';

if(!/^trial_[a-f0-9]{32}$/.test(process.env.TRIAL_SCHEMA) ||
  (await pool.query('SELECT current_schema() AS name')).rows[0].name!==process.env.TRIAL_SCHEMA)
  throw new Error('Trial schema required');
const mode = process.env.BOOKING_MODE || 'optimized';
if (!['baseline','optimized'].includes(mode)) throw new Error('Invalid mode');
const secret = randomUUID();
const port = 43127;
const child = spawn(process.execPath, ['scripts/trial-api.js'], { env: { ...process.env,
  PORT: String(port), JWT_SECRET: secret, WORKER_ENABLED: 'false', BOOKING_MODE: mode,
  BENCHMARK_ENABLED: 'false', VERIFY_EMAIL_TO: '', RESEND_API_KEY: '', EMAIL_FROM: '' },
  stdio: 'ignore' });
const base = 'http://127.0.0.1:' + port;
const sign = (id, role) => jwt.sign({ sub: id, role }, secret, { expiresIn: '1h' });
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
  const customers=(await pool.query(`INSERT INTO users(email,password_hash,role)
    SELECT $1||n||'@example.invalid','unused','customer' FROM generate_series(1,500) n RETURNING id`,[run])).rows.map(u=>sign(u.id,'customer'));
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const round=Number(process.env.ROUND);
  for(const size of [[300,400,500],[400,500,300],[500,300,400]][round-1]){
    const eventId=(await pool.query(`INSERT INTO events(organizer_id,title,starts_at,capacity,remaining)
      VALUES($1,'Retry',now()+interval '1 day',$2,$2) RETURNING id`,[org,size])).rows[0].id;
    const results=await Promise.all(customers.slice(0,size).map(async token=>{
      const start=performance.now();
      const result=await bookTickets({base,eventId,token,quantity:1,key:randomUUID()});
      return {...result,ms:Math.round(performance.now()-start)};
    }));
    const counts={},first={},last={};
    for(const r of results){
      for(const status of r.attempts) counts[status]=(counts[status]||0)+1;
      const initial=r.attempts[0];
      first[initial]=(first[initial]||0)+1;
      last[r.status]=(last[r.status]||0)+1;
    }
    if(counts.network||counts.timeout) await pause(18000);
    const remaining=(await pool.query('SELECT remaining FROM events WHERE id=$1',[eventId])).rows[0].remaining;
    const bookings=(await pool.query(`SELECT b.id,b.customer_id,b.idempotency_key,b.quantity,
      count(j.id)::int AS jobs FROM bookings b JOIN users u ON u.id=b.customer_id
      LEFT JOIN jobs j ON j.recipient=u.email AND j.subject='Booking confirmed'
        AND split_part(j.body,' ',2)=b.id::text
      WHERE b.event_id=$1 GROUP BY b.id`,[eventId])).rows;
    const byKey=new Map(bookings.map(b=>[b.idempotency_key,b]));
    const successes=results.filter(r=>r.ok);
    const times=successes.map(r=>r.ms).sort((a,b)=>a-b);
    const ok=remaining+bookings.length===size && bookings.length===successes.length &&
      new Set(bookings.map(b=>b.customer_id)).size===bookings.length &&
      bookings.every(b=>b.quantity===1&&b.jobs===1) &&
      successes.every(r=>byKey.get(r.key)?.id===r.data.id);
    console.log('BURST_DATA '+JSON.stringify({round,size,first,counts,last,successes:successes.length,
      p95:times[Math.ceil(times.length*.95)-1],booked:bookings.length,remaining,ok}));
    if(!ok) throw Error('Reconciliation failed');
    await pause(1000);
  }
} finally {child.kill();await pool.end();}
