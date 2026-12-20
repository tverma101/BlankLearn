/**
 * Scanned PDFs as pictures (issue #294): a PDF with no text layer cannot
 * be read as text, so its pages are rendered to images in this browser
 * (pdf.js, lazy-loaded like text extraction in fileText.ts) and sent to
 * image-capable models through the same downscaling as a photo
 * (chatImages.ts). Pages are rendered one at a time and freed as they go;
 * the learner can cancel between pages, and progress is reported per page.
 */

import { preparePicture } from '../media';
import { blobToChatPart, MAX_IMAGE_EDGE, prepareChatImage } from './chatImages';
import type { ChatImagePart } from './providers';

/** Most pages one scanned PDF may send as pictures; split a longer scan instead. */
export const MAX_SCAN_PAGES = 10;
/** Render scale cap: a letter page lands near MAX_IMAGE_EDGE, then prepareChatImage enforces it exactly. */
export const MAX_SCAN_SCALE = 2;

export type ScanPage = {
  width: number;
  height: number;
  renderBlob: (scale: number) => Promise<Blob>;
  cleanup?: () => void;
};

export type ScanDoc = {
  numPages: number;
  getPage: (pageNumber: number) => Promise<ScanPage>;
  destroy?: () => void | Promise<void>;
};

export type ScannedPdf = { images: ChatImagePart[]; bytes: number; pages: number };

/** The scale that renders a page near the image edge limit, without upscaling tiny pages absurdly. */
export function scanRenderScale(width: number, height: number, maxEdge = MAX_IMAGE_EDGE, cap = MAX_SCAN_SCALE): number {
  const longest = Math.max(width, height, 1);
  return Math.max(0.1, Math.min(cap, maxEdge / longest));
}

const cancelled = (): Error => {
  const err = new Error('Cancelled.');
  err.name = 'AbortError';
  return err;
};

async function loadPdfJs(bytes: Uint8Array, name: string): Promise<ScanDoc> {
  if (new TextDecoder().decode(bytes.subarray(0, 1024)).indexOf('%PDF-') < 0) throw new Error(`“${name}” isn’t a PDF.`);
  const pdfjs = await import('pdfjs-dist');
  const { default: workerSrc } = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;
  const task = pdfjs.getDocument({ data: bytes, disableFontFace: true, enableXfa: false, stopAtErrors: false });
  let doc: Awaited<typeof task.promise>;
  try {
    doc = await task.promise;
  } catch (err) {
    if (err instanceof Error && err.name === 'PasswordException') throw new Error(`“${name}” is password protected.`);
    throw new Error(`“${name}” couldn’t be opened as a PDF.`);
  }
  const wrapPage = (page: Awaited<ReturnType<typeof doc.getPage>>): ScanPage => {
    const base = page.getViewport({ scale: 1 });
    return {
      width: base.width,
      height: base.height,
      cleanup: () => page.cleanup(),
      renderBlob: async (scale) => {
        const viewport = page.getViewport({ scale });
        const docEl = (globalThis as { document?: Document }).document;
        if (!docEl) throw new Error('This browser could not render that PDF page.');
        const canvas = docEl.createElement('canvas');
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('This browser could not render that PDF page.');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvas, canvasContext: ctx, viewport }).promise;
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
        if (!blob) throw new Error('This browser could not render that PDF page.');
        return blob;
      }
    };
  };
  return {
    numPages: doc.numPages,
    getPage: async (n) => wrapPage(await doc.getPage(n)),
    destroy: () => task.destroy()
  };
}

/** Pages of a scan are drawn and sent as pictures, so this stays well under the limit for PDFs read as text. */
const MAX_SCAN_BYTES = 10 * 1024 * 1024;

type ScanOptions = {
  name?: string;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  load?: (bytes: Uint8Array, name: string) => Promise<ScanDoc>;
  maxPages?: number;
  maxBytes?: number;
};

/** Draw a scan's pages one at a time, freeing each before the next. Returns how many there were. */
async function drawPages(bytes: Uint8Array, options: ScanOptions, take: (page: Blob, pageNumber: number) => Promise<void>): Promise<number> {
  const name = options.name ?? 'That PDF';
  const maxBytes = options.maxBytes ?? MAX_SCAN_BYTES;
  if (bytes.length > maxBytes) throw new Error(`“${name}” is ${(bytes.length / 1024 / 1024).toFixed(1)} MB; the limit for PDFs is ${maxBytes / 1024 / 1024} MB.`);
  const maxPages = options.maxPages ?? MAX_SCAN_PAGES;
  const doc = await (options.load ?? loadPdfJs)(bytes, name);
  try {
    if (doc.numPages < 1) throw new Error(`“${name}” has no pages.`);
    if (doc.numPages > maxPages)
      throw new Error(`“${name}” has ${doc.numPages} pages. Only ${maxPages} scanned pages can be used at once; split it first.`);
    for (let n = 1; n <= doc.numPages; n += 1) {
      if (options.signal?.aborted) throw cancelled();
      const page = await doc.getPage(n);
      try {
        await take(await page.renderBlob(scanRenderScale(page.width, page.height)), n);
      } finally {
        page.cleanup?.();
      }
      options.onProgress?.(n, doc.numPages);
    }
    return doc.numPages;
  } finally {
    await doc.destroy?.();
  }
}

/**
 * Render a scanned PDF's pages to send-ready pictures. Throws with a
 * learner-readable message; `signal` stops between pages and
 * `onProgress` fires after each page lands.
 */
export async function renderScannedPdf(bytes: Uint8Array, options: ScanOptions = {}): Promise<ScannedPdf> {
  const images: ChatImagePart[] = [];
  let totalBytes = 0;
  const pages = await drawPages(bytes, options, async (page, n) => {
    const prepared = await prepareChatImage(page, `page ${n} of ${options.name ?? 'That PDF'}`);
    images.push(await blobToChatPart(prepared.blob, prepared.mime));
    totalBytes += prepared.blob.size;
  });
  return { images, bytes: totalBytes, pages };
}

/** Most pages of one scan kept as a source. */
export const MAX_SOURCE_SCAN_PAGES = 60;

/** A scanned PDF's pages as pictures to keep in the library (sourceFiles.ts). Throws with a learner-readable message. */
export async function scannedPdfPictures(bytes: Uint8Array, options: ScanOptions = {}): Promise<Blob[]> {
  const out: Blob[] = [];
  await drawPages(bytes, { maxPages: MAX_SOURCE_SCAN_PAGES, ...options }, async (page, n) => {
    out.push(await preparePicture(page, `page ${n}`));
  });
  return out;
}
