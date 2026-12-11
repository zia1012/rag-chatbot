# Design: Chat With Your Documents

## Overview

```mermaid
flowchart LR
  U[Browser: Next.js on Vercel] -->|JWT| A[Express API on Render]
  A -->|parse in memory| P[unpdf / mammoth / text]
  P --> C[Chunker ~1000 chars, page-tagged]
  C -->|embed batch| G[Gemini embedding-001]
  A --> D[(Neon Postgres + pgvector)]
  A -->|question| R[Hybrid search: vector + full-text, RRF, WHERE user_id]
  R --> L[Gemini 3.8 Flash: answer only from sources, cite n]
  L --> U
```

## Background findings

- `gemini-embedding-001` embeds many chunks per call and supports a 768-dimension output. Chunks use task type `RETRIEVAL_DOCUMENT`, questions use `RETRIEVAL_QUERY`. `gemini-embedding-2` returns one combined vector for multiple inputs, so it is a worse fit.
- The Gemini free tier may use inputs to improve Google's products. This goes in the README risks.
- `gemini-2.5-flash` is deprecated, and `gemini-2.5-flash-lite` returns 404 for new users. Answers and summaries use `gemini-3.5-flash-lite`, with `gemini-3.1-flash-lite` as the fallback (shutdown May 7, 2027). Both are free of charge on the free tier. AI Studio lists a separate limit row for each model. For `gemini-3.5-flash-lite` and `gemini-3.1-flash-lite` on this project, the free limits are 15 requests a minute, 250,000 tokens a minute and 500 requests a day. The fallback therefore keeps answers working when the first model is busy or out of quota. `gemini-3.8-flash` was used first, but its free tier allows only 20 requests per day, which a short test session used up. Limits are per project, not per key, and daily quotas reset at midnight Pacific time. Both models can be changed with `GEMINI_ANSWER_MODEL` and `GEMINI_FALLBACK_MODEL`.
- Gemini 3.5 and later ignore `temperature`, and Google says later models will reject it, so no sampling parameters are sent.
- The free embedding limit is 100 texts a minute, 30,000 tokens a minute and 1000 requests a day for the whole project, as AI Studio shows it. Each text counts, so one request of 100 texts uses the whole minute. Each question also embeds one text. A full 100-chunk file is about 25,000 tokens at the usual rate of four characters per token, so a table-heavy file may exceed the token limit. This is not tested yet.
- Render's free tier sleeps after about 15 minutes idle; first request takes 30 to 60 seconds.
- The web app and API are on different domains, so auth uses a bearer JWT in localStorage instead of cookies. Trade-off: exposed if the site has an XSS bug.

## Repo layout

```
/
├── api/                  Express + TypeScript
│   ├── src/
│   │   ├── index.ts      checks env, runs schema, listens on PORT
│   │   ├── app.ts        express app (exported for supertest)
│   │   ├── db.ts         pg Pool + schema runner
│   │   ├── schema.ts     schema SQL as a string (no .sql copy step in the build)
│   │   ├── middleware/   requireAuth, error handler
│   │   ├── routes/       auth.ts, documents.ts, chat.ts
│   │   └── lib/          gemini.ts, parse.ts, chunk.ts, search.ts, prompt.ts
│   └── test/             vitest + supertest, fixtures/
├── web/                  Next.js (App Router) + Tailwind
│   └── app/              login/, app/ (docs sidebar + chat)
├── docker-compose.yml    local Postgres 17 + pgvector on port 5433
├── docker/initdb/        creates the chatbot_test database
├── .kiro/specs/          this spec
├── CLAUDE.md             AI rules for the project
└── README.md
```

## Data model (`api/src/schema.ts`, run at startup with IF NOT EXISTS)

```sql
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text UNIQUE NOT NULL,
  password_hash text NOT NULL,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  name text NOT NULL,
  file_type text NOT NULL,
  version int NOT NULL DEFAULT 1,
  summary text,
  suggested_questions jsonb,
  created_at timestamptz DEFAULT now(),
  UNIQUE (user_id, name)
);

CREATE TABLE IF NOT EXISTS chunks (
  id bigserial PRIMARY KEY,
  document_id uuid NOT NULL REFERENCES documents ON DELETE CASCADE,
  user_id uuid NOT NULL,
  page int,
  chunk_index int NOT NULL,
  content text NOT NULL,
  embedding vector(768) NOT NULL,
  tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED
);

CREATE INDEX IF NOT EXISTS chunks_embedding_idx ON chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX IF NOT EXISTS chunks_tsv_idx ON chunks USING gin (tsv);
CREATE INDEX IF NOT EXISTS chunks_user_idx ON chunks (user_id);
```

