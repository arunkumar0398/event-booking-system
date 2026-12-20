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
// Short-lived trial deployment. Only aggregate measurements are returned.
import {spawn} from 'node:child_process';
if(process.env.RENDER_EXTERNAL_URL==='https://event-booking-system-c3mw.onrender.com' &&
   Date.now()<Date.parse('2026-12-20T11:50:00Z')){
  const report={rows:[],cleaned:false,exit:null};
  app.get('/trial-summary',(_,res)=>res.set('Cache-Control','no-store').json(report));
  setTimeout(()=>{
    const run=spawn(process.execPath,['scripts/isolated.js','--overload'],{
      env:{PATH:process.env.PATH,DATABASE_URL:process.env.DATABASE_URL},stdio:['ignore','pipe','ignore']
    });
    let buf='';
    run.stdout.on('data',data=>{
      buf+=data;
      const lines=buf.split('\n');
      buf=lines.pop();
      for(const line of lines){
        if(line.startsWith('BURST_DATA '))report.rows.push(JSON.parse(line.slice(11)));
        if(line==='ISOLATED_CLEANUP complete')report.cleaned=true;
      }
    });
    run.on('close',code=>{report.exit=code;console.log('Trial complete',code,report.cleaned);});
  },10000);
}


