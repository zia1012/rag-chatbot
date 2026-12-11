# Implementation Plan

Commit after each task (or more often) so the history shows how the project was built.

- [ ] 1. Scaffold, database, and deploy a "hello" version
  - [ ] 1.1 Set up the `api` package: Express + TypeScript, `src/app.ts`, `src/index.ts`, `src/db.ts`, `src/schema.sql` run on boot, `GET /health` running `SELECT 1`, CORS limited to `WEB_ORIGIN`, helmet
    - _Requirements: 3.4, 9.4_
  - [ ] 1.2 Add vitest + supertest and a test that `/health` returns 200
  - [ ] 1.3 Create the `web` app with create-next-app (App Router, Tailwind, TypeScript). Home page calls `/health` and shows the status
  - [ ] 1.4 Add root `.gitignore`, `api/.env.example`, `web/.env.example`, and `CLAUDE.md` with project rules
    - _Requirements: 9.3_
  - [ ] 1.5 Create the Neon database (enable pgvector), deploy the API to Render and the web app to Vercel, and set env vars
    - _Requirements: 9.4_
  - Demo: the Vercel URL shows "API: ok, DB: ok"

- [ ] 2. Sign up and log in
  - [ ] 2.1 `POST /auth/signup`, `POST /auth/login` with zod, bcrypt and a 7-day JWT; `GET /auth/me`
    - _Requirements: 1.1, 1.2, 1.3, 1.5_
  - [ ] 2.2 `requireAuth` middleware and rate limiting on auth routes
    - _Requirements: 1.4, 1.6_
  - [ ] 2.3 Tests: signup then login works, duplicate email rejected, wrong password 401, `/auth/me` without token 401
  - [ ] 2.4 Web: `/login` page with signup/login toggle, token in localStorage, `/app` redirects to login without a token, logout
  - Demo: sign up on the deployed site, land on an empty `/app`, log out and back in

- [ ] 3. Upload, parse, chunk, embed, and list documents
  - [ ] 3.1 `lib/parse.ts`: PDF per page (unpdf), DOCX (mammoth), TXT/MD; throw "no extractable text" when empty
    - _Requirements: 2.1, 2.2, 2.3_
  - [ ] 3.2 `lib/chunk.ts`: ~1000 chars, 200 overlap, paragraph breaks, keeps page numbers
    - _Requirements: 2.4_
  - [ ] 3.3 `lib/gemini.ts`: batched `embed(texts, taskType)` with 768 dimensions, replaceable in tests
  - [ ] 3.4 `POST /documents` (multer memory, 10 MB, extension + MIME check) and `GET /documents`, all scoped to user
    - _Requirements: 2.1, 2.5, 2.6, 3.1_
  - [ ] 3.5 Tests: chunker unit tests, parser tests with small fixtures, upload test with fake Gemini checking `user_id` on chunks
  - [ ] 3.6 Web: sidebar with upload button, document list (name, version, date), progress and error states
    - _Requirements: 2.6, 8.3_
  - Demo: upload a PDF and a DOCX, and both appear in the list

- [ ] 4. Replace on re-upload, delete, and isolation
  - [ ] 4.1 Replace transaction on same-name upload, bump version, return `replaced: true`
    - _Requirements: 4.1, 4.2, 4.3, 4.4_
  - [ ] 4.2 `DELETE /documents/:id` scoped to owner, cascade removes chunks
    - _Requirements: 5.1, 3.2_
  - [ ] 4.3 Tests: user B can't list or delete user A's docs (404), only new version's chunks exist after re-upload, chunk count 0 after delete
  - [ ] 4.4 Web: delete button with confirmation, "Replaced v1 → v2" message
    - _Requirements: 5.3_
  - Demo: upload, re-upload a changed file, delete it, show it's gone

- [ ] 5. Hybrid search and chat answers with citations
  - [ ] 5.1 `lib/search.ts`: vector top 20 + full-text top 20 (both filtered by user), RRF merge (k=60), top 6
    - _Requirements: 6.1, 3.1_
  - [ ] 5.2 Not-found gate (no keyword hits and best similarity below threshold) that skips the LLM
    - _Requirements: 6.2_
  - [ ] 5.3 `lib/prompt.ts` strict prompt and citation parsing that keeps only valid `[n]`
    - _Requirements: 6.3, 6.4_
  - [ ] 5.4 `POST /chat` with `{ message, history }`, follow-up query uses previous question, rate limited
    - _Requirements: 6.4, 6.6, 6.7_
  - [ ] 5.5 Tests: RRF unit test, user B never retrieves user A's chunks, not-found without LLM call, citation parsing; deleted doc never retrieved
    - _Requirements: 3.2, 5.2_
  - [ ] 5.6 Web: chat panel (messages in memory), `[n]` chips that expand to snippet, document name and page
    - _Requirements: 6.5_
  - Demo: cited answer with clickable page citations; unrelated question gets the not-found reply

- [ ] 6. Summaries and suggested questions
  - [ ] 6.1 `summarize()` in `lib/gemini.ts`: JSON mode on first ~15k chars → `{ summary, questions[3] }`, stored on the document; failure doesn't block upload
    - _Requirements: 7.1, 7.2_
  - [ ] 6.2 Tests: summary stored with fake Gemini; upload succeeds when summary fails
  - [ ] 6.3 Web: expand a document to see summary; clicking a question sends it to chat
    - _Requirements: 7.3_
  - Demo: upload an unfamiliar PDF, read the summary, click a question, get a cited answer

- [ ] 7. Production hardening
  - [ ] 7.1 Clear errors for oversized/unsupported files and Gemini 429
    - _Requirements: 8.2, 8.3_
  - [ ] 7.2 Web: "waking up the server" message on slow first requests
    - _Requirements: 8.1_
  - [ ] 7.3 Check no document content is logged; strong `JWT_SECRET` from env
    - _Requirements: 3.3_
  - [ ] 7.4 Test with 3–4 real documents (long PDF with tables, DOCX, replaced version) and tune the similarity threshold
  - [ ] 7.5 Run the full test suite and a manual checklist on the deployed site
  - Demo: full flow on the deployed URL with a fresh account

- [ ] 8. Submission documents
  - [ ] 8.1 README: how to run (URL + local), how it works (diagram), decisions and trade-offs, what we didn't build and why, risks
    - _Requirements: 9.2, 9.4_
  - [ ] 8.2 AI setup section: `CLAUDE.md`, main prompts, one real case where the AI was wrong and how we caught it (keep notes in `AI_NOTES.md` while building)
    - _Requirements: 9.3_
  - [ ] 8.3 Demo video script: short demo, then defend "refuse rather than guess, with mandatory citations"
    - _Requirements: 9.5_
  - [ ] 8.4 Check commit history and that no secrets are in the repo
    - _Requirements: 9.1_
  - Demo: a reviewer can follow the README from start to finish
