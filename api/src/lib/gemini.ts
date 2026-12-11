import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { AppError } from './errors.js';
import { log } from './log.js';
import { SUMMARY_RULES } from './prompt.js';

// Answers and summaries try the answer model first, then the fallback model. Each model has its own free quota, so
// the fallback keeps the chat working when the first model is busy or out of quota.
// gemini-2.5-flash is deprecated, and gemini-2.5-flash-lite is closed to new users, so neither is used.
const DEFAULT_ANSWER_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_FALLBACK_MODEL = 'gemini-3.1-flash-lite';
// The embedding model is fixed. Stored vectors only match vectors from the same model, so changing it means
// embedding every document again.
const EMBEDDING_MODEL = 'gemini-embedding-001';
const EMBEDDING_DIMENSIONS = 768;
// Texts per request. Longer lists are split into several requests.
const BATCH_SIZE = 100;
// A summary reads only the start of a document.
const SUMMARY_CHARS = 15000;
// Attempts on each model. An answer can make 2 + 2 calls, the same as the 4 it made before the fallback existed.
const EMBED_ATTEMPTS = 4;
const ANSWER_ATTEMPTS = 2;
// A summary is optional, so it gets one call per model. That keeps uploads quick while a model is busy.
const SUMMARY_ATTEMPTS = 1;
const BASE_DELAY_MS = 1000;
// One slow call must not hold a request for minutes. A test call to gemini-3.6-flash took 156 seconds.
const DEFAULT_TIMEOUT_MS = 30000;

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
    client = new GoogleGenAI({ apiKey, httpOptions: { timeout: timeoutMs() } });
  }
  return client;
}

// The models for answers and summaries, in the order they are tried. GEMINI_FALLBACK_MODEL set to an empty value
// turns the fallback off.
export function answerModels(): string[] {
  const primary = process.env.GEMINI_ANSWER_MODEL?.trim() || DEFAULT_ANSWER_MODEL;
  const fallback = (process.env.GEMINI_FALLBACK_MODEL ?? DEFAULT_FALLBACK_MODEL).trim();
  return fallback && fallback !== primary ? [primary, fallback] : [primary];
}

function timeoutMs(): number {
  const value = Number(process.env.GEMINI_TIMEOUT_MS);
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_TIMEOUT_MS;
}

