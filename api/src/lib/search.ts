import { pool } from '../db.js';
import { embed } from './gemini.js';
import type { Turn } from './prompt.js';

// A question is refused without calling the model when no chunk shares a word with it and the closest chunk is
// not similar enough. 0.56 was measured with gemini-embedding-001 on 2 documents and 43 questions: questions answered
// by the documents scored 0.592 or more, unrelated general questions 0.534 or less. Recheck with more documents.
export const SIMILARITY_THRESHOLD = 0.56;

const CANDIDATES = 20; // results taken from each search method before merging
const RESULTS = 6; // chunks sent to the model
const RRF_K = 60;

export interface SearchHit {
  id: string;
  page: number | null;
  content: string;
  docName: string;
  version: number;
}

export interface SearchResult {
  hits: SearchHit[];
  keywordHits: number; // chunks that share a word with the question
  bestSimilarity: number | null; // cosine similarity of the closest chunk, or null when the user has no chunks
}

interface VectorHit extends SearchHit {
  distance: number;
}

// Reciprocal Rank Fusion. Each list adds 1 / (k + rank) to an item's score, so items near the top of several lists win.
export function rrfMerge<T extends { id: string }>(lists: readonly (readonly T[])[], limit: number): T[] {
  const scores = new Map<string, { item: T; score: number }>();
  for (const list of lists) {
    list.forEach((item, index) => {
      const entry = scores.get(item.id) ?? { item, score: 0 };
      entry.score += 1 / (RRF_K + index + 1);
      scores.set(item.id, entry);
    });
  }
  return [...scores.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.item);
}

// True when no chunk shares a word with the question and the closest chunk is not similar enough.
export function isNotFound(keywordHits: number, bestSimilarity: number | null): boolean {
  return keywordHits === 0 && (bestSimilarity === null || bestSimilarity < SIMILARITY_THRESHOLD);
}

// A follow-up such as "and the deposit?" means little on its own, so it is searched together with the question before it.
export function followUpQuery(message: string, history: readonly Turn[]): string {
  const previous = [...history].reverse().find((turn) => turn.role === 'user');
  return previous ? `${previous.content} ${message}` : message;
}

const VECTOR_SQL = `
  SELECT c.id, c.page, c.content, d.name AS "docName", d.version,
         c.embedding <=> $1::vector AS distance
    FROM chunks c
    JOIN documents d ON d.id = c.document_id
   WHERE c.user_id = $2
   ORDER BY c.embedding <=> $1::vector
   LIMIT ${CANDIDATES}`;

const TEXT_SQL = `
  SELECT c.id, c.page, c.content, d.name AS "docName", d.version
    FROM chunks c
    JOIN documents d ON d.id = c.document_id
   WHERE c.user_id = $2 AND c.tsv @@ to_tsquery('english', $1)
   ORDER BY ts_rank(c.tsv, to_tsquery('english', $1)) DESC
   LIMIT ${CANDIDATES}`;

// Each word of the question counts on its own, joined with OR, so a chunk matches when it has any of them. Words that
// are stop words, such as "the", are dropped by the database. websearch_to_tsquery would join the words with AND,
// so a chunk would need every word, and a natural question almost never matches that way.
export function anyWordQuery(question: string): string | null {
  const words = question.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word !== '');
  return words.length > 0 ? words.join(' | ') : null;
}

// Vector search and keyword search, both limited to the user, merged with RRF. Costs one embedding call.
export async function hybridSearch(userId: string, query: string): Promise<SearchResult> {
  const [queryVector] = await embed([query], 'RETRIEVAL_QUERY');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // The HNSW index is approximate, and a user filter can make it stop before it finds this user's chunks.
    // Iterative scan keeps reading the index until it has enough matches.
    await client.query("SET LOCAL hnsw.iterative_scan = 'strict_order'");
    const vector = await client.query<VectorHit>(VECTOR_SQL, [`[${queryVector.join(',')}]`, userId]);
    const keywords = anyWordQuery(query);
    const text =
      keywords === null ? { rows: [] as SearchHit[] } : await client.query<SearchHit>(TEXT_SQL, [keywords, userId]);
    await client.query('COMMIT');

    return {
      hits: rrfMerge([vector.rows, text.rows], RESULTS),
      keywordHits: text.rows.length,
      bestSimilarity: vector.rows.length > 0 ? 1 - vector.rows[0].distance : null,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
