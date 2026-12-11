import type { PageText } from './parse.js';

export interface Chunk {
  content: string;
  page: number | null;
  chunkIndex: number; // position in the whole document, starting at 0
}

const MAX_CHARS = 1000;
const OVERLAP_CHARS = 200;
// A unit this size plus a full overlap always fits in one chunk.
const MAX_UNIT_CHARS = MAX_CHARS - OVERLAP_CHARS - 1;

// Chunks each page separately, so a chunk never spans two pages and always carries the right page number.
export function chunkPages(pages: PageText[]): Chunk[] {
  const chunks: Chunk[] = [];
  for (const { page, text } of pages) {
    for (const content of chunkText(text)) {
      chunks.push({ content, page, chunkIndex: chunks.length });
    }
  }
  return chunks;
}

// Packs whole paragraphs into chunks of up to 1000 characters. Each new chunk opens with about 200 characters
// from the end of the previous one, so text near a boundary appears in full in at least one chunk.
export function chunkText(text: string): string[] {
  const units = text
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.replace(/\s+/g, ' ').trim())
    .filter((paragraph) => paragraph !== '')
    .flatMap(splitLongText);

  const chunks: string[] = [];
  let current = '';
  for (const unit of units) {
    if (current === '') {
      current = unit;
    } else if (current.length + 1 + unit.length <= MAX_CHARS) {
      current += ` ${unit}`;
    } else {
      chunks.push(current);
      const overlap = overlapOf(current);
      current = overlap === '' ? unit : `${overlap} ${unit}`;
    }
  }
  if (current !== '') chunks.push(current);
  return chunks;
}

// Cuts text longer than MAX_UNIT_CHARS at spaces, so no piece ends in the middle of a word.
function splitLongText(text: string): string[] {
  const pieces: string[] = [];
  let rest = text;
  while (rest.length > MAX_UNIT_CHARS) {
    let cut = rest.lastIndexOf(' ', MAX_UNIT_CHARS);
    if (cut <= 0) cut = MAX_UNIT_CHARS;
    pieces.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest !== '') pieces.push(rest);
  return pieces;
}

// The last OVERLAP_CHARS characters, starting after a space so that only whole words repeat.
function overlapOf(text: string): string {
  const tail = text.slice(-OVERLAP_CHARS);
  const space = tail.indexOf(' ');
  return space === -1 ? '' : tail.slice(space + 1);
}
