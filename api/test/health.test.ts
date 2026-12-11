import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { app } from '../src/app.js';
import { pool } from '../src/db.js';

afterAll(async () => {
  await pool.end();
});

describe('GET /health', () => {
  it('returns 200 when the API and database are up', async () => {
    const res = await request(app).get('/health');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ api: 'ok', db: 'ok' });
  });

  it('allows only the configured web origin', async () => {
    const res = await request(app).get('/health').set('Origin', 'https://evil.example');

    // The header is always the configured origin, never the caller's. Browsers reject the response for any other origin.
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:3000');
  });
});
