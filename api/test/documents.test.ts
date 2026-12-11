import { readFileSync } from 'node:fs';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app.js';
import { pool, runSchema } from '../src/db.js';
import { signToken } from '../src/lib/auth.js';
import { embed, summarize } from '../src/lib/gemini.js';

// The Gemini embedding call is replaced with a fake that returns one 768-dimension vector per text.
vi.mock('../src/lib/gemini.js', () => ({
  embed: vi.fn(async (texts: string[]) => texts.map(() => new Array(768).fill(0.5))),
  summarize: vi.fn(async () => ({
    summary: 'A short summary of the document.',
    questions: ['First question?', 'Second question?', 'Third question?'],
  })),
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

// Creates the user and signs a token directly. The signup route has its own tests, and its rate limit would
// otherwise run out partway through this file.
async function createUser(email: string): Promise<{ token: string; userId: string }> {
  const { rows } = await pool.query<{ id: string }>(
    "INSERT INTO users (email, password_hash) VALUES ($1, 'not-checked-in-these-tests') RETURNING id",
    [email],
  );
  return { token: signToken(rows[0].id), userId: rows[0].id };
}

function upload(token: string, filename: string, contentType: string, content: Buffer) {
  return request(app)
    .post('/documents')
    .set('Authorization', `Bearer ${token}`)
    .attach('file', content, { filename, contentType });
}

describe('POST /documents', () => {
  it('stores a PDF as one chunk per page, owned by the uploader', async () => {
    const { token, userId } = await createUser('ada@example.com');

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
    const { token } = await createUser('ada@example.com');

    const res = await upload(token, 'lease.docx', DOCX_TYPE, fixture('sample.docx'));

    expect(res.status).toBe(201);
    expect(res.body.fileType).toBe('docx');
    const { rows } = await pool.query('SELECT page FROM chunks');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.page === null)).toBe(true);
  });

  it('keeps accented letters in the file name', async () => {
    const { token } = await createUser('ada@example.com');

    const res = await upload(token, 'café notes.txt', 'text/plain', Buffer.from('Budget approved.'));

    expect(res.status).toBe(201);
    expect(res.body.name).toBe('café notes.txt');
  });

  it('rejects an unsupported file type before reading it', async () => {
    const { token } = await createUser('ada@example.com');

    const res = await upload(token, 'setup.exe', 'application/octet-stream', Buffer.from('MZ'));

    expect(res.status).toBe(415);
    expect(res.body.error).toMatch(/Unsupported file type/);
  });

  it('rejects a file whose content does not match its type', async () => {
    const { token } = await createUser('ada@example.com');

    const res = await upload(token, 'two-pages.pdf', 'application/pdf', Buffer.from('just some text'));

    expect(res.status).toBe(415);
    expect(res.body.error).toMatch(/not a valid PDF/);
  });

  it('rejects a file over 10 MB', async () => {
    const { token } = await createUser('ada@example.com');

    const res = await upload(token, 'big.txt', 'text/plain', Buffer.alloc(TEN_MB + 1, 'a'));

    expect(res.status).toBe(413);
    expect(res.body.error).toBe('This file is larger than 10 MB.');
  });

  it('rejects a file with no extractable text', async () => {
    const { token } = await createUser('ada@example.com');

    const res = await upload(token, 'blank.txt', 'text/plain', Buffer.from('   \n\n   '));

    expect(res.status).toBe(422);
    expect(res.body.error).toMatch(/no extractable text/);
  });

  // Each paragraph is about 560 characters. Two never fit in one 1000-character chunk, so each paragraph
  // makes its own chunk, and the chunk count equals the paragraph count.
  const paragraphs = (count: number) =>
    Array.from({ length: count }, (_, i) => `Paragraph ${i}: ${'word '.repeat(110)}`).join('\n\n');

  it('rejects a document of more than 100 chunks, before any embedding call', async () => {
    const { token } = await createUser('ada@example.com');

    const res = await upload(token, 'long.txt', 'text/plain', Buffer.from(paragraphs(101)));

    expect(res.status).toBe(413);
    expect(res.body.error).toMatch(/splits into 101 chunks\. The limit is 100 per file/);
    expect(embed).not.toHaveBeenCalled();
  });

  it('accepts a document of exactly 100 chunks and embeds them in one request', async () => {
    const { token } = await createUser('ada@example.com');

    const res = await upload(token, 'limit.txt', 'text/plain', Buffer.from(paragraphs(100)));

    expect(res.status).toBe(201);
    expect(embed).toHaveBeenCalledTimes(1);
    expect(vi.mocked(embed).mock.calls[0][0]).toHaveLength(100);
    const { rows } = await pool.query<{ count: number }>('SELECT count(*)::int AS count FROM chunks');
    expect(rows[0].count).toBe(100);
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
    const ada = await createUser('ada@example.com');
    const grace = await createUser('grace@example.com');
    await upload(ada.token, 'two-pages.pdf', 'application/pdf', fixture('two-pages.pdf'));

    const adaList = await request(app).get('/documents').set('Authorization', `Bearer ${ada.token}`);
    const graceList = await request(app).get('/documents').set('Authorization', `Bearer ${grace.token}`);

    expect(adaList.body.map((doc: { name: string }) => doc.name)).toEqual(['two-pages.pdf']);
    expect(graceList.body).toEqual([]);
  });
});

describe('replacing a document by uploading the same name', () => {
  it("bumps the version and keeps only the new version's chunks", async () => {
    const { token } = await createUser('ada@example.com');
    await upload(token, 'notes.txt', 'text/plain', Buffer.from('Old budget text for the first quarter.'));

    const res = await upload(token, 'notes.txt', 'text/plain', Buffer.from('New budget text for the second quarter.'));

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ version: 2, replaced: true, previousVersion: 1 });
    const list = await request(app).get('/documents').set('Authorization', `Bearer ${token}`);
    expect(list.body).toHaveLength(1);
    const { rows } = await pool.query<{ content: string }>('SELECT content FROM chunks');
    expect(rows.map((row) => row.content)).toEqual(['New budget text for the second quarter.']);
  });

  it('leaves the old version untouched when embedding fails', async () => {
    const { token } = await createUser('ada@example.com');
    await upload(token, 'notes.txt', 'text/plain', Buffer.from('Original text.'));
    vi.mocked(embed).mockRejectedValueOnce(new Error('embedding service is down'));

    const res = await upload(token, 'notes.txt', 'text/plain', Buffer.from('Changed text.'));

    expect(res.status).toBe(500);
    const list = await request(app).get('/documents').set('Authorization', `Bearer ${token}`);
    expect(list.body).toEqual([expect.objectContaining({ name: 'notes.txt', version: 1 })]);
    const { rows } = await pool.query<{ content: string }>('SELECT content FROM chunks');
    expect(rows.map((row) => row.content)).toEqual(['Original text.']);
  });

  it('leaves the old version untouched when the new file has no text', async () => {
    const { token } = await createUser('ada@example.com');
    await upload(token, 'notes.txt', 'text/plain', Buffer.from('Original text.'));

    const res = await upload(token, 'notes.txt', 'text/plain', Buffer.from('   \n  '));

    expect(res.status).toBe(422);
    const { rows } = await pool.query<{ content: string }>('SELECT content FROM chunks');
    expect(rows.map((row) => row.content)).toEqual(['Original text.']);
  });

  it("does not touch another user's document with the same name", async () => {
    const ada = await createUser('ada@example.com');
    const grace = await createUser('grace@example.com');
    await upload(ada.token, 'notes.txt', 'text/plain', Buffer.from('Ada text.'));

    const res = await upload(grace.token, 'notes.txt', 'text/plain', Buffer.from('Grace text.'));

    expect(res.body).toMatchObject({ version: 1, replaced: false, previousVersion: null });
    const adaList = await request(app).get('/documents').set('Authorization', `Bearer ${ada.token}`);
    expect(adaList.body).toEqual([expect.objectContaining({ version: 1 })]);
  });

  it('queues two uploads of the same name instead of failing one of them', async () => {
    const { token } = await createUser('ada@example.com');

    const [first, second] = await Promise.all([
      upload(token, 'notes.txt', 'text/plain', Buffer.from('First copy of the notes.')),
      upload(token, 'notes.txt', 'text/plain', Buffer.from('Second copy of the notes.')),
    ]);

    expect([first.status, second.status]).toEqual([201, 201]);
    expect([first.body.version, second.body.version].sort()).toEqual([1, 2]);
    const list = await request(app).get('/documents').set('Authorization', `Bearer ${token}`);
    expect(list.body).toEqual([expect.objectContaining({ version: 2 })]);
  });

  it('makes an upload wait while another transaction holds its name', async () => {
    const { token, userId } = await createUser('ada@example.com');
    // Another transaction takes the same lock that an upload of this name takes.
    const holder = await pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`${userId}:notes.txt`]);

      const pending = upload(token, 'notes.txt', 'text/plain', Buffer.from('Waiting upload.')).then((res) => res);
      const outcome = await Promise.race([
        pending.then(() => 'finished'),
        new Promise((resolve) => setTimeout(() => resolve('still waiting'), 1000)),
      ]);
      expect(outcome).toBe('still waiting');

      await holder.query('COMMIT');
      expect((await pending).status).toBe(201);
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
  });
});

