import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { pool } from './db.js';
import { log } from './lib/log.js';
import { errorHandler } from './middleware/errorHandler.js';
import { authRouter } from './routes/auth.js';
import { chatRouter } from './routes/chat.js';
import { documentsRouter } from './routes/documents.js';

export const app = express();

// Render's proxy sits in front of the API. Trust one hop so rate limits see the real client IP.
app.set('trust proxy', 1);

app.use(helmet());
// With WEB_ORIGIN unset, no allow-origin header is sent, so browsers block cross-origin calls.
app.use(cors({ origin: process.env.WEB_ORIGIN ?? false }));
app.use(express.json({ limit: '100kb' }));

// One line per request, written when the response ends: method, path, status, time, and the error if there was one.
// Health checks are skipped because the host calls them often.
app.use((req, res, next) => {
  if (req.path === '/health') return next();
  const started = Date.now();
  // Read the path now. Routers rewrite req.path while they match, so it would show "/" for /documents.
  const path = req.path;
  res.on('finish', () => {
    log('http', {
      method: req.method,
      path,
      status: res.statusCode,
      ms: Date.now() - started,
      error: res.locals.error as string | undefined,
    });
  });
  next();
});

app.get('/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ api: 'ok', db: 'ok' });
  } catch {
    res.status(503).json({ api: 'ok', db: 'error' });
  }
});

app.use('/auth', authRouter);
app.use('/documents', documentsRouter);
app.use('/chat', chatRouter);

app.use(errorHandler);
