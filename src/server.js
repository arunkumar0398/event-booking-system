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
const app = express();
app.use(express.json({ limit: "32kb" }));
app.get("/health", async (_req, res) => {
  await pool.query("SELECT 1");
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
app.listen(process.env.PORT || 3000, async () => {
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
if (process.env.WORKER_ENABLED !== "false") setInterval(async () => {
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