## API

| Method | Path | Auth | Body / Response |
|---|---|---|---|
| GET | /health | no | `{ api: "ok", db: "ok" }` |
| POST | /auth/signup | no | `{ email, password }` → `{ token }` |
| POST | /auth/login | no | `{ email, password }` → `{ token }` |
| GET | /auth/me | yes | `{ id, email }` |
| GET | /documents | yes | `[{ id, name, fileType, version, summary, suggestedQuestions, createdAt }]` |
| POST | /documents | yes | multipart `file` → document, plus `replaced` and `previousVersion` |
| DELETE | /documents/:id | yes | 204, or 404 if not owned |
| POST | /chat | yes | `{ message, history: [{ role, content }] }` → `{ answer, sources: [{ n, docName, version, page, snippet }] }` |

## Key behaviors

**Isolation.** Every documents and chunks query includes `user_id = $currentUser`. Document routes check ownership and return 404 for other users' ids.

**Upload pipeline.** multer (memory, 10 MB) → parse by type (a scanned PDF page is read with OCR during parsing) → chunk → embed in batches → summary call → transaction.

**Versioning.** Parse and embed first. Then in one transaction: delete any existing document with the same `(user_id, name)` (chunks cascade), insert the new document with `version = old + 1`, insert chunks. If anything fails before the transaction, the old version is untouched. Uploads of the same name by the same user first take a transaction-scoped advisory lock, so concurrent uploads queue up instead of colliding on the unique name.

**Delete.** `DELETE FROM documents WHERE id = $1 AND user_id = $2`. Cascade removes chunks. No files to clean up.

**Hybrid search.** Two queries filtered by user: vector top 20 by cosine distance, and full-text top 20, where a chunk matches any word of the question (`to_tsquery` joined with OR). `websearch_to_tsquery` would join the words with AND, so a chunk would need every word. Merge in TypeScript with RRF: `score = Σ 1 / (60 + rank)`. Keep the top 6. The vector query runs with `hnsw.iterative_scan = strict_order`. Without it, the approximate index can stop before it reaches this user's chunks, because the user filter is applied after the index search.

**Not-found gate.** If full-text returned nothing and the best vector similarity is below a threshold (0.56, measured in Task 7.4), return the not-found reply without calling the LLM.

**Prompt.** Numbered sources with document name, version and page. The model must answer only from them, cite as `[n]`, treat source text as data rather than instructions, point out when sources disagree, and otherwise reply exactly "I couldn't find this in your documents." The API parses `[n]` markers and returns only valid cited sources. An answer that cites no valid source becomes the not-found reply. Each source sits in a `<source>` block, and a closing tag inside a source is escaped.

**Embedding limits.** Batches of up to 100 texts, retry with backoff on a per-minute 429 and on 503, and a cap of 100 chunks per document. The free embedding limit is 100 texts a minute, so the cap makes every upload one request that fits in one minute's allowance.

**Gemini calls.** Each call has a 30-second timeout (`GEMINI_TIMEOUT_MS`). Per-minute 429s and 503s are retried on the same model. A daily quota is never retried, because it cannot clear before the reset. Answers get two attempts per model and summaries one. A quota, overload or timeout on the answer model moves to the fallback model. Other errors, such as a 400, do not. Every attempt is logged with the model, the kind of failure and Google's message.

**Cold start.** On load, the web app calls `/health`. If the reply takes more than 3 seconds, the page shows "Waking up the server" until the reply comes. A failed or non-OK reply shows a message to refresh the page. Other slow calls, such as a chat answer, do not show that message.

**Deployment.** Monorepo. Render builds from root dir `api` (`npm ci && npm run build`, `npm start`, health check `/health`). Vercel builds from root dir `web`. Both redeploy on push to `main`. `app.set('trust proxy', 1)` so rate limits see real client IPs behind Render's proxy.

**Follow-ups.** The client sends the last 6 messages. The search query is the previous user question plus the current one. History is also passed to the LLM for context.

**Summaries.** One call to the answer model (then the fallback) in JSON mode, on the first 15,000 characters of the document. It returns `{ summary, questions[3] }`. A JSON schema is sent with the request, and the reply is checked before it is stored. The call runs after embedding and before the transaction, so a replaced document gets a new summary. If the call fails or the reply has the wrong shape, the document is saved without one. Only the error code is logged.

