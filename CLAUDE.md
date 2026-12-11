# Project rules

Chat With Your Documents: a multi-user RAG app for the ViralLens take-home.

Before changing code, read the spec in `.kiro/specs/chat-with-docs/`: `requirements.md`, `design.md` and `tasks.md`. Work through `tasks.md` in order, one task at a time, and commit after each task.

## Stack
- TypeScript everywhere.
- `api/`: Express as ESM (`"type": "module"`, NodeNext). Relative imports end in `.js`.
- `web/`: Next.js App Router with Tailwind. This Next.js version has breaking changes, so read the guides in `web/node_modules/next/dist/docs/` before writing Next.js code.
- Postgres with pgvector: Neon in production, `docker compose up -d db` locally (port 5433). No other database or vector store.
- Gemini only through `@google/genai`, and only from `api/src/lib/gemini.ts`. Answers and summaries use `gemini-3.5-flash-lite`, then `gemini-3.1-flash-lite` as the fallback (set by `GEMINI_ANSWER_MODEL` and `GEMINI_FALLBACK_MODEL`). Do not send `temperature`, `top_p` or `top_k`. `gemini-2.5-flash` is deprecated and `gemini-2.5-flash-lite` is closed to new users, so neither may be used. Embeddings use `gemini-embedding-001` at 768 dimensions.

## Rules that must hold
- Every query on `documents` or `chunks` filters by the caller's `user_id`. Another user's document id returns 404.
- Uploaded files are never stored. Parse in memory and keep only chunks and vectors.
- Never log document text, chunk text, passwords, tokens or API keys.
- Secrets come from environment variables. Only `.env.example` files are committed.
- Tests use `DATABASE_URL_TEST` only. Tests wipe tables, so they must never connect to the production database.
- Answers come only from retrieved sources. The not-found reply is exactly "I couldn't find this in your documents."
- Do not use a ready-made "chat with your docs" product or template.

## Working style
- Keep code minimal. Build only what the spec asks for. Ask before adding a dependency that `design.md` does not list.
- Before reporting a task as done, run `npm test` and `npm run build` in `api/`, and `npm run lint` and `npm run build` in `web/`.
- When the AI gets something wrong, add an entry to `AI_NOTES.md`.
