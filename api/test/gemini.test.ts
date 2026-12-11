import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { answerModels, embed, generateAnswer, summarize, withRetry } from '../src/lib/gemini.js';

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

const PRIMARY = 'gemini-3.5-flash-lite';
const FALLBACK = 'gemini-3.1-flash-lite';

// Errors shaped like the SDK's: an HTTP status, and Google's JSON reply as the message.
const googleError = (status: number, reason: string, message: string) =>
  Object.assign(new Error(JSON.stringify({ error: { code: status, message, status: reason } })), { status });
const rateLimited = () => googleError(429, 'RESOURCE_EXHAUSTED', 'Generate content requests per minute limit exceeded.');
const dailyQuota = () =>
  googleError(429, 'RESOURCE_EXHAUSTED', 'Generate content requests per day limit exceeded on Free Tier.');
const busy = () => googleError(503, 'UNAVAILABLE', 'This model is currently experiencing high demand.');
const timedOut = () => Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });

// The model each generateContent call asked for, in order.
const modelsCalled = () => generateContent.mock.calls.map(([params]) => params.model);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('embed', () => {
  beforeEach(() => {
    embedContent.mockReset();
    embedContent.mockImplementation(async ({ contents }: { contents: string[] }) => ({
      embeddings: contents.map(() => ({ values: new Array(768).fill(2) })),
    }));
  });

  it('sends at most 100 texts per request and returns unit-length vectors in order', async () => {
    const texts = Array.from({ length: 250 }, (_, i) => `chunk ${i}`);

    const vectors = await embed(texts, 'RETRIEVAL_DOCUMENT');

    expect(embedContent.mock.calls.map(([params]) => params.contents.length)).toEqual([100, 100, 50]);
    expect(embedContent.mock.calls[0][0].model).toBe('gemini-embedding-001');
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

  it('does not retry a daily quota, and says when it resets', async () => {
    embedContent.mockRejectedValue(dailyQuota());

    await expect(embed(['hello'], 'RETRIEVAL_QUERY')).rejects.toMatchObject({
      status: 503,
      message: 'The daily AI limit is used up. It resets at midnight Pacific time.',
    });
    expect(embedContent).toHaveBeenCalledTimes(1);
  });
});

describe('generateAnswer', () => {
  beforeEach(() => {
    generateContent.mockReset();
  });

  it('asks the answer model first, without a temperature', async () => {
    generateContent.mockResolvedValue({ text: 'Rent is due on the first [1].' });

    await expect(generateAnswer('rules', 'prompt')).resolves.toBe('Rent is due on the first [1].');

    expect(modelsCalled()).toEqual([PRIMARY]);
    expect(generateContent.mock.calls[0][0].config).toEqual({ systemInstruction: 'rules' });
  });

  it('moves to the fallback model at once when the first is out of daily quota', async () => {
    generateContent.mockRejectedValueOnce(dailyQuota()).mockResolvedValue({ text: 'From the fallback [1].' });

    await expect(generateAnswer('rules', 'prompt')).resolves.toBe('From the fallback [1].');

    expect(modelsCalled()).toEqual([PRIMARY, FALLBACK]);
  });

  it('retries a busy model once, then moves to the fallback model', async () => {
    vi.useFakeTimers();
    generateContent
      .mockRejectedValueOnce(busy())
      .mockRejectedValueOnce(busy())
      .mockResolvedValue({ text: 'From the fallback [1].' });

    const pending = generateAnswer('rules', 'prompt');
    await vi.runAllTimersAsync();

    await expect(pending).resolves.toBe('From the fallback [1].');
    expect(modelsCalled()).toEqual([PRIMARY, PRIMARY, FALLBACK]);
  });

  it('moves to the fallback model when the first one times out', async () => {
    generateContent.mockRejectedValueOnce(timedOut()).mockResolvedValue({ text: 'From the fallback [1].' });

    await expect(generateAnswer('rules', 'prompt')).resolves.toBe('From the fallback [1].');

    expect(modelsCalled()).toEqual([PRIMARY, FALLBACK]);
  });

  it('tells the user the daily limit is used up when both models are out of quota', async () => {
    generateContent.mockRejectedValue(dailyQuota());

    await expect(generateAnswer('rules', 'prompt')).rejects.toMatchObject({
      status: 503,
      message: 'The daily AI limit is used up. It resets at midnight Pacific time.',
    });
    expect(modelsCalled()).toEqual([PRIMARY, FALLBACK]);
  });

  it('treats a Google deadline (HTTP 504) like a timeout: the fallback is tried, then the user is told it took too long', async () => {
    generateContent.mockRejectedValue(
      googleError(504, 'DEADLINE_EXCEEDED', 'Deadline expired before operation could complete.'),
    );

    await expect(generateAnswer('rules', 'prompt')).rejects.toMatchObject({
      status: 503,
      message: 'The AI service took too long to reply. Try again shortly.',
    });
    expect(modelsCalled()).toEqual([PRIMARY, FALLBACK]);
  });

  it('tells the user the AI took too long when both models time out', async () => {
    generateContent.mockRejectedValue(timedOut());

    await expect(generateAnswer('rules', 'prompt')).rejects.toMatchObject({
      status: 503,
      message: 'The AI service took too long to reply. Try again shortly.',
    });
  });

  it('does not try the fallback model for a bad request, which would fail the same way', async () => {
    generateContent.mockRejectedValue(googleError(400, 'INVALID_ARGUMENT', 'Bad request.'));

    await expect(generateAnswer('rules', 'prompt')).rejects.toMatchObject({ status: 400 });
    expect(modelsCalled()).toEqual([PRIMARY]);
  });
});

describe('answerModels', () => {
  it('uses the models from the environment', () => {
    vi.stubEnv('GEMINI_ANSWER_MODEL', 'model-a');
    vi.stubEnv('GEMINI_FALLBACK_MODEL', 'model-b');

    expect(answerModels()).toEqual(['model-a', 'model-b']);
  });

  it('has no fallback when GEMINI_FALLBACK_MODEL is empty or the same as the answer model', () => {
    vi.stubEnv('GEMINI_FALLBACK_MODEL', '');
    expect(answerModels()).toEqual([PRIMARY]);

    vi.stubEnv('GEMINI_FALLBACK_MODEL', PRIMARY);
    expect(answerModels()).toEqual([PRIMARY]);
  });

  it('falls back to the defaults when the variables are not set', () => {
    vi.stubEnv('GEMINI_ANSWER_MODEL', undefined);
    vi.stubEnv('GEMINI_FALLBACK_MODEL', undefined);

    expect(answerModels()).toEqual([PRIMARY, FALLBACK]);
  });
});

describe('call logs', () => {
  beforeEach(() => {
    generateContent.mockReset();
  });

  it('logs each failed attempt with the model, the kind of failure and what Google said, and never the key', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      lines.push(line);
    });
    generateContent.mockRejectedValueOnce(dailyQuota()).mockResolvedValue({ text: 'ok [1]' });

    await generateAnswer('rules', 'prompt');

    expect(lines[0]).toMatch(
      / gemini\.failed call="answer" model="gemini-3\.5-flash-lite" attempt=1 ms=\d+ kind="daily_quota" status=429 reason="RESOURCE_EXHAUSTED" detail="Generate content requests per day limit exceeded on Free Tier\."$/,
    );
    expect(lines[1]).toMatch(
      / gemini\.fallback call="answer" from="gemini-3\.5-flash-lite" to="gemini-3\.1-flash-lite" kind="daily_quota"$/,
    );
    expect(lines[2]).toMatch(/ gemini\.ok call="answer" model="gemini-3\.1-flash-lite" attempt=1 ms=\d+$/);
    expect(lines.join('\n')).not.toContain('test-key-never-sent-to-google');
  });
});

