import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { pool } from './db.js';

export const app = express();

app.use(helmet());
// With WEB_ORIGIN unset, no allow-origin header is sent, so browsers block cross-origin calls.
app.use(cors({ origin: process.env.WEB_ORIGIN ?? false }));
app.use(express.json({ limit: '100kb' }));

app.get('/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ api: 'ok', db: 'ok' });
  } catch {
    res.status(503).json({ api: 'ok', db: 'error' });
  }
});
