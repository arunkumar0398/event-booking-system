import { pool } from '../src/db.js';
try {
  if(!process.env.DATABASE_URL) throw new Error('DATABASE_URL required');
  const [command,id] = process.argv.slice(2);
  if(command==='retry' && id){
    const result=await pool.query(`UPDATE jobs SET attempts=0, failed_at=NULL,
      available_at=now(), last_error=NULL
      WHERE id=$1 AND failed_at IS NOT NULL AND sent_at IS NULL RETURNING id`,[id]);
    if(!result.rowCount) throw new Error('No failed unsent job with this ID');
    console.log('Requeued',result.rows[0].id);
  } else if(command==='status'){
    console.table((await pool.query(`SELECT
      count(*) FILTER(WHERE failed_at IS NOT NULL) AS failed,
      count(*) FILTER(WHERE leased_until>now() AND failed_at IS NULL) AS leased,
      count(*) FILTER(WHERE available_at<=now() AND failed_at IS NULL
        AND (leased_until IS NULL OR leased_until<=now())) AS ready,
      count(*) FILTER(WHERE available_at>now() AND failed_at IS NULL) AS delayed
      FROM jobs WHERE sent_at IS NULL`)).rows);
  } else throw new Error('Use status or retry <job-uuid>');
} finally {await pool.end();}
