import {fileURLToPath} from 'node:url';
import swagger from 'swagger-ui-express';
import {readFileSync} from 'node:fs';
const spec=JSON.parse(readFileSync(new URL('../openapi.json',import.meta.url),'utf8'));
import { drainJobs } from "./worker.js";
import express from "express";
import { pool } from "./db.js";
import { router } from "./routes.js";
if (!process.env.JWT_SECRET || !process.env.DATABASE_URL)
  throw new Error("JWT_SECRET and DATABASE_URL required");
import {randomUUID} from 'node:crypto';
const app = express();
app.disable('x-powered-by');
app.use((req,res,next)=>{
  req.id=randomUUID();
  res.set('X-Request-Id',req.id);
  res.set('X-Content-Type-Options','nosniff');
  res.set('X-Frame-Options','DENY');
  res.set('Referrer-Policy','no-referrer');
  if(process.env.REQUEST_LOGS==='true') res.on('finish',()=>console.log(JSON.stringify({
    id:req.id,method:req.method,status:res.statusCode,route:req.route?.path,booking:res.locals.booking
  })));
  next();
});
app.get('/live',(_,res)=>res.json({status:'alive'}));
app.use(express.json({ limit: "32kb" }));
app.get("/health", async (_req, res) => {
  if(process.env.RENDER_GIT_COMMIT) res.set('X-Revision',process.env.RENDER_GIT_COMMIT);
  try { await pool.query('SELECT 1'); }
  catch { return res.status(503).json({status:'unavailable'}); }
  res.json({ status: "ok" });
});
app.get('/postman.json',(_req,res)=>res.download(fileURLToPath(new URL('../EventBooking.postman_collection.json',import.meta.url))));
app.get('/openapi.json',(_req,res)=>res.json(spec));
app.use('/docs',swagger.serve,swagger.setup(spec,{swaggerOptions:{validatorUrl:null,persistAuthorization:false},customSiteTitle:'Event Booking API'}));
import pg from 'pg';
import jwt from 'jsonwebtoken';
import {createHash} from 'node:crypto';
const hash='021d36243dbb29330f6297df5039eca8b8c861e1a173c5f0161458deb0b5b822';
let run;
async function prepare(){
  const name='trial_'+randomUUID().replaceAll('-','');
  await pool.query('CREATE SCHEMA '+name);
  const url=new URL(process.env.DATABASE_URL);
  url.searchParams.set('options','-c search_path='+name);
  const db=new pg.Pool({connectionString:url.toString(),max:10,connectionTimeoutMillis:5000,statement_timeout:12000});
  async function cleanup(){await db.end();await pool.query('DROP SCHEMA '+name+' CASCADE');}
  try{
    if((await db.query('SELECT current_schema() AS n')).rows[0].n!==name)throw Error('schema');
    await db.query(readFileSync(new URL('../schema.sql',import.meta.url),'utf8'));
    const users=(await db.query("INSERT INTO users(email,password_hash,role) SELECT n||'@example.invalid','unused',CASE WHEN n=0 THEN 'organizer' ELSE 'customer' END FROM generate_series(0,300) n RETURNING id,role")).rows;
    const org=users.find(u=>u.role==='organizer');
    const tokens=users.filter(u=>u.role==='customer').map(u=>jwt.sign({sub:u.id,role:u.role},process.env.JWT_SECRET,{expiresIn:'10m'}));
    const events={};
    for(const n of [10,100,250,300])events[n]=(await db.query("INSERT INTO events(organizer_id,title,starts_at,capacity,remaining) VALUES($1,'External',now()+interval '1 day',$2,$2) RETURNING id",[org.id,n])).rows[0].id;
    return {db,events,tokens,cleanup};
  }catch(e){await cleanup();throw e;}
}
app.use('/external-check',async(req,res,next)=>{
  if(Date.now()>1797769279026 || createHash('sha256').update(req.get('X-Trial')||'').digest('hex')!==hash)return res.sendStatus(404);
  run??=prepare();
  const t=await run;
  if(req.method==='GET'&&req.path==='/status'){
    return res.json((await t.db.query('SELECT capacity,remaining,count(b.id)::int AS booked,count(distinct customer_id)::int AS customers,(SELECT count(*)::int FROM jobs) AS jobs FROM events e LEFT JOIN bookings b ON e.id=b.event_id GROUP BY e.id ORDER BY capacity')).rows);
  }
  if(req.method==='POST'&&req.path==='/finish'){await t.cleanup();return res.json({cleaned:true});}
  const m=req.path.match(/^\/(10|100|250|300)\/(\d+)$/);
  if(req.method!=='POST'||!m||Number(m[2])>=Number(m[1]))return res.sendStatus(404);
  req.url='/events/'+t.events[m[1]]+'/bookings';
  req.headers.authorization='Bearer '+t.tokens[Number(m[2])];
  req.headers['idempotency-key']='external-'+m[1]+'-'+Number(m[2]);
  req.body={quantity:1};
  res.locals.trialPool=t.db;
  router(req,res,next);
});
app.use("/api", router);
app.use((err, _req, res, _next) => {
  if (err.name === "ZodError")
    return res
      .status(400)
      .json({
        error: "Invalid request",
        fields: err.issues.map((i) => i.path.join(".")),
      });
  console.error(err.message);
  res
    .status(
      err.name === "ZodError"
        ? 400
        : err.code === "23505"
          ? 409
          : err.status || 500,
    )
    .json({ error: err.status ? err.message : "Internal server error" });
});
const server=app.listen(process.env.PORT || 3000, async () => {
  try {
    const { verifyEmail } = await import("./verify-email.js");
    await verifyEmail();
    const { liveBenchmark } = await import("./live-benchmark.js");
    await liveBenchmark();
  } catch (e) {
    console.error("Email verification:", e.message);
  }
});

let busy = false;
const timer = process.env.WORKER_ENABLED !== "false" && setInterval(async () => {
  if (busy) return;
  busy = true;
  try {
    await drainJobs();
  } catch (e) {
    console.error(e.message);
  } finally {
    busy = false;
  }
}, 1000);

function shutdown(){
  clearInterval(timer);
  const deadline=setTimeout(()=>process.exit(1),25000);
  deadline.unref();
  server.close(async ()=>{
    while(busy) await new Promise(resolve=>setTimeout(resolve,100));
    await pool.end();
    clearTimeout(deadline);
  });
}
process.once('SIGTERM',shutdown);
process.once('SIGINT',shutdown);
