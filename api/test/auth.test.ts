import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app.js';
import { pool, runSchema } from '../src/db.js';

const PASSWORD = 'correct horse battery';

beforeAll(async () => {
  await runSchema();
});

beforeEach(async () => {
  // Cascades to documents and chunks. Safe because tests only ever run against chatbot_test.
  await pool.query('TRUNCATE users CASCADE');
});

afterAll(async () => {
  await pool.end();
});

describe('auth', () => {
  it('signs up, logs in with different letter case, and returns the user', async () => {
    const signup = await request(app)
      .post('/auth/signup')
      .send({ email: '  Ada@Example.com ', password: PASSWORD });
    expect(signup.status).toBe(201);
    expect(signup.body.token).toEqual(expect.any(String));

    const login = await request(app)
      .post('/auth/login')
      .send({ email: 'ada@example.com', password: PASSWORD });
    expect(login.status).toBe(200);

    const me = await request(app).get('/auth/me').set('Authorization', `Bearer ${login.body.token}`);
    expect(me.status).toBe(200);
    expect(me.body.email).toBe('ada@example.com');
  });

  it('rejects a second account with the same email', async () => {
    await request(app).post('/auth/signup').send({ email: 'ada@example.com', password: PASSWORD });

    const res = await request(app).post('/auth/signup').send({ email: 'ADA@example.com', password: PASSWORD });
    expect(res.status).toBe(409);
  });

  it('returns the same 401 for a wrong password and for an unknown email', async () => {
    await request(app).post('/auth/signup').send({ email: 'ada@example.com', password: PASSWORD });

    const wrongPassword = await request(app)
      .post('/auth/login')
      .send({ email: 'ada@example.com', password: 'wrong password' });
    const unknownEmail = await request(app)
      .post('/auth/login')
      .send({ email: 'nobody@example.com', password: PASSWORD });

    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPassword.body).toEqual(unknownEmail.body);
  });

  it('rejects /auth/me without a valid token', async () => {
    const noToken = await request(app).get('/auth/me');
    const forged = await request(app).get('/auth/me').set('Authorization', 'Bearer not-a-real-token');

    expect(noToken.status).toBe(401);
    expect(forged.status).toBe(401);
  });

  it('stores only a bcrypt hash of the password', async () => {
    await request(app).post('/auth/signup').send({ email: 'ada@example.com', password: PASSWORD });

    const { rows } = await pool.query<{ password_hash: string }>('SELECT password_hash FROM users');
    expect(rows[0].password_hash).not.toContain(PASSWORD);
    expect(await bcrypt.compare(PASSWORD, rows[0].password_hash)).toBe(true);
  });

  it('rejects a password shorter than 8 characters', async () => {
    const res = await request(app).post('/auth/signup').send({ email: 'ada@example.com', password: 'short' });
    expect(res.status).toBe(400);
  });
});