describe('DELETE /documents/:id', () => {
  it('removes the document and all of its chunks', async () => {
    const { token } = await createUser('ada@example.com');
    const created = await upload(token, 'two-pages.pdf', 'application/pdf', fixture('two-pages.pdf'));

    const res = await request(app).delete(`/documents/${created.body.id}`).set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(204);
    const list = await request(app).get('/documents').set('Authorization', `Bearer ${token}`);
    expect(list.body).toEqual([]);
    const { rows } = await pool.query<{ count: number }>('SELECT count(*)::int AS count FROM chunks');
    expect(rows[0].count).toBe(0);
  });

  it("returns 404 for another user's document and keeps it", async () => {
    const ada = await createUser('ada@example.com');
    const grace = await createUser('grace@example.com');
    const created = await upload(ada.token, 'notes.txt', 'text/plain', Buffer.from('Ada text.'));

    const res = await request(app)
      .delete(`/documents/${created.body.id}`)
      .set('Authorization', `Bearer ${grace.token}`);

    expect(res.status).toBe(404);
    const list = await request(app).get('/documents').set('Authorization', `Bearer ${ada.token}`);
    expect(list.body).toHaveLength(1);
  });

  it('returns 404 for an unknown id or one that is not a UUID', async () => {
    const { token } = await createUser('ada@example.com');

    const malformed = await request(app).delete('/documents/not-a-uuid').set('Authorization', `Bearer ${token}`);
    const unknown = await request(app)
      .delete('/documents/123e4567-e89b-42d3-a456-426614174000')
      .set('Authorization', `Bearer ${token}`);

    expect(malformed.status).toBe(404);
    expect(unknown.status).toBe(404);
  });

  it('requires a login', async () => {
    const res = await request(app).delete('/documents/123e4567-e89b-42d3-a456-426614174000');

    expect(res.status).toBe(401);
  });
});

