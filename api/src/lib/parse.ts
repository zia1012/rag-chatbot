import path from 'node:path';
import mammoth from 'mammoth';
import { extractText, getDocumentProxy } from 'unpdf';
import { AppError } from './errors.js';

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

// A PDF page with a real text layer has hundreds of characters. A scanned page has almost none. A PDF that averages
// fewer characters than this per page is treated as a scan, because the few words it has cannot answer questions.
const MIN_PDF_CHARS_PER_PAGE = 100;

// Returns the text of each page. Throws AppError when the file cannot be read or has too little text to answer from.
export async function parseDocument(content: Buffer, fileType: FileType): Promise<PageText[]> {
  const pages = await readPages(content, fileType);
  const characters = pages.reduce((total, page) => total + page.text.trim().length, 0);
  if (characters === 0) {
    throw new AppError(422, 'This file has no extractable text. Scanned PDFs are not supported yet.');
  }
  if (fileType === 'pdf' && characters < MIN_PDF_CHARS_PER_PAGE * pages.length) {
    throw new AppError(
      422,
      'This PDF has almost no selectable text. It is probably a scan or an image, and the app does not read images. Upload a PDF whose text you can select.',
    );
  }
  return pages;
}

async function readPages(content: Buffer, fileType: FileType): Promise<PageText[]> {
  try {
    if (fileType === 'pdf') {
      const pdf = await getDocumentProxy(new Uint8Array(content));
      const { text } = await extractText(pdf, { mergePages: false });
      return text.map((pageText, index) => ({ page: index + 1, text: pageText }));
    }
    if (fileType === 'docx') {
      const { value } = await mammoth.extractRawText({ buffer: content });
      return [{ page: null, text: value }];
    }
    return [{ page: null, text: content.toString('utf8').replace(/^\uFEFF/, '') }];
  } catch {
    throw new AppError(422, 'This file could not be read. It may be corrupt or password-protected.');
  }
}
