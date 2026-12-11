import path from 'node:path';
import mammoth from 'mammoth';
import { extractText, getDocumentProxy, inspectPages } from 'unpdf';
import type { PDFDocumentProxy } from 'unpdf/pdfjs';
import { AppError } from './errors.js';
import { ocrPages } from './ocr.js';

export type FileType = 'pdf' | 'docx' | 'txt' | 'md';

export interface PageText {
  // PDF pages are numbered from 1. DOCX, TXT and MD files have no pages, so their text has page null.
  page: number | null;
  text: string;
}

const FILE_TYPES: readonly string[] = ['pdf', 'docx', 'txt', 'md'];

// Browsers send an empty type or application/octet-stream when they do not know the file type.
const GENERIC_MIME = 'application/octet-stream';

const ALLOWED_MIME: Record<FileType, readonly string[]> = {
  pdf: ['application/pdf', GENERIC_MIME],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', GENERIC_MIME],
  txt: ['text/plain', GENERIC_MIME, ''],
  md: ['text/markdown', 'text/x-markdown', 'text/plain', GENERIC_MIME, ''],
};

const PDF_SIGNATURE = Buffer.from('%PDF-');
// DOCX is a zip archive, so it starts with the zip signature PK\x03\x04.
const ZIP_SIGNATURE = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

// A PDF page with fewer characters than this, and a picture on it, is a scan. Scanned pages are read with OCR.
const SCANNED_PAGE_CHARS = 50;
// OCR takes a few seconds a page, so one file may have at most this many scanned pages.
const MAX_SCANNED_PAGES = 5;

function isFileType(extension: string): extension is FileType {
  return FILE_TYPES.includes(extension);
}

// Works out the file type from the name, the MIME type and the first bytes. Throws if they disagree.
export function detectFileType(name: string, mimeType: string, content: Buffer): FileType {
  const extension = path.extname(name).slice(1).toLowerCase();
  if (!isFileType(extension)) {
    throw new AppError(415, 'Unsupported file type. Upload a PDF, DOCX, TXT or MD file.');
  }
  if (!ALLOWED_MIME[extension].includes(mimeType)) {
    throw new AppError(415, `The file type does not match the .${extension} extension.`);
  }
  if (extension === 'pdf' && !content.subarray(0, PDF_SIGNATURE.length).equals(PDF_SIGNATURE)) {
    throw new AppError(415, 'This file is not a valid PDF.');
  }
  if (extension === 'docx' && !content.subarray(0, ZIP_SIGNATURE.length).equals(ZIP_SIGNATURE)) {
    throw new AppError(415, 'This file is not a valid DOCX.');
  }
  if ((extension === 'txt' || extension === 'md') && content.includes(0)) {
    throw new AppError(415, 'This file looks like binary data, not text.');
  }
  return extension;
}

// Returns the text of each page. Throws AppError when the file cannot be read or has no text at all.
export async function parseDocument(content: Buffer, fileType: FileType): Promise<PageText[]> {
  const pages = await readPages(content, fileType);
  if (pages.every((page) => page.text.trim() === '')) {
    throw new AppError(422, 'This file has no extractable text.');
  }
  return pages;
}

async function readPages(content: Buffer, fileType: FileType): Promise<PageText[]> {
  if (fileType === 'pdf') return readPdf(content);
  try {
    if (fileType === 'docx') {
      const { value } = await mammoth.extractRawText({ buffer: content });
      return [{ page: null, text: value }];
    }
    return [{ page: null, text: content.toString('utf8').replace(/^\uFEFF/, '') }];
  } catch {
    throw unreadable();
  }
}

// Reads the text of each page. A page with little text and a picture on it is a scan, so its picture is read with OCR.
async function readPdf(content: Buffer): Promise<PageText[]> {
  let pdf: PDFDocumentProxy;
  let pages: PageText[];
  let inspected: { imageCount: number }[];
  try {
    pdf = await getDocumentProxy(new Uint8Array(content));
    const { text } = await extractText(pdf, { mergePages: false });
    pages = text.map((pageText, index) => ({ page: index + 1, text: pageText }));
    inspected = (await inspectPages(pdf)).pages;
  } catch {
    throw unreadable();
  }

  // Pages are numbered from 1, so the page at index i is page i + 1.
  const scanned: number[] = [];
  pages.forEach((page, index) => {
    if (page.text.trim().length < SCANNED_PAGE_CHARS && (inspected[index]?.imageCount ?? 0) > 0) {
      scanned.push(index + 1);
    }
  });
  if (scanned.length > MAX_SCANNED_PAGES) {
    throw new AppError(
      422,
      `This PDF has ${scanned.length} scanned pages. The app reads up to ${MAX_SCANNED_PAGES} scanned pages per file. Split the file, or upload a PDF whose text you can select.`,
    );
  }
  if (scanned.length > 0) {
    const read = await readScans(pdf, scanned);
    pages.forEach((page, index) => {
      page.text = read.get(index + 1) ?? page.text;
    });
  }
  return pages;
}

async function readScans(pdf: PDFDocumentProxy, pageNumbers: number[]): Promise<Map<number, string>> {
  try {
    return await ocrPages(pdf, pageNumbers);
  } catch {
    throw new AppError(
      422,
      'The scanned pages could not be read. Try a clearer scan, or a PDF whose text you can select.',
    );
  }
}

function unreadable(): AppError {
  return new AppError(422, 'This file could not be read. It may be corrupt or password-protected.');
}
