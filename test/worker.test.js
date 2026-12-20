import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { processJob } from '../src/worker.js';

test('worker claims once, retries and dead-letters jobs', async () => {
  if (!process.env.DATABASE_URL) throw new Error('Use a disposable DATABASE_URL');
  const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  const schema = 'test_' + randomUUID().replaceAll('-', '');
  await admin.query('CREATE SCHEMA ' + schema);
  const db = new pg.Pool({ connectionString: process.env.DATABASE_URL,
    options: '-c search_path=' + schema });
  try {
    await db.query(`CREATE TABLE jobs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), attempts int DEFAULT 0,
      available_at timestamptz DEFAULT now(), sent_at timestamptz, failed_at timestamptz,
      lease_token uuid, leased_until timestamptz, last_error text)`);
    const first = (await db.query('INSERT INTO jobs DEFAULT VALUES RETURNING id')).rows[0].id;
    let sends = 0;
    const send = async () => { sends++; await new Promise(r => setTimeout(r, 30)); };
    await Promise.all(Array.from({ length: 8 }, () => processJob({ db, send })));
    assert.equal(sends, 1);
    assert.ok((await db.query('SELECT sent_at FROM jobs WHERE id=$1', [first])).rows[0].sent_at);
    const second = (await db.query('INSERT INTO jobs(attempts) VALUES(7) RETURNING id')).rows[0].id;
    await processJob({ db, send: async () => { throw new Error('provider unavailable'); } });
    const failed = (await db.query('SELECT * FROM jobs WHERE id=$1', [second])).rows[0];
    assert.equal(failed.attempts, 8);
    assert.ok(failed.failed_at);
    assert.equal(failed.last_error, 'provider unavailable');
    assert.equal(await processJob({ db, send }), false);
    const retry = (await db.query("INSERT INTO jobs(leased_until) VALUES(now()-interval '1 minute') RETURNING id")).rows[0].id;
    await processJob({db, send: async () => { throw Object.assign(new Error('temporary'),{retrySeconds:120}); }});
    assert.equal(await processJob({db, send}), false);
    assert.ok((await db.query("SELECT available_at > now()+interval '110 seconds' AS delayed FROM jobs WHERE id=$1",[retry])).rows[0].delayed);
    await db.query('UPDATE jobs SET available_at=now() WHERE id=$1',[retry]);
    await processJob({db, send});
    const recovered = (await db.query('SELECT * FROM jobs WHERE id=$1',[retry])).rows[0];
    assert.ok(recovered.sent_at);
    assert.equal(recovered.attempts,1);
    assert.equal(recovered.last_error,null);
    assert.equal(sends,2);
  } finally {
    await db.end();
    await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
    await admin.end();
  }
});
