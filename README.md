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
2. The text is extracted page by page (PDF with unpdf, DOCX with mammoth). A scanned PDF has no text, so it is refused.
3. The text is split into chunks of about 1,000 characters with 200 characters of overlap. Splits fall between paragraphs where possible. A file that makes more than 100 chunks is refused.
4. Each chunk becomes a 768-number vector from `gemini-embedding-001`. The answer model also writes a short summary and three suggested questions. If that step fails, the document still saves.
5. The document, its chunks and its vectors are saved in one transaction. Uploading a file with the same name replaces the old version and adds 1 to its version number.

The original file is never stored.

**Asking a question**

1. The question is turned into a vector. A follow-up also searches with the question before it, so "and the deposit?" finds the right passage.
2. The app searches the user's chunks two ways: by meaning (vector similarity, top 20) and by words (Postgres full-text search, top 20). The two lists are merged with Reciprocal Rank Fusion, and the top 6 go to the model.
3. If no chunk shares a word with the question and the closest chunk is below a similarity of 0.5, the reply is "I couldn't find this in your documents." The answer model is not called. The 0.5 value has not been tested on real documents yet.
4. Otherwise, the answer model gets the numbered passages and must cite them as `[n]`. The API keeps only citations that match a passage. An answer with no valid citation becomes the not-found reply.
5. Each citation opens its passage, with the document name, version and page.

The chat route allows 30 questions per IP address every 10 minutes.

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
- **Full page loads on logout.** Next.js keeps the state of a page after you leave it. A full page load clears old form data.

## Not built, and why

- **OCR for scanned PDFs.** It needs an OCR service or a large library. Scanned files are refused with "no extractable text".
- **Table structure.** Tables are read as plain text, so an answer can mix up columns. The citation shows the original passage, so a reader can check it.
- **Saved chat history.** The brief does not ask for it, and stored conversations add privacy risk.
- **Sharing between users.** It would widen who can read a document.
- **Streaming answers.** Each answer arrives in one piece, which keeps the code simpler.
- **Account deletion.** Not in the brief. Documents can be deleted, but the account stays.
- **Files over 100 chunks.** The free embedding limit makes them impossible to index within one minute. Split the file first.

## Risks

- **Data use on the free tier.** Google may use what you upload and ask on the free tier to improve its products. Do not upload confidential documents to a free deployment.
- **Shared free quotas.** Everyone who uses the app shares the project's limits.
  - Embeddings: 100 texts a minute, 30,000 tokens a minute, and 1,000 requests a day. Each question embeds one text.
  - Each answer model: 15 requests a minute and 500 a day.
  - Daily limits reset at midnight Pacific time.

  When a limit runs out, uploads and questions fail with a clear message until it resets.
- **Cold starts.** The free API host sleeps when idle. The first load can take up to a minute, and the app shows a waking message.
- **Unverified cutoff.** The 0.5 similarity cutoff has not been tested on real documents. A paraphrase with no shared words can be refused, and an unrelated question can reach the model.
- **Prompt injection.** A document can contain instructions aimed at the model. Passages are marked as data, and the rules tell the model to ignore instructions inside them. That lowers the risk but does not remove it.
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
