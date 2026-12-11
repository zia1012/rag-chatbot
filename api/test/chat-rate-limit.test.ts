import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app.js';
import { pool, runSchema } from '../src/db.js';
import { signToken } from '../src/lib/auth.js';
import { CHAT_RATE_LIMIT } from '../src/routes/chat.js';

vi.mock('../src/lib/gemini.js', () => ({
  embed: vi.fn(async (texts: string[]) => texts.map(() => new Array<number>(768).fill(0))),
  generateAnswer: vi.fn(async () => ''),
}));

beforeAll(async () => {
  await runSchema();
  await pool.query('TRUNCATE users CASCADE');
});

afterAll(async () => {
  await pool.end();
});

describe('chat rate limit', () => {
  it('blocks questions once the limit is reached', async () => {
    const { rows } = await pool.query<{ id: string }>(
      "INSERT INTO users (email, password_hash) VALUES ('limits@example.com', 'not-checked') RETURNING id",
    );
    const token = signToken(rows[0].id);
    const ask = () =>
      request(app).post('/chat').set('Authorization', `Bearer ${token}`).send({ message: 'When is rent due?' });

    for (let i = 0; i < CHAT_RATE_LIMIT; i++) {
      expect((await ask()).status).toBe(200);
    }

    const blocked = await ask();
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toMatch(/Too many questions/);
  });
});
