/**
 * Declared image dimensions from header bytes alone, so a tiny file claiming
 * enormous dimensions is refused before any decoder touches it. Loaded lazily
 * by saveMedia, like the other file parsers, to keep it out of the initial bundle.
 */

/** Header-only pixel caps, so a tiny file claiming huge dimensions is refused before any decoder touches it. */
const MAX_IMAGE_PIXELS = 50_000_000;
const MAX_IMAGE_EDGE = 20_000;
const HEADER_READ_BYTES = 1024 * 1024;

const u16be = (b: Uint8Array, at: number) => (b[at] << 8) | b[at + 1];
const u16le = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8);
const u32be = (b: Uint8Array, at: number) =>
  ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
const u32le = (b: Uint8Array, at: number) =>
  (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;
const i32le = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24);
const at = (b: Uint8Array, offset: number, text: string) =>
  text.split('').every((ch, i) => b[offset + i] === ch.charCodeAt(0));

/** Dimensions declared in a raster header, or null when the format is not recognised here. */
function headerDimensions(b: Uint8Array): { width: number; height: number } | null {
  if (b.length >= 24 && at(b, 0, '\x89PNG\r\n\x1a\n') && at(b, 12, 'IHDR')) {
    return { width: u32be(b, 16), height: u32be(b, 20) };
  }
  if (b.length >= 10 && (at(b, 0, 'GIF87a') || at(b, 0, 'GIF89a'))) {
    return { width: u16le(b, 6), height: u16le(b, 8) };
  }
  if (b.length >= 26 && at(b, 0, 'BM') && u32le(b, 14) >= 40) {
    return { width: Math.abs(i32le(b, 18)), height: Math.abs(i32le(b, 22)) };
  }
  if (b.length >= 21 && at(b, 0, 'RIFF') && at(b, 8, 'WEBP')) {
    if (at(b, 12, 'VP8X') && b.length >= 30) {
      const w = b[24] | (b[25] << 8) | (b[26] << 16);
      const h = b[27] | (b[28] << 8) | (b[29] << 16);
      return { width: w + 1, height: h + 1 };
    }
    if (at(b, 12, 'VP8 ') && b.length >= 30 && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) {
      return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
    }
    if (at(b, 12, 'VP8L') && b.length >= 25 && b[20] === 0x2f) {
      const packed = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
      return { width: (packed & 0x3fff) + 1, height: ((packed >> 14) & 0x3fff) + 1 };
    }
    return null;
  }
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 <= b.length) {
      if (b[offset] !== 0xff) return null;
      let marker = b[offset + 1];
      while (marker === 0xff && offset + 2 < b.length) {
        offset += 1;
        marker = b[offset + 1];
      }
      if (marker === 0xda || marker === 0xd9) return null; // scan data or end before any frame
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
        offset += 2; // standalone marker without a length
        continue;
      }
      const length = u16be(b, offset + 2);
      if (length < 2) return null;
      const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isFrame) {
        if (offset + 9 > b.length) return null;
        return { width: u16be(b, offset + 7), height: u16be(b, offset + 5) };
      }
      offset += 2 + length;
    }
  }
  return null;
}

/** Refuse absurd declared dimensions from the header bytes alone, before the image is decoded anywhere. */
export async function assertImageDimensionsSane(blob: Blob, name: string): Promise<void> {
  let head: Uint8Array;
  try {
    head = new Uint8Array(await blob.slice(0, HEADER_READ_BYTES).arrayBuffer());
  } catch {
    return;
  }
  const dims = headerDimensions(head);
  if (!dims || !(dims.width > 0) || !(dims.height > 0)) return;
  if (dims.width > MAX_IMAGE_EDGE || dims.height > MAX_IMAGE_EDGE || dims.width * dims.height > MAX_IMAGE_PIXELS) {
    throw new Error(`${name} has enormous dimensions (${dims.width} × ${dims.height}). Choose a smaller image.`);
  }
}
