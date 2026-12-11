import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { AppError } from './errors.js';
import { SUMMARY_RULES } from './prompt.js';

// gemini-2.5-flash is deprecated, so the answer model is named in full. It has a free tier.
const ANSWER_MODEL = 'gemini-3.8-flash';
const EMBEDDING_MODEL = 'gemini-embedding-001';
const EMBEDDING_DIMENSIONS = 768;
// Texts per request. Longer lists are split into several requests.
const BATCH_SIZE = 100;
// A summary reads only the start of a document.
const SUMMARY_CHARS = 15000;
const MAX_ATTEMPTS = 4;
// A summary is optional, so it gets one retry at most. That keeps uploads quick while the model is busy.
const SUMMARY_ATTEMPTS = 2;
const BASE_DELAY_MS = 1000;

export type EmbedTask = 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY';

export interface Summary {
  summary: string;
  questions: string[];
}

// Checks the model's reply. Anything in another shape is rejected, so it is never stored.
const summaryReply = z.object({
  summary: z.string().trim().min(1).max(1000),
  questions: z
    .array(z.string().trim().min(1).max(200))
    .min(3)
    .transform((questions) => questions.slice(0, 3)),
});

// Sent with the request, so the model returns the right shape from the start.
const SUMMARY_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    questions: { type: 'array', items: { type: 'string' } },
  },
  required: ['summary', 'questions'],
};

let client: GoogleGenAI | undefined;

// Every Gemini call goes through this module, so tests can replace it.
function gemini(): GoogleGenAI {
  if (!client) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) throw new AppError(503, 'The AI service is not configured on this server.');
    client = new GoogleGenAI({ apiKey });
  }
  return client;
}

// Returns one vector per text, in the same order. gemini-embedding-001 does not normalize vectors shorter
// than 3072 dimensions, so they are normalized here.
export async function embed(texts: string[], task: EmbedTask): Promise<number[][]> {
  const vectors: number[][] = [];
  for (let start = 0; start < texts.length; start += BATCH_SIZE) {
    const batch = texts.slice(start, start + BATCH_SIZE);
    const response = await callWithRetry(() =>
      gemini().models.embedContent({
        model: EMBEDDING_MODEL,
        contents: batch,
        config: { taskType: task, outputDimensionality: EMBEDDING_DIMENSIONS },
      }),
    );
    for (const item of response.embeddings ?? []) {
      vectors.push(normalize(item.values ?? []));
    }
  }
  if (vectors.length !== texts.length) {
    throw new Error(`Expected ${texts.length} embeddings, got ${vectors.length}`);
  }
  return vectors;
}

// Writes an answer from the rules in the system instruction and the numbered sources in the prompt.
export async function generateAnswer(systemInstruction: string, prompt: string): Promise<string> {
  const response = await callWithRetry(() =>
    gemini().models.generateContent({
      model: ANSWER_MODEL,
      contents: prompt,
      config: { systemInstruction, temperature: 0.2 },
    }),
  );
  return response.text ?? '';
}

// Summarizes the start of a document and suggests three questions it can answer. Throws when the call fails or the
// reply has the wrong shape. The caller decides what to do then.
export async function summarize(text: string): Promise<Summary> {
  const response = await callWithRetry(
    () =>
      gemini().models.generateContent({
        model: ANSWER_MODEL,
        contents: `Document text:\n${text.slice(0, SUMMARY_CHARS)}`,
        config: {
          systemInstruction: SUMMARY_RULES,
          temperature: 0.2,
          responseMimeType: 'application/json',
          responseJsonSchema: SUMMARY_SCHEMA,
        },
      }),
    SUMMARY_ATTEMPTS,
  );
  return summaryReply.parse(JSON.parse(response.text ?? ''));
}

function normalize(values: number[]): number[] {
  if (values.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(`Expected ${EMBEDDING_DIMENSIONS} dimensions, got ${values.length}`);
  }
  const length = Math.hypot(...values);
  return values.map((value) => value / length);
}

async function callWithRetry<T>(call: () => Promise<T>, attempts = MAX_ATTEMPTS): Promise<T> {
  try {
    return await withRetry(call, { attempts, baseDelayMs: BASE_DELAY_MS });
  } catch (err) {
    const status = httpStatus(err);
    if (status === 429) throw new AppError(503, 'AI is rate limited. Try again shortly.');
    if (status === 503) throw new AppError(503, 'The AI service is busy. Try again shortly.');
    throw err;
  }
}

// Retries a call that fails with HTTP 429 (rate limit) or 503 (model overloaded), waiting twice as long after each failure.
export async function withRetry<T>(
  call: () => Promise<T>,
  options: { attempts: number; baseDelayMs: number },
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (err) {
      if (!isRetryable(err) || attempt >= options.attempts) throw err;
      const delayMs = options.baseDelayMs * 2 ** (attempt - 1) + Math.random() * 250;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

function httpStatus(err: unknown): number | undefined {
  if (typeof err !== 'object' || err === null) return undefined;
  const status = (err as { status?: unknown }).status;
  return typeof status === 'number' ? status : undefined;
}

// 429 means the rate limit was reached. 503 means the model is overloaded. Both usually pass after a short wait.
function isRetryable(err: unknown): boolean {
  const status = httpStatus(err);
  return status === 429 || status === 503;
}
