import {pool} from '../src/db.js';
if(process.env.DISPOSABLE_DB!=='yes'||new URL(process.env.DATABASE_URL).hostname!=='127.0.0.1') throw Error('Local disposable DB required');
const db=await pool.connect();
try {
 await db.query('BEGIN');
 await db.query('CREATE TEMP TABLE bookings (LIKE public.bookings INCLUDING ALL)');
 await db.query('DROP INDEX IF EXISTS pg_temp.bookings_customer_id_created_at_idx');
 await db.query(`INSERT INTO bookings(customer_id,event_id,quantity)
 SELECT md5((n%1000)::text)::uuid,gen_random_uuid(),1 FROM generate_series(1,100000) n`);
 await db.query('ANALYZE bookings');
 for(const stage of ['before','after']){
   if(stage==='after') await db.query('CREATE INDEX ON bookings(customer_id,created_at)');
   const times=[];
   let plan;
   for(let i=0;i<7;i++){
     const result=await db.query("EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) SELECT * FROM bookings WHERE customer_id=md5('5')::uuid");
     const data=result.rows[0]['QUERY PLAN'][0];
     plan=data.Plan;
     times.push(data['Execution Time']);
   }
   console.log(JSON.stringify({stage,scan:plan['Node Type'],rows:plan['Actual Rows'],medianMs:times.sort((a,b)=>a-b)[3],localHits:plan['Local Hit Blocks']}));
 }
} finally {await db.query('ROLLBACK');db.release();await pool.end();}
