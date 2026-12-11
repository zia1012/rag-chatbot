import type { NextFunction, Request, Response } from 'express';
import { verifyToken } from '../lib/auth.js';

declare global {
  namespace Express {
    interface Request {
      userId?: string;
    }
  }
}

const BEARER = 'Bearer ';

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const header = req.get('Authorization') ?? '';
  const userId = header.startsWith(BEARER) ? verifyToken(header.slice(BEARER.length)) : null;
  if (!userId) {
    res.status(401).json({ error: 'Log in to continue' });
    return;
  }
  req.userId = userId;
  next();
}
