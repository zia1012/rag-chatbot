import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app.js';
import { pool, runSchema } from '../src/db.js';

// Gemini is replaced, so this test sends nothing to Google.
vi.mock('../src/lib/gemini.js', () => ({
  embed: vi.fn(async (texts: string[]) => texts.map(() => new Array(768).fill(0.5))),
  generateAnswer: vi.fn(async () => 'The quartz ledger is kept in the safe [1].'),
  summarize: vi.fn(async () => ({ summary: 'A short note.', questions: ['One?', 'Two?', 'Three?'] })),
}));

// Distinctive values, so a match in the logs cannot be a coincidence.
const EMAIL = 'secret-person@example.com';
const PASSWORD = 'hunter2-password-long';
const FILE_NAME = 'quartz-plan.txt';
const DOCUMENT_TEXT = 'Confidential ledger: the quartz ledger lives in the blue safe, code 4200.';
const QUESTION = 'Where is the quartz ledger kept?';

beforeAll(async () => {
  await runSchema();
});

beforeEach(async () => {
  // Cascades to documents and chunks. Safe because tests only run against chatbot_test.
  await pool.query('TRUNCATE users CASCADE');
});

afterAll(async () => {
  await pool.end();
});

describe('logs', () => {
  it('never record an email, a password, a token, a file name, document text or a question', async () => {
    const lines: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((line: string) => {
      lines.push(line);
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    });

    let token = '';
    try {
      const signup = await request(app).post('/auth/signup').send({ email: EMAIL, password: PASSWORD });
      expect(signup.status).toBe(201);
      token = signup.body.token;

      expect((await request(app).post('/auth/login').send({ email: EMAIL, password: PASSWORD })).status).toBe(200);

      const upload = await request(app)
        .post('/documents')
        .set('Authorization', `Bearer ${token}`)
        .attach('file', Buffer.from(DOCUMENT_TEXT), { filename: FILE_NAME, contentType: 'text/plain' });
      expect(upload.status).toBe(201);

      const chat = await request(app)
        .post('/chat')
        .set('Authorization', `Bearer ${token}`)
        .send({ message: QUESTION, history: [] });
      expect(chat.status).toBe(200);

      expect((await request(app).delete(`/documents/${upload.body.id}`).set('Authorization', `Bearer ${token}`)).status).toBe(204);
    } finally {
      logSpy.mockRestore();
      errorSpy.mockRestore();
    }

    const output = lines.join('\n');
    // The log has the steps, so the absence checks below cannot pass on an empty log.
    expect(output).toMatch(/upload\.saved /);
    expect(output).toMatch(/chat\.search /);
    expect(output).toMatch(/http method="DELETE" path="\/documents\/[0-9a-f-]+" status=204/);

    for (const secret of [EMAIL, PASSWORD, token, FILE_NAME, 'quartz', 'Confidential', '4200', 'blue safe']) {
      expect(output).not.toContain(secret);
    }
  });
});
