import { randomUUID } from 'node:crypto';
import { pool } from './db.js';

const MAX_ATTEMPTS = 8;

// Claim in one short statement. Network I/O happens after the row lock is released.
export async function processJob({ db = pool, send = sendEmail } = {}) {
  const lease = randomUUID();
  const claimed = await db.query(`
    UPDATE jobs SET lease_token=$1, leased_until=now()+interval '60 seconds'
    WHERE id = (
      SELECT id FROM jobs
      WHERE sent_at IS NULL AND failed_at IS NULL AND available_at<=now()
        AND (leased_until IS NULL OR leased_until<=now())
      ORDER BY available_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
    ) RETURNING *`, [lease]);
  if (!claimed.rowCount) return false;
  const job = claimed.rows[0];
  try {
    await send(job);
    await db.query(`UPDATE jobs SET sent_at=now(), lease_token=NULL, leased_until=NULL,
      last_error=NULL WHERE id=$1 AND lease_token=$2`, [job.id, lease]);
  } catch (error) {
    const attempts = job.attempts + 1;
    const delay = Math.max(error.retrySeconds || 0, Math.min(3600, 15 * 2 ** (attempts - 1)));
    await db.query(`UPDATE jobs SET attempts=$3::int, available_at=now()+($4 * interval '1 second'),
      failed_at=CASE WHEN $3::int >= $5::int THEN now() ELSE NULL END,
      last_error=$6, lease_token=NULL, leased_until=NULL WHERE id=$1 AND lease_token=$2`,
      [job.id, lease, attempts, delay, MAX_ATTEMPTS, String(error.message).slice(0, 300)]);
    console.error('Email job failed', job.id, String(error.message).slice(0, 300));
  }
  return true;
}

async function sendEmail(job) {
  if (!process.env.RESEND_API_KEY || !process.env.EMAIL_FROM)
    throw new Error('Email configuration missing');
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + process.env.RESEND_API_KEY,
      'Content-Type': 'application/json', 'Idempotency-Key': job.id },
    body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [job.recipient],
      subject: job.subject, text: job.body }),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    const error = new Error('Email provider HTTP ' + response.status);
    const retry = response.headers.get('retry-after');
    if (response.status === 429 && retry) {
      const seconds = /^\d+$/.test(retry) ? Number(retry) : (Date.parse(retry)-Date.now())/1000;
      if (Number.isFinite(seconds)) error.retrySeconds = Math.min(86400,Math.ceil(seconds));
    }
    throw error;
  }
}

export async function drainJobs() {
  const results = await Promise.allSettled(Array.from({ length: 4 }, async () => {
    for (let i = 0; i < 10; i++) if (!await processJob()) break;
  }));
  const failure = results.find(r => r.status === 'rejected');
  if (failure) throw failure.reason;
}
