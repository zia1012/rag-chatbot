import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app.js';
import { pool, runSchema } from '../src/db.js';
import { signToken } from '../src/lib/auth.js';
import { embed, generateAnswer } from '../src/lib/gemini.js';
import { AppError } from '../src/lib/errors.js';
import { NOT_FOUND } from '../src/lib/prompt.js';

// Fake embeddings. Text about rent points one way and everything else points the other way, so the similarity
// between a question and a chunk is predictable. Gemini is never called.
const { vectorFor } = vi.hoisted(() => ({
  vectorFor: (text: string): number[] => {
    const vector = new Array<number>(768).fill(0);
    vector[/rent|budget/i.test(text) ? 0 : 1] = 1;
    return vector;
  },
}));

vi.mock('../src/lib/gemini.js', () => ({
  embed: vi.fn(async (texts: string[]) => texts.map((text) => vectorFor(text))),
  generateAnswer: vi.fn(async () => 'Rent is due on the first day of each month [1].'),
  summarize: vi.fn(async () => ({ summary: 'A lease for one flat.', questions: ['One?', 'Two?', 'Three?'] })),
}));

beforeAll(async () => {
  await runSchema();
});

beforeEach(async () => {
  // Cascades to documents and chunks. Safe because tests only run against chatbot_test.
  await pool.query('TRUNCATE users CASCADE');
  vi.mocked(embed).mockClear();
  vi.mocked(generateAnswer).mockClear();
});

afterAll(async () => {
  await pool.end();
});

// Creates a user and returns a login token. The signup route has its own tests.
async function createUser(email: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    "INSERT INTO users (email, password_hash) VALUES ($1, 'not-checked-in-these-tests') RETURNING id",
    [email],
  );
  return signToken(rows[0].id);
}

function upload(token: string, name: string, text: string) {
  return request(app)
    .post('/documents')
    .set('Authorization', `Bearer ${token}`)
    .attach('file', Buffer.from(text), { filename: name, contentType: 'text/plain' });
}

function ask(token: string, message: string, history: { role: 'user' | 'assistant'; content: string }[] = []) {
  return request(app).post('/chat').set('Authorization', `Bearer ${token}`).send({ message, history });
}

// The prompt the model received on its most recent call.
const lastPrompt = (): string => String(vi.mocked(generateAnswer).mock.calls.at(-1)?.[1]);

