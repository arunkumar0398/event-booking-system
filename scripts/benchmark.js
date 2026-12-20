import {spawn} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import {pool} from '../src/db.js';

// Requires a fresh disposable database. No email credentials are used.
await pool.query(await readFile('schema.sql','utf8'));
const hash=await bcrypt.hash('benchmark-password',10);
const org=(await pool.query("INSERT INTO users(email,password_hash,role) VALUES('org@example.com',$1,'organizer') RETURNING id",[hash])).rows[0].id;
const customer=(await pool.query("INSERT INTO users(email,password_hash,role) VALUES('customer@example.com',$1,'customer') RETURNING id",[hash])).rows[0].id;
const secret='local-benchmark-secret-only';
const token=jwt.sign({sub:customer,role:'customer'},secret);
const results=[];
for(const mode of ['baseline','optimized']){
 const child=spawn(process.execPath,['src/server.js'],{env:{...process.env,PORT:'3198',JWT_SECRET:secret,BOOKING_MODE:mode,RESEND_API_KEY:'',EMAIL_FROM:''},stdio:'ignore'});
 try{
  for(let i=0;i<80;i++){try{await fetch('http://127.0.0.1:3198/health');break;}catch{await new Promise(r=>setTimeout(r,100));}}
  for(const users of [10,25,50,100,200,500,1000]){
   const event=(await pool.query("INSERT INTO events(organizer_id,title,starts_at,capacity,remaining) VALUES($1,'Load test',now()+interval '1 day',$2,$2) RETURNING id",[org,users])).rows[0].id;
   const start=performance.now(),latencies=[],counts={};
   await Promise.all(Array.from({length:users},async()=>{
    const t=performance.now();
    try{
     const r=await fetch('http://127.0.0.1:3198/api/events/'+event+'/bookings',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID()},body:'{"quantity":1}',signal:AbortSignal.timeout(15000)});
     await r.arrayBuffer();counts[r.status]=(counts[r.status]||0)+1;
    }catch{counts.error=(counts.error||0)+1;}
    latencies.push(performance.now()-t);
   }));
   latencies.sort((a,b)=>a-b);
   const inventory=(await pool.query('SELECT remaining,(SELECT coalesce(sum(quantity),0) FROM bookings WHERE event_id=$1) AS sold FROM events WHERE id=$1',[event])).rows[0];
   results.push({mode,users,counts,elapsedMs:Math.round(performance.now()-start),p95Ms:Math.round(latencies[Math.ceil(users*.95)-1]),inventory});
  }
 }finally{child.kill();await new Promise(r=>child.once('exit',r));}
}
console.log(JSON.stringify(results,null,2));
await pool.end();
