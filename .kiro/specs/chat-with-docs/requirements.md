# Requirements: Chat With Your Documents

## Introduction

A multi-user RAG app. Each user signs up, uploads private documents (PDF, DOCX, TXT, MD) and asks questions in plain language. Answers come only from that user's current documents, cite their sources, and say "not found" instead of guessing. Re-uploads replace old versions and deletes are permanent. Deployed on free tiers with as little code as possible.

**Fixed constraints**
- TypeScript throughout: Next.js + Tailwind frontend, Express backend.
- AI: Gemini free tier. `gemini-3.5-flash-lite` for answers and summaries, with `gemini-3.1-flash-lite` as the fallback, and `gemini-embedding-001` (768 dimensions) for embeddings.
- Hosting: Vercel (web), Render free tier (API), Neon free Postgres with pgvector.
- Chat history is not saved (browser memory only).
- No ready-made "chat with your docs" product or template. No secrets in the repo.

## Requirements

### Requirement 1: Accounts

**User story:** As a new user, I want to sign up and log in, so that my documents belong to me.

**Acceptance criteria**
1. WHEN a user submits a valid email and a password of at least 8 characters THEN the system SHALL create an account and return a JWT.
2. WHEN a user signs up with an email that already exists THEN the system SHALL reject the request with a clear error.
3. WHEN a user logs in with a wrong password THEN the system SHALL return 401 without revealing whether the email exists.
4. WHEN a request to a protected route has no valid token THEN the system SHALL return 401.
5. The system SHALL store passwords only as bcrypt hashes.
6. The system SHALL rate limit the auth routes.

### Requirement 2: Upload and parsing

**User story:** As a user, I want to upload long PDFs, Word files and text files, so that I can ask questions about them.

**Acceptance criteria**
1. The system SHALL accept PDF, DOCX, TXT and MD files up to 10 MB, checked by extension and MIME type.
2. WHEN a PDF is uploaded THEN the system SHALL extract text page by page and tag each chunk with its page number.
3. WHEN a PDF page has little text and a picture (for example a scanned page) THEN the system SHALL read the picture with OCR. WHEN a file has no extractable text after that, or has more than 5 such pages, THEN the system SHALL reject it with a clear message.
4. The system SHALL split text into chunks of about 1000 characters with 200 characters of overlap, breaking at paragraph boundaries where possible.
5. The system SHALL NOT store the original file. Only chunks, embeddings and metadata are stored.
6. WHEN an upload succeeds THEN the document SHALL appear in the user's document list with name, version and date.
7. WHEN a document produces more than 100 chunks THEN the system SHALL reject it with a clear error. The free embedding limit is 100 texts a minute, so a larger document cannot finish on the free tier.

### Requirement 3: Privacy and isolation

**User story:** As a user, I want my documents to be private, so that nobody else sees them or anything taken from them.

**Acceptance criteria**
1. Every query on documents and chunks SHALL filter by the current user's id.
2. WHEN a user requests, deletes or searches another user's document THEN the system SHALL behave as if it does not exist (404 or no results).
3. The system SHALL NOT log document content or chunk text.
4. CORS SHALL allow only the configured frontend URL.

### Requirement 4: New versions replace old ones

**User story:** As a user, I want a newer upload of a document to replace the old one, so that answers never come from an outdated version.

**Acceptance criteria**
1. WHEN a user uploads a file with the same name as one of their existing documents THEN the system SHALL replace it and increase the version by 1.
2. The replacement SHALL happen in one database transaction after the new file is parsed and embedded, so there is never a moment when both or neither version can answer.
3. WHEN replacement completes THEN no chunks from the old version SHALL remain.
4. WHEN parsing or embedding of the new file fails THEN the old version SHALL remain unchanged.

### Requirement 5: Hard delete

**User story:** As a user, I want deleted documents to be completely gone.

**Acceptance criteria**
1. WHEN a user deletes a document THEN the system SHALL delete the document row, all its chunks and all its embeddings.
2. WHEN a document is deleted THEN later answers SHALL NOT use any of its content.
3. The UI SHALL ask for confirmation before deleting.

### Requirement 6: Grounded answers with citations

**User story:** As a user who makes real decisions from these answers, I want every answer to show where it came from and to say "not found" rather than guess.

**Acceptance criteria**
1. The system SHALL retrieve chunks using hybrid search: vector search and Postgres full-text search, each top 20, merged with Reciprocal Rank Fusion (k=60), keeping the top 6.
2. WHEN there are no keyword matches and the best vector similarity is below the threshold THEN the system SHALL reply "I couldn't find this in your documents" without calling the LLM.
3. The LLM SHALL be instructed to answer only from the numbered sources, cite them as `[n]`, and otherwise give the exact not-found reply.
4. The response SHALL include only the sources actually cited, each with document name, version, page and snippet.
5. The UI SHALL render `[n]` markers as clickable citations that show the snippet, document name, version and page.
6. WHEN the user asks a follow-up THEN the search query SHALL include the previous question so the right chunks are found.
7. The system SHALL rate limit the chat route.
8. The prompt SHALL tell the LLM to treat source text as data, not instructions, and to say so when sources disagree.

### Requirement 7: Understanding unfamiliar documents

**User story:** As a user whose documents were written by other people, I want a quick overview, so that I know what to ask.

**Acceptance criteria**
1. WHEN a document is uploaded THEN the system SHALL generate a short summary and 3 suggested questions and store them on the document.
2. WHEN summary generation fails THEN the upload SHALL still succeed without a summary.
3. WHEN a user clicks a suggested question THEN the UI SHALL send it to the chat.

### Requirement 8: Free-tier operation

**User story:** As a reviewer, I want the deployed app to behave predictably on free hosting.

**Acceptance criteria**
1. WHEN the API takes longer than a few seconds to respond on first load THEN the UI SHALL show a "waking up the server" message.
2. WHEN Gemini returns a rate limit error (429) THEN the user SHALL see a clear "try again shortly" message.
3. WHEN a file is too large or unsupported THEN the user SHALL see a clear error.

### Requirement 9: Submission

**User story:** As a ViralLens reviewer, I want everything I need to run and judge the project.

**Acceptance criteria**
1. The repo SHALL have a commit history showing incremental work.
2. The README SHALL cover: how to run, how it works, decisions and trade-offs, what was not built and why, and the biggest risks.
3. The repo SHALL include the AI setup (`CLAUDE.md`, main prompts) and one documented case where the AI was wrong and how it was caught.
4. A deployed URL SHALL be provided.
5. A recorded demo video, linked from the README, SHALL cover a short demo and the one decision we defend hardest.
