import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AppError } from '../src/lib/errors.js';
import { detectFileType, parseDocument } from '../src/lib/parse.js';

const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));

async function expectAppError(promise: Promise<unknown>, status: number, message: RegExp): Promise<void> {
  const error = await promise.then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(AppError);
  expect((error as AppError).status).toBe(status);
  expect((error as AppError).message).toMatch(message);
}

describe('detectFileType', () => {
  it('accepts each supported type when name, MIME type and content agree', () => {
    expect(detectFileType('report.pdf', 'application/pdf', fixture('two-pages.pdf'))).toBe('pdf');
    expect(detectFileType('lease.docx', DOCX_TYPE, fixture('sample.docx'))).toBe('docx');
    expect(detectFileType('notes.txt', 'text/plain', fixture('notes.txt'))).toBe('txt');
    expect(detectFileType('README.MD', 'text/markdown', Buffer.from('# Title'))).toBe('md');
  });

  it('rejects an unsupported extension', () => {
    expect(() => detectFileType('setup.exe', 'application/octet-stream', Buffer.from('MZ'))).toThrow(
      /Unsupported file type/,
    );
  });

  it('rejects a MIME type that does not match the extension', () => {
    expect(() => detectFileType('report.pdf', 'image/png', fixture('two-pages.pdf'))).toThrow(/does not match/);
  });

  it('rejects content that is not really the claimed type', () => {
    expect(() => detectFileType('report.pdf', 'application/pdf', Buffer.from('just text'))).toThrow(
      /not a valid PDF/,
    );
    expect(() => detectFileType('lease.docx', DOCX_TYPE, Buffer.from('just text'))).toThrow(/not a valid DOCX/);
  });

  it('rejects binary data that is named like a text file', () => {
    expect(() => detectFileType('notes.txt', 'text/plain', Buffer.from([0x68, 0x00, 0x69]))).toThrow(/binary/);
  });
});

describe('parseDocument', () => {
  it('returns one entry per PDF page, numbered from 1', async () => {
    const pages = await parseDocument(fixture('two-pages.pdf'), 'pdf');

    expect(pages.map((page) => page.page)).toEqual([1, 2]);
    expect(pages[0].text).toContain('alpha');
    expect(pages[1].text).toContain('beta');
  });

  it('reads DOCX text without page numbers', async () => {
    const pages = await parseDocument(fixture('sample.docx'), 'docx');

    expect(pages).toHaveLength(1);
    expect(pages[0].page).toBeNull();
    expect(pages[0].text).toContain('twelve months');
  });

  it('reads plain text and drops a byte order mark', async () => {
    const pages = await parseDocument(Buffer.from('\uFEFFBudget approved.'), 'txt');

    expect(pages[0].text).toBe('Budget approved.');
  });

  it('rejects a file with no text, such as a scanned PDF', async () => {
    await expectAppError(parseDocument(Buffer.from('   \n  '), 'txt'), 422, /no extractable text/);
  });

  it('rejects a PDF with almost no selectable text, such as a scanned card', async () => {
    await expectAppError(parseDocument(fixture('scan-like.pdf'), 'pdf'), 422, /almost no selectable text/);
  });

  it('rejects a corrupt PDF with a readable message', async () => {
    await expectAppError(parseDocument(Buffer.from('%PDF-1.4 garbage'), 'pdf'), 422, /could not be read|no extractable text/);
  });
});
