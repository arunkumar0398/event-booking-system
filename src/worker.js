import {pool} from './db.js';
export async function processJob(){
 const c=await pool.connect();
 try{
 await c.query('BEGIN');
 const r=await c.query('SELECT * FROM jobs WHERE sent_at IS NULL AND available_at<=now() ORDER BY available_at LIMIT 1 FOR UPDATE SKIP LOCKED');
 if(!r.rowCount){await c.query('COMMIT');return;}
 const j=r.rows[0];
 try{
 if(!process.env.RESEND_API_KEY||!process.env.EMAIL_FROM)throw new Error('Email configuration missing');
 const response=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+process.env.RESEND_API_KEY,'Content-Type':'application/json','Idempotency-Key':j.id},body:JSON.stringify({from:process.env.EMAIL_FROM,to:[j.recipient],subject:j.subject,text:j.body}),signal:AbortSignal.timeout(10000)});
 if(!response.ok){const detail=await response.json().catch(()=>({}));throw new Error('Email provider rejected request HTTP '+response.status+': '+String(detail.message||detail.name||'unknown error').slice(0,300));}
 await c.query('UPDATE jobs SET sent_at=now() WHERE id=$1',[j.id]);
 }catch(e){await c.query("UPDATE jobs SET attempts=attempts+1, available_at=now()+interval '1 minute' WHERE id=$1",[j.id]);console.error(e.message);}
 await c.query('COMMIT');
 }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
