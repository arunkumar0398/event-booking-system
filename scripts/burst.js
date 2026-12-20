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
  const customers=(await pool.query(`INSERT INTO users(email,password_hash,role)
    SELECT $1||n||'@example.invalid','unused','customer' FROM generate_series(1,500) n RETURNING id`,[run])).rows.map(u=>sign(u.id,'customer'));
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const overload=process.env.OVERLOAD==='yes';
  const sizes=overload?[[300,400,500],[400,500,300],[500,300,400]][Number(process.env.ROUND)-1]
    :process.env.TRIAL_GATE?[250]:[200,250,300,400,500];
  for(const size of sizes){
    const id=(await pool.query(`INSERT INTO events(organizer_id,title,starts_at,capacity,remaining)
      VALUES($1,'Burst',now()+interval '1 day',$2,$2) RETURNING id`,[org,size])).rows[0].id;
    const path='/events/'+id+'/bookings';
    const submit=async (i,key)=>{
      const start=performance.now();
      try {
        const response=await call(path,customers[i],'POST',{quantity:1},key);
        await response.arrayBuffer();
        return {i,key,status:response.status,retry:response.headers.get('retry-after'),ms:performance.now()-start};
      } catch(e) {
        return {i,key,status:e.name==='TimeoutError'?'timeout':'network',ms:performance.now()-start};
      }
    };
    const requests=await Promise.all(Array.from({length:size},(_,i)=>submit(i,randomUUID())));
    const busy=requests.filter(r=>r.status===503);
    const accepted=requests.filter(r=>r.status===201).map(r=>r.ms).sort((a,b)=>a-b);
    const overloadStats=overload?{
      retryAfter2:busy.filter(r=>r.retry==='2').length,
      acceptedP95:Math.round(accepted[Math.ceil(accepted.length*.95)-1])||null
    }:{};
    const snapshot=async()=> (await pool.query(`SELECT remaining,
      ARRAY(SELECT idempotency_key FROM bookings WHERE event_id=$1) AS keys
      FROM events WHERE id=$1`,[id])).rows[0];
    const initial=await snapshot();
    const failed=requests.filter(r=>r.status!==201);
    if(failed.some(r=>typeof r.status!=='number') || (!process.env.TRIAL_GATE && failed.length)) await pause(18000);
    const settled=failed.length?await snapshot():initial;
    const committed=new Set(settled.keys);
    const ambiguous=failed.filter(r=>committed.has(r.key));
    const counts={};
    for(const r of requests) counts[r.status]=(counts[r.status]||0)+1;
    const sorted=requests.map(r=>r.ms).sort((a,b)=>a-b);
    const percentile=q=>Math.round(sorted[Math.ceil(size*q)-1]);
    const samples=await (await fetch(base+'/samples')).json();
    const p95=key=>{
      const values=samples.map(x=>x[key]).filter(Number.isFinite).sort((a,b)=>a-b);
      return values[Math.ceil(values.length*.95)-1]??null;
    };
    const reasons={};
    for(const s of samples) if(s.reason) reasons[s.reason]=(reasons[s.reason]||0)+1;
    const metrics={gate:process.env.TRIAL_GATE,samples:samples.length,reasons,
      poolP95:p95('poolMs'),queueP95:p95('queueMs'),peakWaiters:Math.max(0,...samples.map(x=>x.waiting||0))};
    let replay=0;
    for(const r of ambiguous.slice(0,3)){
      if((await submit(r.i,r.key)).status===200) replay++;
    }
    if(replay) await (await fetch(base+'/samples')).json();
    const final=await snapshot();
    const ok=final.remaining+final.keys.length===size && final.keys.length===committed.size &&
      requests.every(r=>r.status!==201||committed.has(r.key)) && replay===Math.min(3,ambiguous.length);
    console.log('BURST_DATA '+JSON.stringify({round:Number(process.env.ROUND),mode,size,counts,metrics,...overloadStats,
      p50:percentile(.5),p95:percentile(.95),p99:percentile(.99),initial:initial.keys.length,
      settled:committed.size,failedButCommitted:ambiguous.length,replay,ok}));
    if(!ok)throw Error('Unexpected inventory or replay');
    if(failed.length && !overload) break;
    await pause(1000);
  }
} finally {child.kill();await pool.end();}
