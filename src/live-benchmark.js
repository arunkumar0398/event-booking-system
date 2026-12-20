import {pool} from './db.js';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import {randomUUID} from 'node:crypto';
export async function liveBenchmark(){
 if(process.env.BENCHMARK_ENABLED!=='true')return;
 const marker='BENCHMARK 2026-12-20'+(process.env.BENCHMARK_EXTENDED==='true'?' extended':'');
 if((await pool.query('SELECT id FROM events WHERE title LIKE $1 LIMIT 1',[marker+'%'])).rowCount){console.log('Benchmark already ran');return;}
 const org=(await pool.query("SELECT id FROM users WHERE email=$1 AND role='organizer'",[process.env.SEED_EMAIL])).rows[0];
 if(!org)throw new Error('Organizer missing');
 const customer=(await pool.query("INSERT INTO users(email,password_hash,role) VALUES($1,$2,'customer') RETURNING id",['benchmark-'+randomUUID()+'@example.com',await bcrypt.hash(randomUUID(),10)])).rows[0];
 const token=jwt.sign({sub:customer.id,role:'customer',benchmark:true},process.env.JWT_SECRET,{expiresIn:'10m'});
 const base=process.env.RENDER_EXTERNAL_URL||'http://127.0.0.1:'+(process.env.PORT||3000);
 const results=[];
 for(const users of (process.env.BENCHMARK_EXTENDED==='true'?[300,500]:[10,25,50,100,200])){
  for(const mode of ['baseline','optimized']){
   const event=(await pool.query("INSERT INTO events(organizer_id,title,starts_at,capacity,remaining) VALUES($1,$2,now()+interval '1 day',$3,$3) RETURNING id",[org.id,marker+' '+mode+' '+users,users])).rows[0];
   const start=performance.now(),latencies=[],counts={};
   await Promise.all(Array.from({length:users},async()=>{
    const t=performance.now();
    try{
     const r=await fetch(base+'/api/events/'+event.id+'/bookings',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','Idempotency-Key':randomUUID(),'X-Benchmark-Mode':mode},body:'{"quantity":1}',signal:AbortSignal.timeout(15000)});
     await r.arrayBuffer();counts[r.status]=(counts[r.status]||0)+1;
    }catch{counts.error=(counts.error||0)+1;}
    latencies.push(performance.now()-t);
   }));
   latencies.sort((a,b)=>a-b);
   const inventory=(await pool.query('SELECT remaining,(SELECT coalesce(sum(quantity),0) FROM bookings WHERE event_id=$1) AS sold FROM events WHERE id=$1',[event.id])).rows[0];
   results.push({mode,users,counts,elapsedMs:Math.round(performance.now()-start),p95Ms:Math.round(latencies[Math.ceil(users*.95)-1]),inventory});
  }
 }
 console.log('BENCHMARK_RESULT '+JSON.stringify(results));
}