describe('POST /chat', () => {
  it("answers from the user's document and returns the source it cites", async () => {
    const token = await createUser('ada@example.com');
    await upload(token, 'lease.txt', 'Rent is due on the first day of each month.');

    const res = await ask(token, 'When is rent due?');

    expect(res.status).toBe(200);
    expect(res.body.answer).toBe('Rent is due on the first day of each month [1].');
    expect(res.body.sources).toEqual([
      {
        n: 1,
        docName: 'lease.txt',
        version: 1,
        page: null,
        snippet: 'Rent is due on the first day of each month.',
      },
    ]);
  });

  it('refuses without calling the model when no chunk matches the words or the meaning', async () => {
    const token = await createUser('ada@example.com');
    await upload(token, 'lease.txt', 'Rent is due on the first day of each month.');

    const res = await ask(token, 'What is the weather on Mars?');

    expect(res.body).toEqual({ answer: NOT_FOUND, sources: [] });
    expect(generateAnswer).not.toHaveBeenCalled();
  });

  it('answers from meaning alone when no word in the question appears in the documents', async () => {
    const token = await createUser('ada@example.com');
    await upload(token, 'lease.txt', 'Rent is due on the first day of each month.');

    // "budget" shares no word with the document, but its embedding is close to the rent chunk.
    const res = await ask(token, 'Budget deadline?');

    expect(res.body.sources).toHaveLength(1);
    expect(generateAnswer).toHaveBeenCalledTimes(1);
  });

  it('refuses when the user has no documents', async () => {
    const token = await createUser('ada@example.com');

    const res = await ask(token, 'When is rent due?');

    expect(res.body).toEqual({ answer: NOT_FOUND, sources: [] });
    expect(generateAnswer).not.toHaveBeenCalled();
  });

  it("never uses another user's documents", async () => {
    const ada = await createUser('ada@example.com');
    const grace = await createUser('grace@example.com');
    await upload(ada, 'lease.txt', 'Rent is due on the first day of each month.');
    await upload(grace, 'garage.txt', 'Rent for the garage is paid quarterly.');

    const res = await ask(grace, 'When is rent due?');

    expect(res.body.sources.map((source: { docName: string }) => source.docName)).toEqual(['garage.txt']);
    expect(lastPrompt()).toContain('garage');
    expect(lastPrompt()).not.toContain('first day of each month');
  });

  it('does not use a deleted document', async () => {
    const token = await createUser('ada@example.com');
    const created = await upload(token, 'lease.txt', 'Rent is due on the first day of each month.');
    await request(app).delete(`/documents/${created.body.id}`).set('Authorization', `Bearer ${token}`);

    const res = await ask(token, 'When is rent due?');

    expect(res.body).toEqual({ answer: NOT_FOUND, sources: [] });
    expect(generateAnswer).not.toHaveBeenCalled();
  });

  it('sends earlier messages to the model as context', async () => {
    const token = await createUser('ada@example.com');
    await upload(token, 'lease.txt', 'Rent is due on the first day of each month.');

    await ask(token, 'When is rent due?', [
      { role: 'user', content: 'Tell me about the rent' },
      { role: 'assistant', content: 'It is a monthly payment.' },
    ]);

    expect(lastPrompt()).toContain('Assistant: It is a monthly payment.');
  });

  it('searches a follow-up together with the question before it', async () => {
    const token = await createUser('ada@example.com');
    await upload(token, 'lease.txt', 'Rent is due on the first day of each month.');

    await ask(token, 'And the deposit?', [{ role: 'user', content: 'Tell me about the rent' }]);

    const query = String(vi.mocked(embed).mock.calls.at(-1)?.[0][0]);
    expect(query).toContain('Tell me about the rent');
    expect(query).toContain('And the deposit?');
  });

  it('refuses an answer that cites no source', async () => {
    vi.mocked(generateAnswer).mockResolvedValueOnce('Rent is due on the first day of each month.');
    const token = await createUser('ada@example.com');
    await upload(token, 'lease.txt', 'Rent is due on the first day of each month.');

    const res = await ask(token, 'When is rent due?');

    expect(res.body).toEqual({ answer: NOT_FOUND, sources: [] });
  });

  it('drops citation numbers that point to no source', async () => {
    vi.mocked(generateAnswer).mockResolvedValueOnce('Rent is due on the first day of each month [1][4].');
    const token = await createUser('ada@example.com');
    await upload(token, 'lease.txt', 'Rent is due on the first day of each month.');

    const res = await ask(token, 'When is rent due?');

    expect(res.body.answer).toBe('Rent is due on the first day of each month [1].');
    expect(res.body.sources).toHaveLength(1);
  });

  it('rejects an empty question', async () => {
    const token = await createUser('ada@example.com');

    const res = await ask(token, '   ');

    expect(res.status).toBe(400);
  });

  it('tells the user when the model is busy', async () => {
    vi.mocked(generateAnswer).mockRejectedValueOnce(new AppError(503, 'The AI service is busy. Try again shortly.'));
    const token = await createUser('ada@example.com');
    await upload(token, 'lease.txt', 'Rent is due on the first day of each month.');

    const res = await ask(token, 'When is rent due?');

    expect(res.status).toBe(503);
    expect(res.body.error).toBe('The AI service is busy. Try again shortly.');
  });

  it('logs the steps of an answer, but not the question or the document text', async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((line: string) => {
      lines.push(line);
    });
    try {
      const token = await createUser('ada@example.com');
      await upload(token, 'lease.txt', 'Rent is due on the first day of each month.');
      const res = await ask(token, 'When is the rent due, in plain words?');
      expect(res.status).toBe(200);
    } finally {
      spy.mockRestore();
    }

    const output = lines.join('\n');
    expect(output).toMatch(/upload\.saved .*version=1 replaced=false/);
    expect(output).toMatch(/chat\.search .*refused=false/);
    expect(output).toMatch(/chat\.answer .*cited=1 not_found=false/);
    expect(output).toMatch(/http method="POST" path="\/chat" status=200/);
    expect(output).not.toContain('When is the rent due');
    expect(output).not.toContain('first day of each month');
  });

  it('answers a question that shares only one word with the documents', async () => {
    const token = await createUser('ada@example.com');
    await upload(token, 'lease.txt', 'Rent is due on the first day of each month.');

    // No word of the question is "rent", so the fake embeddings are far apart. Only "due" matches the text.
    const res = await ask(token, 'Who collects the payment, and when is it due?');

    expect(res.status).toBe(200);
    expect(generateAnswer).toHaveBeenCalledTimes(1);
  });

  it('requires a login', async () => {
    const res = await request(app).post('/chat').send({ message: 'When is rent due?' });

    expect(res.status).toBe(401);
  });
});
