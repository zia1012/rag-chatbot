import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../lib/errors.js';

interface HttpError {
  status?: number;
  code?: string;
  name?: string;
}

// Last middleware in the chain. AppError messages are written for users, so they are sent as they are.
// Other 4xx errors (such as malformed JSON) get a generic message. Anything else logs only an error code or name,
// so request bodies, emails and document text never reach the logs.
// The reason is kept on res.locals, so the request line in the logs can show it.
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof AppError) {
    res.locals.error = err.message;
    res.status(err.status).json({ error: err.message });
    return;
  }
  const httpError = (err ?? {}) as HttpError;
  if (httpError.status !== undefined && httpError.status >= 400 && httpError.status < 500) {
    res.status(httpError.status).json({ error: 'Invalid request' });
    return;
  }
  res.locals.error = httpError.code ?? httpError.name ?? 'unknown error';
  res.status(500).json({ error: 'Something went wrong' });
}
