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
    const retry=process.argv.includes('--retry');
    const overload=retry||process.argv.includes('--overload');
    const admission=overload||process.argv.includes('--admission');
    const burst=admission||process.argv.includes('--burst');
    for(let round=1;round<=(burst?3:1);round++)
    for(const variant of (overload?['bounded']:admission?['control','bounded']:['baseline','optimized'])){
      const label=overload||round!==2?variant:({control:'bounded',bounded:'control',baseline:'optimized',optimized:'baseline'})[variant];
      const mode=admission?'optimized':label;
      const {stdout}=await promisify(execFile)(process.execPath,[retry?'scripts/retry.js':burst?'scripts/burst.js':'scripts/host-stage.js'],{
        env:{OVERLOAD:overload?'yes':'',TRIAL_GATE:admission?label:'',ROUND:String(round),PATH:process.env.PATH,DATABASE_URL:url.toString(),BOOKING_MODE:mode,TRIAL_SCHEMA:schema},
        timeout:retry?270000:overload?150000:110000
      });
      if(burst) console.log(stdout.trim());
      else console.log('ISOLATED_RESULT',stdout.trim());
    }
  } finally {
    await db.query('DROP SCHEMA '+schema+' CASCADE');
    console.log('ISOLATED_CLEANUP complete');
  }
} finally {db.release(true); await pool.end();}
