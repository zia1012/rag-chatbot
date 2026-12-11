import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { embed, summarize, withRetry } from '../src/lib/gemini.js';

// The Gemini SDK is replaced, so no test sends a request to Google.
const { embedContent, generateContent } = vi.hoisted(() => ({
  embedContent: vi.fn(),
  generateContent: vi.fn(),
}));

vi.mock('@google/genai', () => ({
  GoogleGenAI: class {
    models = { embedContent, generateContent };
  },
}));

const withStatus = (message: string, status: number) => Object.assign(new Error(message), { status });
const rateLimited = () => withStatus('Too many requests', 429);
const busy = () => withStatus('This model is currently experiencing high demand', 503);

describe('embed', () => {
  beforeEach(() => {
    embedContent.mockReset();
    embedContent.mockImplementation(async ({ contents }: { contents: string[] }) => ({
      embeddings: contents.map(() => ({ values: new Array(768).fill(2) })),
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends at most 100 texts per request and returns unit-length vectors in order', async () => {
    const texts = Array.from({ length: 250 }, (_, i) => `chunk ${i}`);

    const vectors = await embed(texts, 'RETRIEVAL_DOCUMENT');

    expect(embedContent.mock.calls.map(([params]) => params.contents.length)).toEqual([100, 100, 50]);
    expect(embedContent.mock.calls[0][0].config).toEqual({
      taskType: 'RETRIEVAL_DOCUMENT',
      outputDimensionality: 768,
    });
    expect(vectors).toHaveLength(250);
    for (const vector of vectors) {
      expect(vector).toHaveLength(768);
      expect(Math.hypot(...vector)).toBeCloseTo(1);
    }
  });

  it('gives up after the last attempt and reports the rate limit to the user', async () => {
    vi.useFakeTimers();
    embedContent.mockRejectedValue(rateLimited());

    const pending = embed(['hello'], 'RETRIEVAL_QUERY');
    const assertion = expect(pending).rejects.toMatchObject({
      status: 503,
      message: 'AI is rate limited. Try again shortly.',
    });
    await vi.runAllTimersAsync();

    await assertion;
    expect(embedContent).toHaveBeenCalledTimes(4);
  });

  it('retries a busy model (HTTP 503) and then tells the user to try again', async () => {
    vi.useFakeTimers();
    embedContent.mockRejectedValue(busy());

    const pending = embed(['hello'], 'RETRIEVAL_QUERY');
    const assertion = expect(pending).rejects.toMatchObject({
      status: 503,
      message: 'The AI service is busy. Try again shortly.',
    });
    await vi.runAllTimersAsync();

    await assertion;
    expect(embedContent).toHaveBeenCalledTimes(4);
  });
});

describe('summarize', () => {
  beforeEach(() => {
    generateContent.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('asks for JSON, sends only the first 15,000 characters, and keeps three questions', async () => {
    generateContent.mockResolvedValue({
      text: JSON.stringify({ summary: 'A lease for one flat.', questions: ['Q1?', 'Q2?', 'Q3?', 'Q4?'] }),
    });
    const text = 'a'.repeat(15000) + 'Z'.repeat(5000);

    const result = await summarize(text);

    expect(result).toEqual({ summary: 'A lease for one flat.', questions: ['Q1?', 'Q2?', 'Q3?'] });
    const [params] = generateContent.mock.calls[0];
    expect(params.config.responseMimeType).toBe('application/json');
    expect(params.contents).not.toContain('Z');
  });

  it('retries a busy model once and then gives up, because a summary is optional', async () => {
    vi.useFakeTimers();
    generateContent.mockRejectedValue(busy());

    const pending = summarize('Some text.');
    const assertion = expect(pending).rejects.toMatchObject({ status: 503 });
    await vi.runAllTimersAsync();

    await assertion;
    expect(generateContent).toHaveBeenCalledTimes(2);
  });

  it('rejects a reply with fewer than three questions', async () => {
    generateContent.mockResolvedValue({ text: JSON.stringify({ summary: 'Short.', questions: ['Q1?', 'Q2?'] }) });

    await expect(summarize('Some text.')).rejects.toThrow();
  });

  it('rejects a reply that is not JSON', async () => {
    generateContent.mockResolvedValue({ text: 'Sure, here is a summary.' });

    await expect(summarize('Some text.')).rejects.toThrow();
  });
});

describe('withRetry', () => {
  it('retries rate-limited calls until one succeeds', async () => {
    const call = vi
      .fn()
      .mockRejectedValueOnce(rateLimited())
      .mockRejectedValueOnce(rateLimited())
      .mockResolvedValue('ok');

    await expect(withRetry(call, { attempts: 4, baseDelayMs: 1 })).resolves.toBe('ok');
    expect(call).toHaveBeenCalledTimes(3);
  });

  it('retries busy-model calls (HTTP 503) until one succeeds', async () => {
    const call = vi.fn().mockRejectedValueOnce(busy()).mockResolvedValue('ok');

    await expect(withRetry(call, { attempts: 4, baseDelayMs: 1 })).resolves.toBe('ok');
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('does not retry errors that are not rate limits or busy-model errors', async () => {
    const call = vi.fn().mockRejectedValue(new Error('boom'));

    await expect(withRetry(call, { attempts: 4, baseDelayMs: 1 })).rejects.toThrow('boom');
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('does not retry other HTTP errors such as 400', async () => {
    const call = vi.fn().mockRejectedValue(withStatus('Bad request', 400));

    await expect(withRetry(call, { attempts: 4, baseDelayMs: 1 })).rejects.toThrow('Bad request');
    expect(call).toHaveBeenCalledTimes(1);
  });
});
