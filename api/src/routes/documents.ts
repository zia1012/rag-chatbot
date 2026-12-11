import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { pool } from '../db.js';
import { chunkPages, type Chunk } from '../lib/chunk.js';
import { AppError } from '../lib/errors.js';
import { embed } from '../lib/gemini.js';
import { detectFileType, parseDocument, type FileType } from '../lib/parse.js';
import { requireAuth } from '../middleware/requireAuth.js';

const MAX_FILE_BYTES = 10 * 1024 * 1024;
// Caps how much of the free embedding quota one upload can use.
const MAX_CHUNKS = 1000;

// Files stay in memory. Nothing is written to disk, and only the chunks and vectors are saved.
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
  const file = req.file;
  if (!file) throw new AppError(400, 'Choose a file to upload.');

  const fileType = detectFileType(file.originalname, file.mimetype, file.buffer);
  const name = documentName(file.originalname);
  const chunks = chunkPages(await parseDocument(file.buffer, fileType));
  if (chunks.length > MAX_CHUNKS) {
    throw new AppError(
      413,
      `This file splits into ${chunks.length} chunks. The limit is ${MAX_CHUNKS}. Split it into smaller files.`,
    );
  }

  const vectors = await embed(
    chunks.map((chunk) => chunk.content),
    'RETRIEVAL_DOCUMENT',
  );
  const row = await saveDocument(req.userId as string, name, fileType, chunks, vectors);
  res.status(201).json(toDocumentJson(row));
});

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

// One transaction: the document row and all its chunks are saved together, or not at all.
async function saveDocument(
  userId: string,
  name: string,
  fileType: FileType,
  chunks: Chunk[],
  vectors: number[][],
): Promise<DocumentRow> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<DocumentRow>(
      `INSERT INTO documents (user_id, name, file_type, version)
       VALUES ($1, $2, $3, 1)
       RETURNING id, name, file_type, version, summary, suggested_questions, created_at`,
      [userId, name, fileType],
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
    return document;
  } catch (err) {
    await client.query('ROLLBACK');
    if ((err as { code?: string }).code === '23505') {
      throw new AppError(409, `You already have a document named "${name}".`);
    }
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
