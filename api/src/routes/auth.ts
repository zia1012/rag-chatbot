import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { pool } from '../db.js';
import { signToken } from '../lib/auth.js';
import { requireAuth } from '../middleware/requireAuth.js';

// Signup and login attempts allowed per client IP in each 15-minute window.
export const AUTH_RATE_LIMIT = 20;

// bcrypt reads only the first 72 bytes of a password. Longer passwords are refused, not silently cut.
const MAX_PASSWORD_BYTES = 72;

const email = z.string().trim().toLowerCase().pipe(z.email());

const signupBody = z.object({
  email,
  password: z
    .string()
    .min(8)
    .refine((value) => Buffer.byteLength(value) <= MAX_PASSWORD_BYTES),
});

const loginBody = z.object({
  email,
  password: z.string().min(1),
});

// Compared against when the email is unknown, so a missing account and a wrong password take the same time.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: AUTH_RATE_LIMIT,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many attempts. Try again in 15 minutes.' },
});

export const authRouter = Router();

authRouter.post('/signup', limiter, async (req, res) => {
  const parsed = signupBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Use a valid email and a password of 8 to 72 bytes' });
    return;
  }
  const passwordHash = await bcrypt.hash(parsed.data.password, 10);
  try {
    const { rows } = await pool.query<{ id: string }>(
      'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id',
      [parsed.data.email, passwordHash],
    );
    res.status(201).json({ token: signToken(rows[0].id) });
  } catch (err) {
    // 23505 is Postgres' unique_violation. Signup says the email is taken, as requirement 1.2 asks.
    if ((err as { code?: string }).code === '23505') {
      res.status(409).json({ error: 'An account with this email already exists' });
      return;
    }
    throw err;
  }
});

authRouter.post('/login', limiter, async (req, res) => {
  const parsed = loginBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter your email and password' });
    return;
  }
  const { rows } = await pool.query<{ id: string; password_hash: string }>(
    'SELECT id, password_hash FROM users WHERE email = $1',
    [parsed.data.email],
  );
  const user = rows[0];
  const passwordMatches = await bcrypt.compare(parsed.data.password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !passwordMatches) {
    res.status(401).json({ error: 'Invalid email or password' });
    return;
  }
  res.json({ token: signToken(user.id) });
});

authRouter.get('/me', requireAuth, async (req, res) => {
  const { rows } = await pool.query<{ id: string; email: string }>(
    'SELECT id, email FROM users WHERE id = $1',
    [req.userId],
  );
  if (!rows[0]) {
    res.status(401).json({ error: 'Log in to continue' });
    return;
  }
  res.json(rows[0]);
});
