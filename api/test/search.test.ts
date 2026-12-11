import { describe, expect, it } from 'vitest';
import { anyWordQuery, followUpQuery, isNotFound, rrfMerge, SIMILARITY_THRESHOLD } from '../src/lib/search.js';

const item = (id: string) => ({ id });

describe('rrfMerge', () => {
  it('ranks an item found by both methods above items found by only one', () => {
    // y is second in the vector list and first in the keyword list. x is first in the vector list only.
    const merged = rrfMerge([[item('x'), item('y')], [item('y'), item('z')]], 6);

    expect(merged.map((hit) => hit.id)).toEqual(['y', 'x', 'z']);
  });

  it('lists each chunk once and stops at the limit', () => {
    const vector = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(item);
    const text = ['h', 'g', 'f', 'e', 'd', 'c', 'b', 'a'].map(item);

    const merged = rrfMerge([vector, text], 6);

    expect(merged).toHaveLength(6);
    expect(new Set(merged.map((hit) => hit.id)).size).toBe(6);
  });
});

describe('isNotFound', () => {
  it('refuses when no chunk shares a word and the user has no chunks to compare', () => {
    expect(isNotFound(0, null)).toBe(true);
  });

  it('refuses when no chunk shares a word and the closest chunk is below the threshold', () => {
    expect(isNotFound(0, SIMILARITY_THRESHOLD - 0.01)).toBe(true);
  });

  it('does not refuse when the closest chunk reaches the threshold', () => {
    expect(isNotFound(0, SIMILARITY_THRESHOLD)).toBe(false);
  });

  it('never refuses when a chunk shares a word, however weak the match in meaning', () => {
    expect(isNotFound(1, 0)).toBe(false);
  });
});

describe('anyWordQuery', () => {
  it('joins the words of a question with OR, so one shared word is enough', () => {
    expect(anyWordQuery('Who pays the rent, and when?')).toBe('who | pays | the | rent | and | when');
  });
  it('has no query when the question has no words', () => {
    expect(anyWordQuery('?! ...')).toBeNull();
  });
});

describe('followUpQuery', () => {
  it('searches the question alone when there is no earlier question', () => {
    expect(followUpQuery('When is rent due?', [])).toBe('When is rent due?');
  });

  it('adds the latest earlier question to a follow-up and skips assistant replies', () => {
    const history = [
      { role: 'user' as const, content: 'Tell me about the lease' },
      { role: 'assistant' as const, content: 'It covers rent.' },
      { role: 'user' as const, content: 'What about rent?' },
    ];

    expect(followUpQuery('And the deposit?', history)).toBe('What about rent? And the deposit?');
  });
});
