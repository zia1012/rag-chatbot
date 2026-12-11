import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../src/app.js';
import { pool, runSchema } from '../src/db.js';
import { AUTH_RATE_LIMIT } from '../src/routes/auth.js';

beforeAll(async () => {
  await runSchema();
});

afterAll(async () => {
  await pool.end();
});

describe('auth rate limit', () => {
  it('blocks login attempts once the limit is reached', async () => {
    const attempt = () =>
      request(app).post('/auth/login').send({ email: 'nobody@example.com', password: 'wrong-password' });

    for (let i = 0; i < AUTH_RATE_LIMIT; i++) {
      expect((await attempt()).status).toBe(401);
    }

    const blocked = await attempt();
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toMatch(/Too many attempts/);
  });
});