**Gemini module.** All Gemini calls go through `lib/gemini.ts` (`embed`, `generateAnswer`, `summarize`) so tests can replace it with a fake.

## Libraries

- API: express, cors, helmet, multer, bcryptjs, jsonwebtoken, pg, zod, @google/genai, unpdf, mammoth, express-rate-limit
- OCR: tesseract.js (the engine, run on this server), @napi-rs/canvas (renders PDF pages to pictures for OCR, a peer dependency of unpdf), @tesseract.js-data/eng (English data, read from disk, so no network access is needed)
- API dev: typescript, tsx, vitest, supertest, @types/*
- Web: next, react, tailwindcss

## Environment variables

- api, required: `DATABASE_URL` (a postgres:// URL), `GEMINI_API_KEY`, `JWT_SECRET` (at least 32 bytes), `WEB_ORIGIN` (the web address only: scheme and host, no path or trailing slash). The API refuses to start, and names each problem, when one is missing or malformed. The rules live in `src/lib/env.ts`.
- api, optional: `PORT` (default 4000), `GEMINI_ANSWER_MODEL`, `GEMINI_FALLBACK_MODEL`, `GEMINI_TIMEOUT_MS`. Tests also need `DATABASE_URL_TEST`.
- web: `NEXT_PUBLIC_API_URL`

## Error handling

Routes throw `AppError(status, message)`, and the message is written for the user. `errorHandler` sends it as `{ error: message }`. Any other error becomes a generic 500.

| Case | Response |
|---|---|
| Unsupported extension, or the MIME type or content disagrees with it | 415 |
| File over 10 MB, or more than 100 chunks | 413 |
| No extractable text, more than 5 scanned pages, a scanned page that OCR cannot read, or a file that cannot be read | 422 |
| Gemini daily quota used up on every model | 503 "The daily AI limit is used up. It resets at midnight Pacific time." |
| Gemini per-minute 429 after retries | 503 "AI is rate limited. Try again shortly." |
| Gemini 503 (model overloaded) after retries | 503 "The AI service is busy. Try again shortly." |
| No Gemini reply within the timeout | 503 "The AI service took too long to reply. Try again shortly." |
| Not owner | 404 |
| Unexpected | 500 generic message, no document content in logs |

## Testing strategy

- Unit: chunker, RRF merge, citation parsing.
- Integration (supertest, fake Gemini, real Postgres via `DATABASE_URL_TEST`): auth, upload, isolation, replace, delete, not-found gate.
- Manual checklist on the deployed site in Task 7.

## Decisions and trade-offs (for the README)

- No file storage: less private data, delete is one SQL statement. Cost: users can't re-download originals.
- Hybrid search: finds clause numbers, codes and names that vectors miss.
- Refuse rather than guess, with mandatory citations: the decision to defend in the demo.
- Bearer token instead of cookies: simpler cross-domain setup, XSS exposure risk.
- Signup says whether an email is already registered (409), because requirement 1.2 asks for a clear error. Login returns the same 401 for an unknown email and a wrong password. Signup still reveals registered emails, so the rate limit matters.
- Rate limit: 20 signup or login attempts per IP per 15 minutes. `/auth/me` is not limited, because it needs a valid token.
- Logout, session expiry and the no-token redirect do a full page load. Next.js keeps the React state of pages you leave, so a client-side redirect would bring back old form state.
- DOCX, TXT and MD files have no pages, so their citations show the document name only.
- Document names are matched exactly, including case. "Report.pdf" and "report.pdf" are two documents.
- Scanned pages are read with OCR (Tesseract, English) on this server, so the picture never leaves the server. The text then goes to Gemini, as all text does. A file with more than 5 scanned pages is refused, because OCR takes a few seconds a page.
- Chat rate limit: 30 questions per IP per 10 minutes. Each question uses one embedding call and at most one answer call.
- Citations show the whole chunk (up to 1000 characters), so a reader can check each claim.
- The 0.56 similarity threshold was measured on a small sample: 2 documents and 43 questions. With no keyword hits, answerable questions scored 0.592–0.701 and unrelated general questions 0.461–0.534. A near-topic question can still pass (one legal question scored 0.601), and any shared word skips the threshold. Other documents may need a different value.
- Documents are capped at 100 chunks, about 50,000 to 80,000 characters of text, depending on paragraph length. A longer PDF must be split before upload. The cap keeps each upload within the free embedding limit of 100 texts a minute.
- Each upload makes one more model call for the summary. The upload takes a few seconds longer, and the call counts against the free daily quota.
- No saved chat history, no sharing, no streaming.
