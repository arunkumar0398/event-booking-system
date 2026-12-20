import {pool} from '../src/db.js';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const schema='trial_'+randomUUID().replaceAll('-','');
const db=await pool.connect();
try {
  await db.query('CREATE SCHEMA '+schema);
  try {
    await db.query('SET search_path TO '+schema);
    await db.query(await readFile(new URL('../schema.sql',import.meta.url),'utf8'));
    const url=new URL(process.env.DATABASE_URL);
    url.searchParams.set('options','-c search_path='+schema);
    for(const mode of ['baseline','optimized']){
      const {stdout}=await promisify(execFile)(process.execPath,['scripts/host-stage.js'],{
        env:{PATH:process.env.PATH,DATABASE_URL:url.toString(),BOOKING_MODE:mode,TRIAL_SCHEMA:schema},
        timeout:110000
      });
      console.log('ISOLATED_RESULT',stdout.trim());
    }
  } finally {
    await db.query('DROP SCHEMA '+schema+' CASCADE');
    console.log('ISOLATED_CLEANUP complete');
  }
} finally {db.release(true); await pool.end();}
