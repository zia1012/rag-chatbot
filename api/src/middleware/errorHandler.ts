import type { NextFunction, Request, Response } from 'express';

interface HttpError {
  status?: number;
  code?: string;
  name?: string;
}

// Last middleware in the chain. Sends generic JSON errors. Logs only an error code or name,
// so request bodies, emails and document text never reach the logs.
export function errorHandler(err: HttpError, _req: Request, res: Response, _next: NextFunction): void {
  if (err.status !== undefined && err.status >= 400 && err.status < 500) {
    res.status(err.status).json({ error: 'Invalid request' });
    return;
  }
  console.error('Request failed:', err.code ?? err.name ?? 'unknown error');
  res.status(500).json({ error: 'Something went wrong' });
}
