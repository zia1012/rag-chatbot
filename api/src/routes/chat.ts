import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { AppError } from '../lib/errors.js';
import { generateAnswer } from '../lib/gemini.js';
import { buildPrompt, finalizeAnswer, NOT_FOUND, SYSTEM_PROMPT, type Source } from '../lib/prompt.js';
import { followUpQuery, hybridSearch, isNotFound } from '../lib/search.js';
import { requireAuth } from '../middleware/requireAuth.js';

// Questions per client IP in each 10-minute window. Each question can use one Gemini embedding and one answer call.
export const CHAT_RATE_LIMIT = 30;

const chatBody = z.object({
  message: z.string().trim().min(1).max(1000),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().max(4000),
      }),
    )
    .max(6)
    .default([]),
});

const limiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: CHAT_RATE_LIMIT,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many questions. Wait a few minutes and try again.' },
});

export const chatRouter = Router();

chatRouter.post('/', limiter, requireAuth, async (req, res) => {
  const parsed = chatBody.safeParse(req.body);
  if (!parsed.success) throw new AppError(400, 'Send a question of 1 to 1000 characters.');
  const { message, history } = parsed.data;

  const search = await hybridSearch(req.userId as string, followUpQuery(message, history));
  // Refuse without calling the model when no chunk shares a word with the question and none is close in meaning.
  if (isNotFound(search.keywordHits, search.bestSimilarity)) {
    res.json({ answer: NOT_FOUND, sources: [] });
    return;
  }

  const sources: Source[] = search.hits.map((hit, index) => ({
    n: index + 1,
    docName: hit.docName,
    version: hit.version,
    page: hit.page,
    snippet: hit.content,
  }));
  const raw = await generateAnswer(SYSTEM_PROMPT, buildPrompt(message, history, sources));
  res.json(finalizeAnswer(raw, sources));
});
