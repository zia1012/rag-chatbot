import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../src/lib/errors.js';
import { detectFileType, parseDocument } from '../src/lib/parse.js';

// Tesseract is replaced, so these tests need no language data and no network. Pages are still rendered for real.
const { recognize, terminate, setParameters, createWorker } = vi.hoisted(() => {
  const recognize = vi.fn();
  const terminate = vi.fn(async () => undefined);
  const setParameters = vi.fn(async () => undefined);
  const createWorker = vi.fn(async (..._args: unknown[]) => ({ recognize, terminate, setParameters }));
  return { recognize, terminate, setParameters, createWorker };
});

vi.mock('tesseract.js', () => ({ createWorker, PSM: { AUTO: '3', SPARSE_TEXT: '11' } }));

beforeEach(() => {
  recognize.mockReset();
  recognize.mockResolvedValue({ data: { text: 'Name: Ada Lovelace', confidence: 95 } });
  setParameters.mockClear();
  createWorker.mockClear();
  terminate.mockClear();
});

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

  it('does not run OCR on pages that already have text', async () => {
    await parseDocument(fixture('two-pages.pdf'), 'pdf');

    expect(recognize).not.toHaveBeenCalled();
  });

  it('reads a scanned page with OCR, sending it the page picture as a PNG', async () => {
    const pages = await parseDocument(fixture('scan-image.pdf'), 'pdf');

    expect(pages.map((page) => page.text)).toEqual(['Name: Ada Lovelace']);
    expect(createWorker).toHaveBeenCalledWith('eng', 1, expect.objectContaining({ cacheMethod: 'none' }));
    const picture = recognize.mock.calls[0][0] as Buffer;
    expect(picture.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47])); // PNG signature
    expect(terminate).toHaveBeenCalledTimes(1);
  });

  it('reads a confident scan once, as paragraphs', async () => {
    await parseDocument(fixture('scan-image.pdf'), 'pdf');

    expect(recognize).toHaveBeenCalledTimes(1);
    expect(setParameters).toHaveBeenCalledWith({ tessedit_pageseg_mode: '3' });
  });

  it('reads a low-confidence scan again as sparse text and keeps both readings', async () => {
    recognize
      .mockResolvedValueOnce({ data: { text: 'Name', confidence: 50 } })
      .mockResolvedValueOnce({ data: { text: 'ADA LOVELACE', confidence: 55 } });

    const pages = await parseDocument(fixture('scan-image.pdf'), 'pdf');

    expect(recognize).toHaveBeenCalledTimes(2);
    expect(setParameters).toHaveBeenLastCalledWith({ tessedit_pageseg_mode: '11' });
    expect(pages[0].text).toContain('Name');
    expect(pages[0].text).toContain('ADA LOVELACE');
  });

  it('keeps a short PDF with no picture as it is, without OCR', async () => {
    const pages = await parseDocument(fixture('scan-like.pdf'), 'pdf');

    expect(pages[0].text).toContain('Scanned page.');
    expect(recognize).not.toHaveBeenCalled();
  });

  it('refuses a PDF with more than 5 scanned pages before running OCR', async () => {
    await expectAppError(parseDocument(fixture('scan-many.pdf'), 'pdf'), 422, /reads up to 5 scanned pages/);

    expect(createWorker).not.toHaveBeenCalled();
  });

  it('refuses a scan that OCR reads as empty', async () => {
    recognize.mockResolvedValue({ data: { text: '   ', confidence: 0 } });

    await expectAppError(parseDocument(fixture('scan-image.pdf'), 'pdf'), 422, /no extractable text/);
  });

  it('says so when OCR fails, and still releases the worker', async () => {
    recognize.mockRejectedValue(new Error('engine failed'));

    await expectAppError(parseDocument(fixture('scan-image.pdf'), 'pdf'), 422, /scanned pages could not be read/);
    expect(terminate).toHaveBeenCalledTimes(1);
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

  it('rejects a file with no text', async () => {
    await expectAppError(parseDocument(Buffer.from('   \n  '), 'txt'), 422, /no extractable text/);
  });

  it('rejects a corrupt PDF with a readable message', async () => {
    await expectAppError(parseDocument(Buffer.from('%PDF-1.4 garbage'), 'pdf'), 422, /could not be read|no extractable text/);
  });
});
