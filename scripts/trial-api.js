import express from 'express';
import {router} from '../src/routes.js';
import {pool} from '../src/db.js';
if(!/^trial_[a-f0-9]{32}$/.test(process.env.TRIAL_SCHEMA) ||
  (await pool.query('SELECT current_schema() AS name')).rows[0].name!==process.env.TRIAL_SCHEMA)
  throw new Error('Trial schema required');
const app=express();
app.use(express.json({limit:'32kb'}));
app.get('/health',(_,res)=>res.json({status:'ok'}));
app.use('/api',router);
app.use((err,req,res,next)=>res.status(err.status||500).end());
app.listen(Number(process.env.PORT),'127.0.0.1');
