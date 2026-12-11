import pg from 'pg';
import { schemaSql } from './schema.js';

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

// Neon closes idle connections. Without a listener, that error would crash the process.
pool.on('error', (err) => {
  console.error('Idle database connection error:', err.message);
});

export async function runSchema(): Promise<void> {
  await pool.query(schemaSql);
}
