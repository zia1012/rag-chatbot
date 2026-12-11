// The settings the API cannot run without, and the rules they must follow. index.ts checks them before it opens the
// database or the port, so a deploy with a missing or malformed setting stops at once, and the log names the setting.
export function envProblems(env: NodeJS.ProcessEnv): string[] {
  const problems: string[] = [];
  const read = (name: string): string => env[name]?.trim() ?? '';

  const databaseUrl = read('DATABASE_URL');
  if (!databaseUrl) {
    problems.push('DATABASE_URL is not set. Use the Postgres connection string.');
  } else if (!/^postgres(ql)?:\/\//.test(databaseUrl)) {
    problems.push('DATABASE_URL must start with postgres:// or postgresql://.');
  }

  if (!read('GEMINI_API_KEY')) {
    problems.push('GEMINI_API_KEY is not set. Create a key in Google AI Studio.');
  }

  const secret = read('JWT_SECRET');
  if (!secret) {
    problems.push('JWT_SECRET is not set. Use a random string of at least 32 bytes.');
  } else if (Buffer.byteLength(secret) < 32) {
    problems.push('JWT_SECRET is shorter than 32 bytes. Use a longer random string.');
  }

  // CORS compares the browser's origin with this value exactly, so a trailing slash would block the web app.
  const origin = read('WEB_ORIGIN');
  if (!origin) {
    problems.push('WEB_ORIGIN is not set. Use the web app address, such as https://your-app.vercel.app.');
  } else if (!isPlainOrigin(origin)) {
    problems.push(
      'WEB_ORIGIN must be the address only, such as https://your-app.vercel.app, with no path or trailing slash.',
    );
  }

  const port = read('PORT');
  if (port && !isPort(port)) {
    problems.push('PORT must be a whole number from 1 to 65535.');
  }

  return problems;
}

function isPlainOrigin(text: string): boolean {
  try {
    const url = new URL(text);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === text;
  } catch {
    return false;
  }
}

function isPort(text: string): boolean {
  const port = Number(text);
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}
