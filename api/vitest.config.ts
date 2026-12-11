import 'dotenv/config';
import { defineConfig } from 'vitest/config';

// Tests only ever use DATABASE_URL_TEST. They wipe tables, so they must never fall back to DATABASE_URL.
const testDatabaseUrl = process.env.DATABASE_URL_TEST;
if (!testDatabaseUrl) {
  throw new Error('DATABASE_URL_TEST is not set. Point it at a throwaway database such as chatbot_test.');
}

export default defineConfig({
  test: {
    env: {
      DATABASE_URL: testDatabaseUrl,
      WEB_ORIGIN: 'http://localhost:3000',
      JWT_SECRET: 'test-only-secret-that-is-long-enough-1234567890',
      GEMINI_API_KEY: 'test-key-never-sent-to-google',
      // Fixed here, so model settings in a local .env cannot change test results.
      GEMINI_ANSWER_MODEL: 'gemini-3.5-flash-lite',
      GEMINI_FALLBACK_MODEL: 'gemini-3.1-flash-lite',
    },
    // Test files share one database, so run them one after another.
    fileParallelism: false,
    // Request and call logs print during tests. They show only for a test that fails.
    silent: 'passed-only',
  },
});
