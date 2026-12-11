import { describe, expect, it } from 'vitest';
import { chunkPages, chunkText } from '../src/lib/chunk.js';

// Fixed-width tokens such as "word0001 word0002", so chunk boundaries are easy to check.
const words = (count: number) =>
  Array.from({ length: count }, (_, i) => `word${String(i + 1).padStart(4, '0')}`).join(' ');

describe('chunkText', () => {
  it('keeps short text in one chunk', () => {
    expect(chunkText('A short note.')).toEqual(['A short note.']);
  });

  it('returns no chunks for blank text', () => {
    expect(chunkText('  \n\n  ')).toEqual([]);
  });

  it('keeps paragraphs whole when they fit together', () => {
    const chunks = chunkText(`${'a'.repeat(300)}\n\n${'b'.repeat(300)}`);

    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toContain('a'.repeat(300));
    expect(chunks[0]).toContain('b'.repeat(300));
  });

  it('starts a new chunk instead of splitting a paragraph that does not fit', () => {
    const [a, b, c] = ['A', 'B', 'C'].map((letter) => letter.repeat(400));
    const chunks = chunkText([a, b, c].join('\n\n'));

    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toContain(b);
    expect(chunks[1]).toContain(c);
  });

  it('never makes a chunk longer than 1000 characters', () => {
    const chunks = chunkText(words(3000));

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(1000);
    }
  });

  it('repeats about 200 characters at the start of each new chunk', () => {
    const chunks = chunkText(words(3000));

    for (let i = 0; i + 1 < chunks.length; i++) {
      // The first 150 characters of the next chunk are copied from the end of this one.
      expect(chunks[i]).toContain(chunks[i + 1].slice(0, 150));
    }
  });

  it('breaks long text only at spaces, so every chunk ends on a whole word', () => {
    for (const chunk of chunkText(words(3000))) {
      expect(chunk).toMatch(/word\d{4}$/);
    }
  });
});

describe('chunkPages', () => {
  it('keeps each chunk on its page and numbers chunks across the whole document', () => {
    const chunks = chunkPages([
      { page: 1, text: 'First page text.' },
      { page: 2, text: 'Second page text.' },
    ]);

    expect(chunks).toEqual([
      { content: 'First page text.', page: 1, chunkIndex: 0 },
      { content: 'Second page text.', page: 2, chunkIndex: 1 },
    ]);
  });

  it('keeps page null for files without pages', () => {
    expect(chunkPages([{ page: null, text: 'Plain text.' }])[0].page).toBeNull();
  });
});
