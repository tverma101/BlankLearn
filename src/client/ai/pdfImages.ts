/**
 * Scanned PDFs as pictures (issue #294): a PDF with no text layer cannot
 * be read as text, so its pages are rendered to images in this browser
 * (pdf.js, lazy-loaded like text extraction in fileText.ts) and sent to
 * image-capable models through the same downscaling as a photo
 * (chatImages.ts). Pages are rendered one at a time and freed as they go;
 * the learner can cancel between pages, and progress is reported per page.
 */

import { MAX_DOCUMENT_BYTES } from '../readNotes';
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

/**
 * Render a scanned PDF's pages to send-ready pictures. Throws with a
 * learner-readable message; `signal` stops between pages and
 * `onProgress` fires after each page lands.
 */
export async function renderScannedPdf(
  bytes: Uint8Array,
  options: {
    name?: string;
    signal?: AbortSignal;
    onProgress?: (done: number, total: number) => void;
    load?: (bytes: Uint8Array, name: string) => Promise<ScanDoc>;
    maxPages?: number;
  } = {}
): Promise<ScannedPdf> {
  const name = options.name ?? 'That PDF';
  if (bytes.length > MAX_DOCUMENT_BYTES) throw new Error(`“${name}” is ${(bytes.length / 1024 / 1024).toFixed(1)} MB; the limit for PDFs is 10 MB.`);
  const maxPages = options.maxPages ?? MAX_SCAN_PAGES;
  const doc = await (options.load ?? loadPdfJs)(bytes, name);
  try {
    if (doc.numPages < 1) throw new Error(`“${name}” has no pages.`);
    if (doc.numPages > maxPages)
      throw new Error(`“${name}” has ${doc.numPages} pages. A scan can send at most ${maxPages} pages as pictures at a time; split it first.`);
    const images: ChatImagePart[] = [];
    let totalBytes = 0;
    for (let n = 1; n <= doc.numPages; n += 1) {
      if (options.signal?.aborted) throw cancelled();
      const page = await doc.getPage(n);
      try {
        const blob = await page.renderBlob(scanRenderScale(page.width, page.height));
        const prepared = await prepareChatImage(blob, `page ${n} of ${name}`);
        images.push(await blobToChatPart(prepared.blob, prepared.mime));
        totalBytes += prepared.blob.size;
      } finally {
        page.cleanup?.();
      }
      options.onProgress?.(n, doc.numPages);
    }
    return { images, bytes: totalBytes, pages: doc.numPages };
  } finally {
    await doc.destroy?.();
  }
}