describe('summarize', () => {
  beforeEach(() => {
    generateContent.mockReset();
  });

  it('asks for JSON, sends only the first 15,000 characters, and keeps three questions', async () => {
    generateContent.mockResolvedValue({
      text: JSON.stringify({ summary: 'A lease for one flat.', questions: ['Q1?', 'Q2?', 'Q3?', 'Q4?'] }),
    });
    const text = 'a'.repeat(15000) + 'Z'.repeat(5000);

    const result = await summarize(text);

    expect(result).toEqual({ summary: 'A lease for one flat.', questions: ['Q1?', 'Q2?', 'Q3?'] });
    const [params] = generateContent.mock.calls[0];
    expect(params.model).toBe(PRIMARY);
    expect(params.config.responseMimeType).toBe('application/json');
    expect(params.config.temperature).toBeUndefined();
    expect(params.contents).not.toContain('Z');
  });

  it('makes one call per model and then gives up, because a summary is optional', async () => {
    generateContent.mockRejectedValue(busy());

    await expect(summarize('Some text.')).rejects.toMatchObject({ status: 503 });

    expect(modelsCalled()).toEqual([PRIMARY, FALLBACK]);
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

  it('does not retry a daily quota, because it cannot clear before the reset', async () => {
    const call = vi.fn().mockRejectedValue(dailyQuota());

    await expect(withRetry(call, { attempts: 4, baseDelayMs: 1 })).rejects.toMatchObject({ status: 429 });
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('does not retry errors that are not rate limits or busy-model errors', async () => {
    const call = vi.fn().mockRejectedValue(new Error('boom'));

    await expect(withRetry(call, { attempts: 4, baseDelayMs: 1 })).rejects.toThrow('boom');
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('does not retry other HTTP errors such as 400', async () => {
    const call = vi.fn().mockRejectedValue(googleError(400, 'INVALID_ARGUMENT', 'Bad request.'));

    await expect(withRetry(call, { attempts: 4, baseDelayMs: 1 })).rejects.toMatchObject({ status: 400 });
    expect(call).toHaveBeenCalledTimes(1);
  });
});
