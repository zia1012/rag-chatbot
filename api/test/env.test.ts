import { describe, expect, it } from 'vitest';
import { envProblems } from '../src/lib/env.js';

const complete = {
  DATABASE_URL: 'postgres://user:pass@example.neon.tech/chatbot?sslmode=require',
  GEMINI_API_KEY: 'a-key-from-ai-studio',
  JWT_SECRET: 'x'.repeat(32),
  WEB_ORIGIN: 'https://app.example.vercel.app',
};

describe('envProblems', () => {
  it('accepts a complete configuration', () => {
    expect(envProblems(complete)).toEqual([]);
  });

  it('names each required setting that is missing or blank', () => {
    const problems = envProblems({
      ...complete,
      DATABASE_URL: '',
      GEMINI_API_KEY: '   ',
      JWT_SECRET: undefined,
      WEB_ORIGIN: undefined,
    });

    expect(problems).toEqual([
      expect.stringContaining('DATABASE_URL is not set'),
      expect.stringContaining('GEMINI_API_KEY is not set'),
      expect.stringContaining('JWT_SECRET is not set'),
      expect.stringContaining('WEB_ORIGIN is not set'),
    ]);
  });

  it('rejects a JWT secret shorter than 32 bytes', () => {
    expect(envProblems({ ...complete, JWT_SECRET: 'too-short' })).toEqual([
      expect.stringContaining('JWT_SECRET is shorter than 32 bytes'),
    ]);
  });

  it('rejects a web origin with a trailing slash or a path, because CORS would then block the web app', () => {
    expect(envProblems({ ...complete, WEB_ORIGIN: 'https://app.example.vercel.app/' })).toEqual([
      expect.stringContaining('WEB_ORIGIN must be the address only'),
    ]);
    expect(envProblems({ ...complete, WEB_ORIGIN: 'https://app.example.vercel.app/login' })).toEqual([
      expect.stringContaining('WEB_ORIGIN must be the address only'),
    ]);
  });

  it('rejects a web origin without a web address scheme', () => {
    expect(envProblems({ ...complete, WEB_ORIGIN: 'app.example.vercel.app' })).toEqual([
      expect.stringContaining('WEB_ORIGIN must be the address only'),
    ]);
  });

  it('accepts a local web origin', () => {
    expect(envProblems({ ...complete, WEB_ORIGIN: 'http://localhost:3000' })).toEqual([]);
  });

  it('rejects a database URL that is not Postgres', () => {
    expect(envProblems({ ...complete, DATABASE_URL: 'mysql://user@example.com/db' })).toEqual([
      expect.stringContaining('DATABASE_URL must start with postgres://'),
    ]);
  });

  it('accepts a missing PORT and rejects a PORT that is not a number from 1 to 65535', () => {
    expect(envProblems(complete)).toEqual([]);
    expect(envProblems({ ...complete, PORT: '10000' })).toEqual([]);
    expect(envProblems({ ...complete, PORT: 'eight' })).toEqual([expect.stringContaining('PORT must be')]);
    expect(envProblems({ ...complete, PORT: '70000' })).toEqual([expect.stringContaining('PORT must be')]);
  });
});
