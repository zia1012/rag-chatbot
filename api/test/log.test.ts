import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { log } from '../src/lib/log.js';

describe('log', () => {
  let lines: string[];

  beforeEach(() => {
    lines = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      lines.push(line);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes a timestamp, the event name, then the fields as key=value pairs', () => {
    log('chat.search', { chunks: 6, refused: false, note: 'two words' });

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\d{4}-\d{2}-\d{2}T\S+ chat\.search chunks=6 refused=false note="two words"$/);
  });

  it('leaves out fields that are undefined', () => {
    log('http', { status: 200, error: undefined });

    expect(lines[0]).toMatch(/ http status=200$/);
  });

  it('replaces the Gemini key with [key] wherever it appears', () => {
    const key = process.env.GEMINI_API_KEY as string;

    log('gemini.failed', { detail: `rejected key ${key}` });

    expect(lines[0]).toContain('[key]');
    expect(lines[0]).not.toContain(key);
  });

  it('cuts long text so one line stays readable', () => {
    log('gemini.failed', { detail: 'x'.repeat(1000) });

    expect(lines[0]).toContain(`${'x'.repeat(700)}..."`);
    expect(lines[0]).not.toContain('x'.repeat(701));
  });
});
