import jwt from 'jsonwebtoken';

const TOKEN_TTL = '7d';

function jwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET is not set');
  return secret;
}

export function signToken(userId: string): string {
  return jwt.sign({ sub: userId }, jwtSecret(), { expiresIn: TOKEN_TTL });
}

// Returns the user id for a valid, unexpired token. Returns null for anything else.
export function verifyToken(token: string): string | null {
  const secret = jwtSecret();
  try {
    const payload = jwt.verify(token, secret);
    return typeof payload === 'object' && typeof payload.sub === 'string' ? payload.sub : null;
  } catch {
    return null;
  }
}
