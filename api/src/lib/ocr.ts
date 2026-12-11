import { createRequire } from 'node:module';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { createWorker, PSM, type Worker } from 'tesseract.js';
import { extractImages, renderPageAsImage } from 'unpdf';
import type { PDFDocumentProxy } from 'unpdf/pdfjs';
import { log } from './log.js';

// The English data comes from the @tesseract.js-data/eng package, so reading a scan needs no network access. The
// 4.0.0_best_int model is the one Tesseract uses with engine mode 1 (LSTM only).
const require = createRequire(import.meta.url);
const ENGLISH_DATA = path.join(path.dirname(require.resolve('@tesseract.js-data/eng')), '4.0.0_best_int');
const LSTM_ONLY = 1;
// Small pictures, such as a photo of a card, are enlarged until they are about this wide. OCR misses small letters.
const TARGET_WIDTH = 1000;
const MAX_ENLARGE = 4;
// Pages rendered when no picture can be taken out of the PDF.
const RENDER_SCALE = 3;
// Below this confidence the page is read again in sparse-text mode, which suits cards and forms with scattered labels.
const RETRY_BELOW_CONFIDENCE = 80;

// Reads the text of the given pages with Tesseract. Everything runs on this server, so the picture never goes to
// another service. Only counts, sizes, confidence and time are logged. Throws if reading fails.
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
      const picture = await pagePicture(pdf, pageNumber);
      const reading = await readPicture(worker, picture.png);
      texts.set(pageNumber, reading.text);
      log('upload.ocr_page', {
        page: pageNumber,
        source: picture.source,
        width: picture.width,
        height: picture.height,
        mode: reading.mode,
        confidence: Math.round(reading.confidence),
      });
    }
  } finally {
    await worker.terminate();
  }
  log('upload.ocr', { pages: pageNumbers.length, ms: Date.now() - started });
  return texts;
}

interface Picture {
  png: Buffer;
  source: 'image' | 'render';
  width: number;
  height: number;
}

// The largest picture on the page, at its own resolution, in grayscale, enlarged if small. A render of the whole
// page shrinks a small photo and adds empty margins, and Tesseract then often finds no text.
async function pagePicture(pdf: PDFDocumentProxy, pageNumber: number): Promise<Picture> {
  const images = await extractImages(pdf, pageNumber);
  const largest = images.reduce<(typeof images)[number] | undefined>(
    (best, image) => (best === undefined || image.width * image.height > best.width * best.height ? image : best),
    undefined,
  );
  if (largest === undefined) {
    const png = await renderPageAsImage(pdf, pageNumber, {
      canvasImport: () => import('@napi-rs/canvas'),
      scale: RENDER_SCALE,
      format: 'png',
    });
    return { png: Buffer.from(png), source: 'render', width: 0, height: 0 };
  }

  const { width, height, data } = largest;
  const source = createCanvas(width, height);
  const pixels = source.getContext('2d').createImageData(width, height);
  for (let i = 0; i < width * height * 4; i += 4) {
    const gray = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    pixels.data[i] = gray;
    pixels.data[i + 1] = gray;
    pixels.data[i + 2] = gray;
    pixels.data[i + 3] = 255;
  }
  source.getContext('2d').putImageData(pixels, 0, 0);

  const enlarge = Math.min(MAX_ENLARGE, Math.max(1, Math.ceil(TARGET_WIDTH / width)));
  const output = createCanvas(width * enlarge, height * enlarge);
  const context = output.getContext('2d');
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, 0, 0, output.width, output.height);
  return { png: output.encodeSync('png'), source: 'image', width: output.width, height: output.height };
}

interface Reading {
  text: string;
  confidence: number;
  mode: 'auto' | 'both';
}

// Reads the picture as paragraphs first. A clean page scan reads well that way. When confidence is low, as on a card
// or a form, the picture is read again in sparse-text mode and both readings are kept: on a sample PAN card, each
// mode alone missed a field, and the two together found the name, the date and the number.
async function readPicture(worker: Worker, png: Buffer): Promise<Reading> {
  await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO });
  const auto = (await worker.recognize(png)).data;
  if (auto.confidence >= RETRY_BELOW_CONFIDENCE && auto.text.trim() !== '') {
    return { text: auto.text, confidence: auto.confidence, mode: 'auto' };
  }

  await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
  const sparse = (await worker.recognize(png)).data;
  return {
    text: [auto.text, sparse.text].filter((text) => text.trim() !== '').join('\n\n'),
    confidence: Math.max(auto.confidence, sparse.confidence),
    mode: 'both',
  };
}
