import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { pool } from '../db.js';
import { chunkPages, type Chunk } from '../lib/chunk.js';
import { AppError } from '../lib/errors.js';
import { embed, summarize, type Summary } from '../lib/gemini.js';
import { log } from '../lib/log.js';
import { detectFileType, parseDocument, type FileType } from '../lib/parse.js';
import { requireAuth } from '../middleware/requireAuth.js';

const MAX_FILE_BYTES = 10 * 1024 * 1024;
// The free embedding limit is 100 texts a minute. A file of this many chunks is one request and fits in one minute's allowance.
const MAX_CHUNKS = 100;

// Files stay in memory. Nothing is written to disk, and only the chunks, vectors and summary are saved.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES, files: 1 },
});

interface DocumentRow {
  id: string;
  name: string;
  file_type: FileType;
  version: number;
  summary: string | null;
  suggested_questions: string[] | null;
  created_at: Date;
}

interface SavedDocument {
  document: DocumentRow;
  previousVersion: number | null;
}

export const documentsRouter = Router();

documentsRouter.use(requireAuth);

documentsRouter.get('/', async (req, res) => {
  const { rows } = await pool.query<DocumentRow>(
    `SELECT id, name, file_type, version, summary, suggested_questions, created_at
       FROM documents
      WHERE user_id = $1
      ORDER BY created_at DESC`,
    [req.userId],
  );
  res.json(rows.map(toDocumentJson));
});

documentsRouter.post('/', receiveFile, async (req, res) => {
  const started = Date.now();
  const file = req.file;
  if (!file) throw new AppError(400, 'Choose a file to upload.');

  const fileType = detectFileType(file.originalname, file.mimetype, file.buffer);
  const name = documentName(file.originalname);
  const pages = await parseDocument(file.buffer, fileType);
  const chunks = chunkPages(pages);
  log('upload.parsed', {
    file_type: fileType,
    bytes: file.size,
    pages: pages.length,
    chunks: chunks.length,
    ms: Date.now() - started,
  });
  if (chunks.length > MAX_CHUNKS) {
    throw new AppError(
      413,
      `This file splits into ${chunks.length} chunks. The limit is ${MAX_CHUNKS} per file, because the free AI plan allows ${MAX_CHUNKS} chunks a minute. Split it into smaller files.`,
    );
  }

  // Embedding and summarizing happen before the database is touched, so a failure here leaves the old version alone.
  const embedStarted = Date.now();
  const vectors = await embed(
    chunks.map((chunk) => chunk.content),
    'RETRIEVAL_DOCUMENT',
  );
  log('upload.embedded', { chunks: vectors.length, ms: Date.now() - embedStarted });

  const summary = await trySummarize(pages.map((page) => page.text).join('\n\n'));
  const saveStarted = Date.now();
  const { document, previousVersion } = await saveDocument(
    req.userId as string,
    name,
    fileType,
    chunks,
    vectors,
    summary,
  );
  log('upload.saved', {
    document: document.id,
    version: document.version,
    replaced: previousVersion !== null,
    ms: Date.now() - saveStarted,
    total_ms: Date.now() - started,
  });
  res.status(201).json({
    ...toDocumentJson(document),
    replaced: previousVersion !== null,
    previousVersion,
  });
});

documentsRouter.delete('/:id', async (req, res) => {
  // An id that is not a UUID cannot match any document, so it gets the same 404 as an unknown one.
  const id = z.uuid().safeParse(req.params.id);
  if (!id.success) throw new AppError(404, 'Document not found.');

  // The chunks are removed by ON DELETE CASCADE, so no other table needs cleaning up.
  const result = await pool.query('DELETE FROM documents WHERE id = $1 AND user_id = $2', [id.data, req.userId]);
  if (result.rowCount === 0) throw new AppError(404, 'Document not found.');
  res.status(204).end();
});

// The summary is extra. If the model call fails or its reply has the wrong shape, the document is saved without one.
// The log gets only the reason: an error code, or the message the user sees. Never the document text or the reply.
async function trySummarize(text: string): Promise<Summary | null> {
  const started = Date.now();
  try {
    const summary = await summarize(text);
    log('upload.summary', { status: 'ok', ms: Date.now() - started });
    return summary;
  } catch (err) {
    const { code, name } = (err ?? {}) as { code?: string; name?: string };
    const reason = err instanceof AppError ? err.message : (code ?? name ?? 'unknown error');
    log('upload.summary', { status: 'skipped', reason, ms: Date.now() - started });
    return null;
  }
}

// Reads the one "file" field. It runs after requireAuth, so anonymous requests are never parsed.
function receiveFile(req: Request, res: Response, next: NextFunction): void {
  upload.single('file')(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return next(new AppError(413, 'This file is larger than 10 MB.'));
    }
    next(new AppError(400, 'Send one file in the "file" field.'));
  });
}

// Browsers send UTF-8 file names, but multer reads the bytes as latin1, so "café" arrives as "cafÃ©".
// Reading the bytes as UTF-8 again fixes that. Names that are not valid UTF-8 keep their original form.
function documentName(originalName: string): string {
  let fixed = originalName;
  if (/^[\x00-\xFF]*$/.test(originalName)) {
    const decoded = Buffer.from(originalName, 'latin1').toString('utf8');
    if (!decoded.includes('\uFFFD')) fixed = decoded;
  }
  const name = fixed.split(/[\\/]/).pop()?.trim().slice(0, 200) ?? '';
  if (name === '') throw new AppError(400, 'The file needs a name.');
  return name;
}

// One transaction. The previous version (same user and name) is deleted, its chunks go with it through
// ON DELETE CASCADE, and the new version is inserted with its summary. Other requests see the old version until the
// commit, then the new one. They never see neither version or both.
async function saveDocument(
  userId: string,
  name: string,
  fileType: FileType,
  chunks: Chunk[],
  vectors: number[][],
  summary: Summary | null,
): Promise<SavedDocument> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Uploads of the same name by the same user queue up here, so they never collide on the unique name.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`${userId}:${name}`]);

    const previous = await client.query<{ version: number }>(
      'DELETE FROM documents WHERE user_id = $1 AND name = $2 RETURNING version',
      [userId, name],
    );
    const previousVersion = previous.rows[0]?.version ?? null;

    const { rows } = await client.query<DocumentRow>(
      `INSERT INTO documents (user_id, name, file_type, version, summary, suggested_questions)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       RETURNING id, name, file_type, version, summary, suggested_questions, created_at`,
      [
        userId,
        name,
        fileType,
        (previousVersion ?? 0) + 1,
        summary?.summary ?? null,
        summary ? JSON.stringify(summary.questions) : null,
      ],
    );
    const document = rows[0];

    await client.query(
      `INSERT INTO chunks (document_id, user_id, page, chunk_index, content, embedding)
       SELECT $1::uuid, $2::uuid, t.page, t.chunk_index, t.content, t.embedding::vector
         FROM unnest($3::int[], $4::int[], $5::text[], $6::text[])
              AS t(page, chunk_index, content, embedding)`,
      [
        document.id,
        userId,
        chunks.map((chunk) => chunk.page),
        chunks.map((chunk) => chunk.chunkIndex),
        chunks.map((chunk) => chunk.content),
        vectors.map((vector) => `[${vector.join(',')}]`),
      ],
    );
    await client.query('COMMIT');
    return { document, previousVersion };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

function toDocumentJson(row: DocumentRow) {
  return {
    id: row.id,
    name: row.name,
    fileType: row.file_type,
    version: row.version,
    summary: row.summary,
    suggestedQuestions: row.suggested_questions,
    createdAt: row.created_at,
  };
}
