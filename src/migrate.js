import {pool} from './db.js';
import {readFile} from 'node:fs/promises';
const c=await pool.connect();
try {
 await c.query('BEGIN');
 await c.query('SELECT pg_advisory_xact_lock(78422911)');
 const r=await c.query("SELECT to_regclass('public.users') AS users");
 if(!r.rows[0].users) await c.query(await readFile(new URL('../schema.sql',import.meta.url),'utf8'));
 await c.query('COMMIT');
} catch(e){await c.query('ROLLBACK');throw e;} finally{c.release();await pool.end();}
