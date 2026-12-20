import bcrypt from 'bcryptjs';
import {pool} from './db.js';
if(!process.env.SEED_EMAIL||!process.env.SEED_PASSWORD||process.env.SEED_PASSWORD.length<10)throw new Error('Set SEED_EMAIL and SEED_PASSWORD (10+ characters)');
await pool.query("INSERT INTO users(email,password_hash,role) VALUES($1,$2,'organizer') ON CONFLICT(email) DO NOTHING",[process.env.SEED_EMAIL.toLowerCase(),await bcrypt.hash(process.env.SEED_PASSWORD,12)]);
await pool.end();
