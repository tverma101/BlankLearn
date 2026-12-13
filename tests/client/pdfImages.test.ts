// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { MAX_SCAN_PAGES, renderScannedPdf, scanRenderScale, type ScanDoc } from '../../src/client/ai/pdfImages';
import { MAX_IMAGE_EDGE } from '../../src/client/ai/chatImages';

const fakeDoc = (pages: number): ScanDoc => ({
  numPages: pages,
  getPage: async (n) => ({
    width: 612,
    height: 792,
    renderBlob: async () => new Blob([new Uint8Array([n, n, n])], { type: 'image/png' })
  })
});

describe('scanned PDFs as pictures (issue #294)', () => {
  it('scales a letter page to near the image edge, capped for memory', () => {
    expect(scanRenderScale(612, 792)).toBe(MAX_IMAGE_EDGE / 792);
    expect(scanRenderScale(100, 100)).toBe(2);
    expect(scanRenderScale(4000, 3000)).toBe(MAX_IMAGE_EDGE / 4000);
  });

  it('renders every page, reports progress and counts prepared bytes', async () => {
    const seen: string[] = [];
    const scanned = await renderScannedPdf(new Uint8Array([1, 2, 3]), {
      name: 'scan.pdf',
      load: async () => fakeDoc(3),
      onProgress: (done, total) => seen.push(`${done}/${total}`)
    });
    expect(seen).toEqual(['1/3', '2/3', '3/3']);
    expect(scanned.pages).toBe(3);
    expect(scanned.images).toHaveLength(3);
    expect(scanned.bytes).toBeGreaterThan(0);
    expect(scanned.images.every((i) => i.mime === 'image/png')).toBe(true);
  });

  it('refuses a scan longer than the page cap, before rendering', async () => {
    await expect(renderScannedPdf(new Uint8Array([1]), { name: 'long.pdf', load: async () => fakeDoc(MAX_SCAN_PAGES + 1) })).rejects.toThrow(
      `“long.pdf” has ${MAX_SCAN_PAGES + 1} pages. A scan can send at most ${MAX_SCAN_PAGES} pages as pictures at a time; split it first.`
    );
  });

  it('stops between pages when cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(renderScannedPdf(new Uint8Array([1]), { name: 'scan.pdf', load: async () => fakeDoc(2), signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError'
    });
  });

  it('refuses an oversized PDF before opening it', async () => {
    const big = new Uint8Array(11 * 1024 * 1024);
    await expect(renderScannedPdf(big, { name: 'big.pdf' })).rejects.toThrow(/the limit for PDFs is 10 MB/);
  });
});
