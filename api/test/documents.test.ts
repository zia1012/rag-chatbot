import { readFileSync } from 'node:fs';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app.js';
import { pool, runSchema } from '../src/db.js';
import { embed } from '../src/lib/gemini.js';

// The Gemini embedding call is replaced with a fake that returns one 768-dimension vector per text.
vi.mock('../src/lib/gemini.js', () => ({
  embed: vi.fn(async (texts: string[]) => texts.map(() => new Array(768).fill(0.5))),
}));

const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const TEN_MB = 10 * 1024 * 1024;
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));

beforeAll(async () => {
  await runSchema();
});

beforeEach(async () => {
  // Cascades to documents and chunks. Safe because tests only run against chatbot_test.
  await pool.query('TRUNCATE users CASCADE');
  vi.mocked(embed).mockClear();
});

afterAll(async () => {
  await pool.end();
});

async function signup(email: string): Promise<{ token: string; userId: string }> {
  const res = await request(app).post('/auth/signup').send({ email, password: 'correct horse battery' });
  const me = await request(app).get('/auth/me').set('Authorization', `Bearer ${res.body.token}`);
  return { token: res.body.token, userId: me.body.id };
}

function upload(token: string, filename: string, contentType: string, content: Buffer) {
  return request(app)
    .post('/documents')
    .set('Authorization', `Bearer ${token}`)
    .attach('file', content, { filename, contentType });
}

describe('POST /documents', () => {
  it('stores a PDF as one chunk per page, owned by the uploader', async () => {
    const { token, userId } = await signup('ada@example.com');

    const res = await upload(token, 'two-pages.pdf', 'application/pdf', fixture('two-pages.pdf'));

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: 'two-pages.pdf', fileType: 'pdf', version: 1 });
    const { rows } = await pool.query('SELECT page, user_id FROM chunks ORDER BY chunk_index');
    expect(rows).toEqual([
      { page: 1, user_id: userId },
      { page: 2, user_id: userId },
    ]);
    expect(embed).toHaveBeenCalledWith(expect.any(Array), 'RETRIEVAL_DOCUMENT');
  });

  it('stores a DOCX without page numbers', async () => {
    const { token } = await signup('ada@example.com');

    const res = await upload(token, 'lease.docx', DOCX_TYPE, fixture('sample.docx'));

    expect(res.status).toBe(201);
    expect(res.body.fileType).toBe('docx');
    const { rows } = await pool.query('SELECT page FROM chunks');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.page === null)).toBe(true);
  });

  it('keeps accented letters in the file name', async () => {
    const { token } = await signup('ada@example.com');

    const res = await upload(token, 'café notes.txt', 'text/plain', Buffer.from('Budget approved.'));

    expect(res.status).toBe(201);
    expect(res.body.name).toBe('café notes.txt');
  });

  it('rejects an unsupported file type before reading it', async () => {
    const { token } = await signup('ada@example.com');

    const res = await upload(token, 'setup.exe', 'application/octet-stream', Buffer.from('MZ'));

    expect(res.status).toBe(415);
    expect(res.body.error).toMatch(/Unsupported file type/);
  });

  it('rejects a file whose content does not match its type', async () => {
    const { token } = await signup('ada@example.com');

    const res = await upload(token, 'two-pages.pdf', 'application/pdf', Buffer.from('just some text'));

    expect(res.status).toBe(415);
    expect(res.body.error).toMatch(/not a valid PDF/);
  });

  it('rejects a file over 10 MB', async () => {
    const { token } = await signup('ada@example.com');

    const res = await upload(token, 'big.txt', 'text/plain', Buffer.alloc(TEN_MB + 1, 'a'));

    expect(res.status).toBe(413);
    expect(res.body.error).toBe('This file is larger than 10 MB.');
  });

  it('rejects a file with no extractable text', async () => {
    const { token } = await signup('ada@example.com');

    const res = await upload(token, 'blank.txt', 'text/plain', Buffer.from('   \n\n   '));

    expect(res.status).toBe(422);
    expect(res.body.error).toMatch(/no extractable text/);
  });

  it('rejects a document that needs more than 1000 chunks, before any embedding call', async () => {
    const { token } = await signup('ada@example.com');
    const text = Array.from({ length: 1100 }, (_, i) => `Section ${i}. ${'lorem ipsum dolor sit amet '.repeat(35)}`).join(
      '\n\n',
    );

    const res = await upload(token, 'long.txt', 'text/plain', Buffer.from(text));

    expect(res.status).toBe(413);
    expect(res.body.error).toMatch(/The limit is 1000/);
    expect(embed).not.toHaveBeenCalled();
  });

  it('requires a login', async () => {
    const res = await request(app)
      .post('/documents')
      .attach('file', fixture('notes.txt'), { filename: 'notes.txt', contentType: 'text/plain' });

    expect(res.status).toBe(401);
  });
});

describe('GET /documents', () => {
  it('lists each user only their own documents', async () => {
    const ada = await signup('ada@example.com');
    const grace = await signup('grace@example.com');
    await upload(ada.token, 'two-pages.pdf', 'application/pdf', fixture('two-pages.pdf'));

    const adaList = await request(app).get('/documents').set('Authorization', `Bearer ${ada.token}`);
    const graceList = await request(app).get('/documents').set('Authorization', `Bearer ${grace.token}`);

    expect(adaList.body.map((doc: { name: string }) => doc.name)).toEqual(['two-pages.pdf']);
    expect(graceList.body).toEqual([]);
  });
});
