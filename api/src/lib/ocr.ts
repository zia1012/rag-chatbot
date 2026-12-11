import { createRequire } from 'node:module';
import path from 'node:path';
import { createWorker } from 'tesseract.js';
import { renderPageAsImage } from 'unpdf';
import type { PDFDocumentProxy } from 'unpdf/pdfjs';
import { log } from './log.js';

// The English data comes from the @tesseract.js-data/eng package, so reading a scan needs no network access. The
// 4.0.0_best_int model is the one Tesseract uses with engine mode 1 (LSTM only).
const require = createRequire(import.meta.url);
const ENGLISH_DATA = path.join(path.dirname(require.resolve('@tesseract.js-data/eng')), '4.0.0_best_int');
const LSTM_ONLY = 1;
// Renders each page at about 216 dots per inch, which reads printed text well.
const SCALE = 3;

// Reads the text of the given pages with Tesseract. The pages are rendered and read on this server, so the picture
// never goes to another service. Only the page count and the time are logged. Throws if reading fails.
export async function ocrPages(pdf: PDFDocumentProxy, pageNumbers: number[]): Promise<Map<number, string>> {
  const started = Date.now();
  const texts = new Map<number, string>();
  const worker = await createWorker('eng', LSTM_ONLY, {
    langPath: ENGLISH_DATA,
    gzip: true,
    cacheMethod: 'none',
  });
  try {
    for (const pageNumber of pageNumbers) {
      const picture = await renderPageAsImage(pdf, pageNumber, {
        canvasImport: () => import('@napi-rs/canvas'),
        scale: SCALE,
        format: 'png',
      });
      const { data } = await worker.recognize(Buffer.from(picture));
      texts.set(pageNumber, data.text);
    }
  } finally {
    await worker.terminate();
  }
  log('upload.ocr', { pages: pageNumbers.length, ms: Date.now() - started });
  return texts;
}
