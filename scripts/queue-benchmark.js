import {pool} from '../src/db.js';
import {processJob} from '../src/worker.js';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';

if(process.env.DISPOSABLE_DB!=='yes' || !['127.0.0.1','localhost'].includes(new URL(process.env.DATABASE_URL).hostname))
  throw new Error('Requires local disposable database');
const schema='bench_'+randomUUID().replaceAll('-','');
const clients=[];
try {
  await pool.query('CREATE SCHEMA '+schema);
  await pool.query(`CREATE TABLE ${schema}.jobs (LIKE public.jobs INCLUDING ALL)`);
  await pool.query(`INSERT INTO ${schema}.jobs(recipient,subject,body)
    SELECT 'test@example.invalid','Test','Test' FROM generate_series(1,1000)`);
  const seen=new Set();
  for(let i=0;i<4;i++){
    const client=await pool.connect();
    clients.push(client);
    await client.query('SET search_path='+schema);
  }
  const send=async job=>{
    assert.ok(!seen.has(job.id));
    seen.add(job.id);
    await new Promise(resolve=>setTimeout(resolve,10));
  };
  const start=performance.now();
  await Promise.all(clients.map(async db=>{while(await processJob({db,send})){} }));
  const elapsedMs=Math.round(performance.now()-start);
  const sent=Number((await pool.query('SELECT count(*) FROM '+schema+'.jobs WHERE sent_at IS NOT NULL')).rows[0].count);
  assert.equal(sent,1000);
  assert.equal(seen.size,sent);
  console.log(JSON.stringify({workers:4,simulatedSendMs:10,sent,elapsedMs,jobsPerSecond:Math.round(sent*1000/elapsedMs)}));
} finally {
  clients.forEach(c=>c.release(true));
  await pool.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');
  await pool.end();
}
