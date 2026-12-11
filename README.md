# Chat With Your Documents

Upload PDF, Word, text or Markdown files, then ask questions about them in plain language. Answers come only from your own documents, with citations to the passages they came from. When the documents do not answer a question, the app says so instead of guessing.

- **Live app:** not deployed yet. The link goes here after deployment.
- **Demo video:** to be added after recording. The script is in [`docs/demo-script.md`](docs/demo-script.md).
- **Spec:** [`.kiro/specs/chat-with-docs/`](.kiro/specs/chat-with-docs/) holds the requirements, the design and the task list.

## Run it locally

You need Node 22 or newer, Docker (for Postgres with pgvector), and a Google AI Studio API key from [aistudio.google.com/api-keys](https://aistudio.google.com/api-keys).

**1. Start the database.** From the repo root:

```bash
docker compose up -d db
```

This starts Postgres 17 with pgvector on port 5433. The first start also creates a `chatbot_test` database for the tests.

**2. Configure the API.** Copy `api/.env.example` to `api/.env`. Set `GEMINI_API_KEY` to your key, and set `JWT_SECRET` to at least 32 random bytes:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

The API refuses to start, and names the problem, if a required setting is missing or malformed.

**3. Start the API.**

```bash
cd api
npm install
npm run dev
```

Check it at http://localhost:4000/health. It should return `{"api":"ok","db":"ok"}`.

**4. Start the web app** in a second terminal:

```bash
cd web
cp .env.example .env.local
npm install
npm run dev
```

Open http://localhost:3000, create an account, and upload a document. On Windows, use `copy` instead of `cp`.

**Tests and checks**

- `cd api && npm test` runs the API tests. They use `DATABASE_URL_TEST` and replace the Gemini calls with fakes, so they need no network.
- `cd api && npm run build` and `cd web && npm run lint && npm run build` check the code.

### Settings

| Variable | Where | Needed | What it does |
|---|---|---|---|
| `DATABASE_URL` | api | yes | Postgres connection string |
| `DATABASE_URL_TEST` | api | for tests | Throwaway database that the tests wipe |
| `GEMINI_API_KEY` | api | yes | Google AI Studio key |
| `JWT_SECRET` | api | yes | Signs login tokens. At least 32 bytes |
| `WEB_ORIGIN` | api | yes | Web address allowed by CORS. No path or trailing slash |
| `PORT` | api | no | Default 4000 |
| `GEMINI_ANSWER_MODEL`, `GEMINI_FALLBACK_MODEL` | api | no | Answer model, and the model used when it is busy or out of quota |
| `GEMINI_TIMEOUT_MS` | api | no | Longest wait for one Gemini call. Default 30000 |
| `NEXT_PUBLIC_API_URL` | web | yes | Address of the API. Set at build time |

## How it works

```mermaid
flowchart LR
  U["Browser (Next.js)"] -->|"bearer token"| A["Express API"]
  A -->|"upload: parse in memory"| C["Chunks of about 1,000 characters"]
  C -->|"embed"| E["Gemini embedding model"]
  C -->|"summary and 3 questions"| M["Gemini answer model"]
  E --> D[("Postgres and pgvector")]
  A -->|"question"| S["Vector and keyword search"]
  S --> D
  S -->|"no match"| R["Not-found reply, no answer model call"]
  S -->|"matches"| M
  M -->|"answer with [n] citations"| U
```

**Uploading a file**

1. The file is checked by extension, MIME type and content. A PDF must start with `%PDF-`, and a DOCX must be a zip file. The limit is 10 MB.
2. The text is extracted page by page (PDF with unpdf, DOCX with mammoth). A page with little text and a picture is a scan. Its picture is read with OCR (Tesseract, English) on this server.
3. The text is split into chunks of about 1,000 characters with 200 characters of overlap. Splits fall between paragraphs where possible. A file that makes more than 100 chunks is refused.
4. Each chunk becomes a 768-number vector from `gemini-embedding-001`. The answer model also writes a short summary and three suggested questions. If that step fails, the document still saves.
5. The document, its chunks and its vectors are saved in one transaction. Uploading a file with the same name replaces the old version and adds 1 to its version number.

The original file is never stored.

**Asking a question**

1. The question is turned into a vector. A follow-up also searches with the question before it, so "and the deposit?" finds the right passage.
2. The app searches the user's chunks two ways: by meaning (vector similarity, top 20) and by words (Postgres full-text search, top 20). The two lists are merged with Reciprocal Rank Fusion, and the top 6 go to the model.
3. If no chunk shares a word with the question and the closest chunk is below a similarity of 0.56, the reply is "I couldn't find this in your documents." The answer model is not called. The 0.56 value comes from a small test, described under [Risks](#risks).
4. Otherwise, the answer model gets the numbered passages and must cite them as `[n]`. The API keeps only citations that match a passage. An answer with no valid citation becomes the not-found reply.
5. Each citation opens its passage, with the document name, version and page.

The chat route allows 30 questions per IP address every 10 minutes.

## Limits

The first two tables show the limits the app enforces. The third table shows the free quotas it depends on. Everyone who uses the project shares those quotas.

**Documents**

| Limit | Value | Notes |
|---|---|---|
| File size | 10 MB | Larger files are refused. |
| Chunks per file | 100 | Each chunk is about 1,000 characters. Larger files are refused. |
| Text per file, TXT, MD and DOCX | About 50,000 to 80,000 characters | Depends on paragraph length. |
| Pages per PDF | About 25 typical pages | Each page is split on its own. A page of about 3,000 characters makes four chunks. A page with little text still makes one. |
| Scanned pages per PDF | Up to 5 | A page with little text and a picture is read with OCR, in English. Each page takes a few seconds. More than 5 are refused. |
| Text read for the summary | First 15,000 characters | The summary and the suggested questions cover only the start. |
| Documents per user | No cap | In practice, the storage and the daily embedding quota limit the count. |

**Questions**

| Limit | Value | Notes |
|---|---|---|
| Questions per IP address | 30 every 10 minutes | Failed requests count too. |
| Length of a question | 1,000 characters | |
| Passages sent to the model | 6 per question | The best matches from the search. |
| Earlier messages sent with a question | The last 6 | Each up to 4,000 characters. |

**Free quotas for the project**

| Quota | Limit | What uses it |
|---|---|---|
| Embedding texts per day | 1,000 | Each chunk, and each question. A question embeds once even when nothing matches. |
| Embedding texts per minute | 100 | The same, per minute. |
| Embedding tokens per minute | 30,000 | Chunk text. A table-heavy file may go over this. Not tested yet. |
| Answer requests per day | 500 per model | Each answer that reaches the model, and each upload summary. About 1,000 with the fallback model. |
| Answer requests per minute | 15 per model | The same, per minute. About 30 with the fallback model. |
| Storage | 1 GB of Postgres storage | Neon free plan. Writes are blocked when it is full. |

What this means in practice:

- If nobody asks questions, the project takes about 10 full-size documents a day (100 chunks each).
- If nobody uploads, it answers about 1,000 questions a day. Each full upload uses 100 of the day's 1,000 embedding texts, so ten uploads leave no room for questions.
- The answer models allow about 30 answers a minute together. That is the tightest per-minute limit.
- Storage holds roughly 800 to 1,000 full-size documents. A chunk takes about 10 to 13 KB including its index. This is an estimate from a small local database.
- Daily quotas reset at midnight Pacific time. When a quota runs out, uploads and questions fail with a clear message until it resets.

Billing on the Google project raises these quotas. The app is built for the free tier.

## Decisions and trade-offs

- **The original file is not stored.** Only chunks and vectors are kept, so deleting a document is a single statement. The cost: nobody can download the original again.
- **Hybrid search.** Vectors find paraphrases. Full-text search finds exact clause numbers, codes and names, which vectors often miss. Both searches filter by user id.
- **Refuse rather than guess, with a citation on every answer.** A wrong answer in a real decision costs more than no answer, and a reader can check each citation against its passage. When nothing matches, the answer model is not called.
- **Bearer token in localStorage, not cookies.** The web app and the API run on different domains, and cookies would need extra setup across them. The cost: a cross-site scripting bug could read the token, which is valid for seven days.
- **Same name, same document.** Names match exactly, including case, within one user's files. "Report.pdf" and "report.pdf" are two documents.
- **One summary per upload.** The summary and three suggested questions help people decide what to ask. The summary costs one model call. If it fails, the upload still succeeds.
- **No saved chat history.** The browser keeps the conversation, and each question sends the last six messages. Reloading the page clears it.
- **100 chunks per file.** The free embedding limit is 100 texts a minute, so one upload must fit in one request and one minute. A bigger file is refused with the reason, and the user splits it.
- **Two answer models.** `gemini-3.5-flash-lite` answers first. `gemini-3.1-flash-lite` answers when the first is busy, out of quota, or too slow.
- **Signup says when an email is taken.** The brief asks for a clear error, so signup returns 409 for a registered email. Login returns the same 401 for an unknown email and a wrong password. Signup and login allow 20 attempts per IP address every 15 minutes.
- **OCR on our server.** Scanned pages are read with Tesseract on this server, so the picture never goes to another service. The text it finds then goes to Gemini, as all text does.
- **Full page loads on logout.** Next.js keeps the state of a page after you leave it. A full page load clears old form data.

## Not built, and why

- **Other languages in OCR.** OCR reads English only. Other languages need their own data package and a check on real files.
- **Table structure.** Tables are read as plain text, so an answer can mix up columns. The citation shows the original passage, so a reader can check it.
- **Saved chat history.** The brief does not ask for it, and stored conversations add privacy risk.
- **Sharing between users.** It would widen who can read a document.
- **Streaming answers.** Each answer arrives in one piece, which keeps the code simpler.
- **Account deletion.** Not in the brief. Documents can be deleted, but the account stays.
- **Files over 100 chunks.** The free embedding limit makes them impossible to index within one minute. Split the file first.

## Risks

- **Data use on the free tier.** Google may use what you upload and ask on the free tier to improve its products. Do not upload confidential documents to a free deployment.
- **Shared free quotas.** Everyone who uses the app shares the project's free quotas, listed under [Limits](#limits). When a quota runs out, uploads and questions fail with a clear message until it resets.
- **Cold starts.** The free API host sleeps when idle. The first load can take up to a minute, and the app shows a waking message.
- **Cutoff tuned on a small sample.** The 0.56 similarity cutoff was measured on 2 documents (a 12-page fictional court pleading and a short lease DOCX) and 43 questions. Questions answered by the documents that shared no word with them scored 0.592 to 0.701. Unrelated general questions scored 0.461 to 0.534, so 0.56 refuses all 18 of them, where the old 0.5 let 8 through. Other documents may score differently. Two gaps remain. A legal question the documents do not answer scored 0.601 and passes. A question that shares any word with a document skips the cutoff: "science fiction" matches the word "FICTIONAL" in the pleading's page headers. In both cases the answer model must still cite a passage, or the reply is the not-found message.
- **Prompt injection.** A document can contain instructions aimed at the model. Passages are marked as data, and the rules tell the model to ignore instructions inside them. That lowers the risk but does not remove it.
- **OCR mistakes.** OCR reads printed English well, but photos, glare and handwriting can produce wrong words. Check the citation before relying on an answer.
- **Token in localStorage.** A cross-site scripting bug would expose the login token.
- **Dense tables.** A table-heavy file of 100 chunks may exceed the embedding limit of 30,000 tokens a minute. This has not been tested yet.
- **Speed.** In our tests, answers from `gemini-3.5-flash-lite` took about one second and summaries about four. When a model is busy, one call can take 30 seconds before it fails. One upload took 35 seconds when both models were busy.

## AI setup

- **`CLAUDE.md`** holds the rules the coding assistant follows in this repo: the stack, the model names, the rules that must always hold (such as filtering every query by user id), and how to work.
- **`.kiro/specs/chat-with-docs/`** holds the requirements, the design and the task list. The build followed the tasks in order, with one commit per task.
- **Main prompts** are in `api/src/lib/prompt.ts`. `SYSTEM_PROMPT` tells the model to answer only from numbered passages, to cite them as `[n]`, to reply with the exact not-found sentence when the passages do not answer, and to treat passage text as data. `SUMMARY_RULES` asks for a short summary and three questions as JSON.
- **A case where the AI was wrong** is in [`AI_NOTES.md`](AI_NOTES.md), dated 2026-12-11. The answer model was chosen from a pricing page without checking its free limits. The free tier allows 20 requests a day, and a short test session used them up. The backend logs showed Google's "limit: 20 ... per day" message, and AI Studio's rate-limit page showed 22 requests against that limit. The fix switched the answer model to `gemini-3.5-flash-lite` with a fallback, and stopped retries on daily-quota errors.

## Deployment

Not deployed yet. This section will list the Render settings for the API (root directory `api`, build `npm ci && npm run build`, start `npm start`, health check `/health`), the Vercel settings for the web app (root directory `web`), and the live link.

## Project layout

- `api/`: Express API with routes, Gemini calls, file parsers, search and tests.
- `web/`: Next.js app with the login page, the document list and the chat.
- `docker-compose.yml`: local Postgres with pgvector.
- `docker/initdb/`: creates the test database on first start.
- `docs/demo-script.md`: the demo video script.
- `.kiro/specs/chat-with-docs/`: requirements, design and tasks.
- `AI_NOTES.md`, `CLAUDE.md`: AI rules and a record of AI mistakes.