// Returns one vector per text, in the same order. gemini-embedding-001 does not normalize vectors shorter
// than 3072 dimensions, so they are normalized here.
export async function embed(texts: string[], task: EmbedTask): Promise<number[][]> {
  const vectors: number[][] = [];
  for (let start = 0; start < texts.length; start += BATCH_SIZE) {
    const batch = texts.slice(start, start + BATCH_SIZE);
    const response = await callGemini('embed', [EMBEDDING_MODEL], EMBED_ATTEMPTS, (model) =>
      gemini().models.embedContent({
        model,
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
// No temperature is sent: Gemini 3.5 and later ignore it, and Google says later models will reject it.
export async function generateAnswer(systemInstruction: string, prompt: string): Promise<string> {
  const response = await callGemini('answer', answerModels(), ANSWER_ATTEMPTS, (model) =>
    gemini().models.generateContent({
      model,
      contents: prompt,
      config: { systemInstruction },
    }),
  );
  return response.text ?? '';
}

// Summarizes the start of a document and suggests three questions it can answer. Throws when the call fails or the
// reply has the wrong shape. The caller decides what to do then.
export async function summarize(text: string): Promise<Summary> {
  const response = await callGemini('summary', answerModels(), SUMMARY_ATTEMPTS, (model) =>
    gemini().models.generateContent({
      model,
      contents: `Document text:\n${text.slice(0, SUMMARY_CHARS)}`,
      config: {
        systemInstruction: SUMMARY_RULES,
        responseMimeType: 'application/json',
        responseJsonSchema: SUMMARY_SCHEMA,
      },
    }),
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

type CallName = 'embed' | 'answer' | 'summary';

// Why a call failed, as far as retrying is concerned.
//   daily_quota: the model's free requests for today are used up. Only the reset at midnight Pacific time clears it.
//   rate_limit: a per-minute limit. A short wait clears it.
//   busy: the model is overloaded (HTTP 503). A short wait usually clears it.
//   timeout: no reply within the timeout. The same model is likely to be slow again.
//   other: anything else, such as a bad request. Another attempt or model would fail the same way.
type Failure = 'daily_quota' | 'rate_limit' | 'busy' | 'timeout' | 'other';

export function failureKind(err: unknown): Failure {
  const status = httpStatus(err);
  if (status === 429) return /per ?day/i.test(errorMessage(err)) ? 'daily_quota' : 'rate_limit';
  if (status === 503) return 'busy';
  const name = (err as { name?: unknown } | null)?.name;
  // 504 is Google's own deadline. The SDK's AbortError is the client's timeout. Both mean the model was too slow.
  if (status === 504 || name === 'AbortError' || name === 'TimeoutError') return 'timeout';
  return 'other';
}

// Tries each model in turn. Each gets a few attempts for failures that pass after a short wait. A failure that comes
// from the model (quota, overload, timeout) moves on to the next model. Every attempt is logged.
async function callGemini<T>(
  name: CallName,
  models: string[],
  attempts: number,
  call: (model: string) => Promise<T>,
): Promise<T> {
  let lastError: unknown;
  for (const [index, model] of models.entries()) {
    let attempt = 0;
    try {
      return await withRetry(
        async () => {
          attempt += 1;
          const started = Date.now();
          try {
            const result = await call(model);
            log('gemini.ok', { call: name, model, attempt, ms: Date.now() - started });
            return result;
          } catch (err) {
            log('gemini.failed', {
              call: name,
              model,
              attempt,
              ms: Date.now() - started,
              kind: failureKind(err),
              ...errorFields(err),
            });
            throw err;
          }
        },
        { attempts, baseDelayMs: BASE_DELAY_MS },
      );
    } catch (err) {
      lastError = err;
      const next = models[index + 1];
      if (next === undefined || failureKind(err) === 'other') break;
      log('gemini.fallback', { call: name, from: model, to: next, kind: failureKind(err) });
    }
  }
  throw userError(lastError);
}

// Turns the last failure into a message the user can act on. Other errors pass through to the error handler.
function userError(err: unknown): unknown {
  switch (failureKind(err)) {
    case 'daily_quota':
      return new AppError(503, 'The daily AI limit is used up. It resets at midnight Pacific time.');
    case 'rate_limit':
      return new AppError(503, 'AI is rate limited. Try again shortly.');
    case 'busy':
      return new AppError(503, 'The AI service is busy. Try again shortly.');
    case 'timeout':
      return new AppError(503, 'The AI service took too long to reply. Try again shortly.');
    default:
      return err;
  }
}

// Retries a call that fails with a per-minute rate limit (HTTP 429) or an overloaded model (HTTP 503), waiting twice
// as long after each failure. A daily quota is not retried, because it cannot clear before the reset.
export async function withRetry<T>(
  call: () => Promise<T>,
  options: { attempts: number; baseDelayMs: number },
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (err) {
      const kind = failureKind(err);
      if ((kind !== 'rate_limit' && kind !== 'busy') || attempt >= options.attempts) throw err;
      const delayMs = options.baseDelayMs * 2 ** (attempt - 1) + Math.random() * 250;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

// The status, the reason ("RESOURCE_EXHAUSTED", "UNAVAILABLE") and the text from a failed Gemini call, for the logs.
// The SDK puts Google's JSON reply in the error message, so the reason and text are read from it when it parses.
function errorFields(err: unknown): { status: number | 'none'; reason?: string; detail: string } {
  const status = httpStatus(err) ?? 'none';
  const message = errorMessage(err);
  const reply = (parseJson(message) as { error?: { status?: unknown; message?: unknown } } | undefined)?.error;
  if (reply && typeof reply.message === 'string') {
    return {
      status,
      reason: typeof reply.status === 'string' ? reply.status : undefined,
      detail: reply.message,
    };
  }
  return { status, detail: message };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function httpStatus(err: unknown): number | undefined {
  if (typeof err !== 'object' || err === null) return undefined;
  const status = (err as { status?: unknown }).status;
  return typeof status === 'number' ? status : undefined;
}