describe('document summaries', () => {
  it('stores the summary and three suggested questions with the document', async () => {
    const { token } = await createUser('ada@example.com');

    await upload(token, 'notes.txt', 'text/plain', Buffer.from('Budget approved for Q3.'));

    const list = await request(app).get('/documents').set('Authorization', `Bearer ${token}`);
    expect(list.body[0]).toMatchObject({
      summary: 'A short summary of the document.',
      suggestedQuestions: ['First question?', 'Second question?', 'Third question?'],
    });
  });

  it('still saves the document when the summary fails', async () => {
    vi.mocked(summarize).mockRejectedValueOnce(new Error('model is down'));
    const { token } = await createUser('ada@example.com');

    const res = await upload(token, 'notes.txt', 'text/plain', Buffer.from('Budget approved for Q3.'));

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ summary: null, suggestedQuestions: null });
    const { rows } = await pool.query<{ count: number }>('SELECT count(*)::int AS count FROM chunks');
    expect(rows[0].count).toBe(1);
  });

  it('replaces the summary along with the document', async () => {
    const { token } = await createUser('ada@example.com');
    await upload(token, 'notes.txt', 'text/plain', Buffer.from('Budget approved for Q3.'));
    vi.mocked(summarize).mockResolvedValueOnce({
      summary: 'The new version moves the launch.',
      questions: ['When is the launch?', 'What changed?', 'Who approved it?'],
    });

    await upload(token, 'notes.txt', 'text/plain', Buffer.from('The launch moved to October.'));

    const list = await request(app).get('/documents').set('Authorization', `Bearer ${token}`);
    expect(list.body).toEqual([
      expect.objectContaining({ version: 2, summary: 'The new version moves the launch.' }),
    ]);
  });
});
