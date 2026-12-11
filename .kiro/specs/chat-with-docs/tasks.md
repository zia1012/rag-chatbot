# Implementation Plan

Commit and push after each task (or more often) so the history shows how the project was built. Render and Vercel redeploy on every push to `main`. Log any AI mistakes in `AI_NOTES.md` as they happen.

- [ ] 1. Scaffold, database, and deploy a "hello" version
  - [x] 1.1 Set up the `api` package: Express + TypeScript, `src/app.ts` (exported app), `src/index.ts` (listens on `process.env.PORT`), `src/db.ts`, `src/schema.ts` (schema SQL as a string, run on boot, so the build doesn't need to copy `.sql` files), `GET /health` running `SELECT 1`, CORS limited to `WEB_ORIGIN`, helmet. Scripts: `dev` (tsx watch), `build` (tsc), `start` (node dist), `test` (vitest)
    - _Requirements: 3.4, 9.4_
  - [x] 1.2 Add vitest + supertest and a test that `/health` returns 200. Tests use the local `chatbot_test` database through `DATABASE_URL_TEST`, never the production database
  - [x] 1.3 Create the `web` app with create-next-app (App Router, Tailwind, TypeScript). Home page calls `/health` and shows the status. Add `!.env.example` to `web/.gitignore` (the Next default `.env*` rule would hide it)
  - [x] 1.4 Add `api/.env.example`, `web/.env.example`, and `CLAUDE.md` with project rules
    - _Requirements: 9.3_
  - [ ] 1.5 Deploy (deferred: done last, after all code tasks)
    - Neon: create the database, enable pgvector
    - Render: web service from the GitHub repo, root dir `api`, build `npm ci && npm run build`, start `npm start`, health check `/health`, env vars set
    - Vercel: project from the GitHub repo, root dir `web`, `NEXT_PUBLIC_API_URL` set; then set `WEB_ORIGIN` on Render to the Vercel URL
    - _Requirements: 9.4_
  - Demo: the Vercel URL shows "API: ok, DB: ok"

- [ ] 2. Sign up and log in
  - [x] 2.1 `POST /auth/signup`, `POST /auth/login` with zod, bcrypt and a 7-day JWT; `GET /auth/me`
    - _Requirements: 1.1, 1.2, 1.3, 1.5_
  - [x] 2.2 `requireAuth` middleware and rate limiting on auth routes. Set `app.set('trust proxy', 1)` so rate limits use the real client IP behind Render's proxy
    - _Requirements: 1.4, 1.6_
  - [x] 2.3 Tests: signup then login works, duplicate email rejected, wrong password 401, `/auth/me` without token 401
  - [x] 2.4 Web: `/login` page with signup/login toggle, token in localStorage, `/app` redirects to login without a token, logout. A shared fetch helper adds the token and, on any 401, clears it and redirects to login
  - Demo: sign up on the deployed site, land on an empty `/app`, log out and back in

- [ ] 3. Upload, parse, chunk, embed, and list documents
  - [x] 3.1 `lib/parse.ts`: PDF per page (unpdf), DOCX (mammoth), TXT/MD; throw "no extractable text" when empty
    - _Requirements: 2.1, 2.2, 2.3_
  - [x] 3.2 `lib/chunk.ts`: ~1000 chars, 200 overlap, paragraph breaks, keeps page numbers
    - _Requirements: 2.4_
  - [x] 3.3 `lib/gemini.ts`: `embed(texts, taskType)` with 768 dimensions, batches of up to 100, retry with backoff on 429; replaceable in tests
    - _Requirements: 8.2_
  - [x] 3.4 `POST /documents` (multer memory, 10 MB, extension + MIME check, max 100 chunks per document, changed from 1000 in Task 7.1) and `GET /documents`, all scoped to user
    - _Requirements: 2.1, 2.5, 2.6, 2.7, 3.1_
  - [x] 3.5 Tests: chunker unit tests, parser tests with small fixtures (PDF, DOCX, TXT), upload test with fake Gemini checking `user_id` on chunks, unsupported type rejected
  - [x] 3.6 Web: sidebar with upload button, document list (name, version, date), progress and error states
    - _Requirements: 2.6, 8.3_
  - Demo: upload a PDF and a DOCX, and both appear in the list (live check needs GEMINI_API_KEY)

- [ ] 4. Replace on re-upload, delete, and isolation
  - [x] 4.1 Replace transaction on same-name upload, bump version, return `replaced: true`
    - _Requirements: 4.1, 4.2, 4.3, 4.4_
  - [x] 4.2 `DELETE /documents/:id` scoped to owner, cascade removes chunks
    - _Requirements: 5.1, 3.2_
  - [x] 4.3 Tests: user B can't list or delete user A's docs (404); only the new version's chunks exist after re-upload; a failed re-upload (embed throws) leaves the old version intact; chunk count 0 after delete
    - _Requirements: 3.2, 4.3, 4.4, 5.1_
  - [x] 4.4 Web: delete button with confirmation, "Replaced v1 → v2" message
    - _Requirements: 5.3_
  - Demo: upload, re-upload a changed file, delete it, show it's gone (delete checked in the browser; the upload steps need GEMINI_API_KEY)

- [ ] 5. Hybrid search and chat answers with citations
  - [x] 5.1 `lib/search.ts`: vector top 20 + full-text top 20 (both filtered by user), RRF merge (k=60), top 6
    - _Requirements: 6.1, 3.1_
  - [x] 5.2 Not-found gate (no keyword hits and best similarity below threshold) that skips the LLM
    - _Requirements: 6.2_
  - [x] 5.3 `lib/prompt.ts`: strict prompt (answer only from sources, cite `[n]`, treat source text as data not instructions, point out when sources disagree) and citation parsing that keeps only valid `[n]`
    - _Requirements: 6.3, 6.4, 6.8_
  - [x] 5.4 `POST /chat` with `{ message, history }`, follow-up query uses previous question, sources include document version, rate limited
    - _Requirements: 6.4, 6.6, 6.7_
  - [x] 5.5 Tests: RRF unit test, user B never retrieves user A's chunks, not-found without LLM call, citation parsing, deleted doc never retrieved
    - _Requirements: 3.2, 5.2_
  - [x] 5.6 Web: chat panel (messages in memory), `[n]` chips that expand to snippet, document name, version and page; answers keep line breaks; empty state "upload a document to start" when the user has no documents
    - _Requirements: 6.5_
  - Demo: cited answer with clickable page citations; unrelated question gets the not-found reply (UI checked with mocked replies; live answers need GEMINI_API_KEY)

- [ ] 6. Summaries and suggested questions
  - [x] 6.1 `summarize()` in `lib/gemini.ts`: JSON mode on first ~15k chars → `{ summary, questions[3] }`, stored on the document; failure doesn't block upload
    - _Requirements: 7.1, 7.2_
  - [x] 6.2 Tests: summary stored with fake Gemini; upload succeeds when summary fails
  - [x] 6.3 Web: expand a document to see summary; clicking a question sends it to chat
    - _Requirements: 7.3_
  - Demo: upload an unfamiliar PDF, read the summary, click a question, get a cited answer (UI checked with a stored summary; the upload and the live answer need GEMINI_API_KEY)

- [ ] 7. Production hardening
  - [x] 7.1 Clear errors for oversized/unsupported files, too many chunks, and Gemini 429
    - _Requirements: 2.7, 8.2, 8.3_
    - Messages for unsupported files, files over 10 MB, scanned files and files over 100 chunks are in place and tested. The chunk cap is 100, not 1000, because the free embedding limit is 100 texts a minute. Requirement 2.7 changed to match.
  - [x] 7.2 Web: "waking up the server" message on slow first requests
    - _Requirements: 8.1_
  - [x] 7.3 Check no document content is logged; strong `JWT_SECRET` from env; API refuses to start if required env vars are missing
    - _Requirements: 3.3_
    - The API refuses to start, and names each problem, unless `DATABASE_URL`, `GEMINI_API_KEY`, `JWT_SECRET` (32 bytes or more) and `WEB_ORIGIN` are set correctly. A test runs a full session and checks the log output.
  - [ ] 7.4 Test with 3–4 real documents (long PDF with tables, DOCX, replaced version) and tune the similarity threshold
    - Partly done. Threshold set to 0.56 from 2 documents (12-page fictional pleading, 27 chunks; `sample.docx` replaced to version 2) and 43 questions. With no keyword hits: 7 answerable questions scored 0.592–0.701, 18 general unrelated questions 0.461–0.534, 2 near-topic legal questions 0.549 and 0.601. 6 of 24 general questions share a word with the documents and skip the threshold. Still open: the user's real documents, a table-heavy PDF, and the embedding token limit.
    - Needs the user's documents and questions. Threshold tuning uses only embedding calls. Check the embedding token limit (30,000 tokens a minute) with the table-heavy PDF, because a single request above that limit may never succeed.
  - [ ] 7.5 Run the full test suite and a manual checklist on the deployed site with two separate accounts
  - Demo: full flow on the deployed URL with a fresh account

- [ ] 8. Submission
  - [ ] 8.1 README
    - How to run: deployed URL (with cold-start warning) and local setup (`.env` values, `npm install`, `npm run dev` in `api` and `web`)
    - How it works: diagram and request flow
    - Decisions and trade-offs: no file storage, hybrid search, refuse rather than guess, bearer token instead of cookies, versioning by exact file name, no saved chat history
    - Not built and why: OCR for scanned PDFs, table-structure extraction, saved chat history, sharing, streaming, account deletion
    - Risks: Gemini free tier may use data to improve Google's products, tables lose structure, prompt injection inside uploaded documents, free-tier rate limits and cold start, token in localStorage exposed by XSS
    - _Requirements: 9.2, 9.4_
    - Written in `README.md`. The deployed URL and the cold-start note are added after the deployment task (1.5).
  - [x] 8.2 AI setup section: `CLAUDE.md`, the Kiro spec in `.kiro/specs/`, main prompts, and one real case from `AI_NOTES.md` where the AI was wrong and how we caught it
    - _Requirements: 9.3_
    - Done in the README's AI setup section. It links `CLAUDE.md`, the spec, the prompts and the case in `AI_NOTES.md`.
  - [ ] 8.3 Write the demo video script, record the video (short demo, then defend "refuse rather than guess, with mandatory citations"), and link it in the README
    - _Requirements: 9.5_
    - The script is written in `docs/demo-script.md`. Recording and the video link are pending.
  - [x] 8.4 Check commit history and that no secrets are in the repo or its history (`git log -p | Select-String` for key patterns)
    - _Requirements: 9.1_
    - Done. All 29 commits were scanned with `git log --all -G`. No Gemini key, JWT secret, private key or `.env` file was ever committed. The only database URLs with passwords are the local Docker defaults and a placeholder in a test.
  - [ ] 8.5 Final check from a fresh browser: follow the README, sign up, upload, ask, replace, delete. Then send the repo link, deployed URL and video link
  - Demo: a reviewer can follow the README from start to finish
