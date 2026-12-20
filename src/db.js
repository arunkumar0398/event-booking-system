import pg from 'pg';
export const pool = new pg.Pool({connectionString:process.env.DATABASE_URL,max:10, connectionTimeoutMillis:5000, statement_timeout:12000, idle_in_transaction_session_timeout:15000});

pool.on('error', e => console.error('Idle connection error', e.code));
