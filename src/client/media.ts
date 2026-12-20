/**
 * Learner images for cards. Images are compressed in the browser and kept as
 * small data payloads under BlankLearn's IndexedDB-backed key/value storage,
 * so the normal whole-library backup carries them with the cards that use them.
 */

import { clientStorage, flushClientStorage } from './clientStorage';
import { newId } from './collection';
import { persist } from './saveHealth';

export const MEDIA_PREFIX = 'blanklearn:media:v1:';
export const MEDIA_KEY_PATTERN = /^blanklearn:media:v1:[a-z0-9]{6,24}$/;
export const MEDIA_REF_PATTERN = /^media:([a-z0-9]{6,24})(?:#(\d*\.?\d+,\d*\.?\d+,\d*\.?\d+,\d*\.?\d+))?$/;
/**
 * The optional title after a media reference (`![x](media:id "title")`, also
 * single-quoted or parenthesised). Every markdown-shaped media pattern in the
 * store and the share warning takes this form, so a titled reference is kept
 * by sweeps and backups exactly like an untitled one.
 */
export const MEDIA_TITLE_PATTERN = `(?:\\s+(?:"[^"\\n]*"|'[^'\\n]*'|\\([^)\\n]*\\)))?`;
const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const MAX_STORED_BASE64_CHARS = 900_000;
const MAX_EDGE = 1400;

type StoredMedia = {
  v: 1;
  mime: string;
  data: string;
  /** When the image was stored; the orphan sweep spares fresh images (see below). */
  at?: number;
};

export type MediaReference = {
  id: string;
  box?: { x: number; y: number; w: number; h: number };
};

export const mediaKey = (id: string) => `${MEDIA_PREFIX}${id}`;

const cleanAlt = (name: string): string => {
  // Brackets, code and math delimiters in a filename would end or split the image's alt text.
  const stem = name.replace(/\.[^.]+$/, '').replace(/[\[\]\n\r`$\\]/g, ' ').replace(/\s+/g, ' ').trim();
  return stem || 'image';
};

async function base64For(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(binary);
}

const base64Chars = (bytes: number): number => Math.ceil(bytes / 3) * 4;

/**
 * Resize large raster images where the browser can; otherwise keep the
 * original bytes. `redraw` always re-encodes, which drops the camera and
 * location details a photo carries, and throws when the picture can't be
 * opened here (a HEIC photo outside Safari).
 */
const redrawFailed = () => new Error('This browser could not prepare that picture. Save it as JPEG or PNG first.');

async function compressed(blob: Blob, redraw = false): Promise<Blob> {
  if (!redraw && (!blob.type.startsWith('image/') || blob.type === 'image/svg+xml' || blob.type === 'image/gif')) return blob;
  if (typeof createImageBitmap === 'undefined' || typeof document === 'undefined') {
    if (redraw) throw redrawFailed();
    return blob;
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    if (redraw) throw new Error(/hei[cf]/.test(blob.type) ? 'This browser can’t open HEIC photos. Add it from Safari, or save it as JPEG first.' : 'This browser could not open that picture. Save it as JPEG or PNG first.');
    return blob;
  }
  try {
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    if (!redraw && scale === 1 && blob.size < 500_000) return blob;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) {
      if (redraw) throw redrawFailed();
      return blob;
    }
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const encode = (type: string, quality: number) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
    let type = 'image/webp';
    let out = await encode(type, 0.82);
    if (out?.type !== type) {
      // Safari can't write WebP and hands back a huge PNG; JPEG has no see-through parts, so they turn white.
      type = 'image/jpeg';
      context.globalCompositeOperation = 'destination-over';
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      out = await encode(type, 0.82);
    }
    // A busy photo can still be over what one picture may take: give up some sharpness before refusing it.
    for (const quality of [0.6, 0.4]) if (out && base64Chars(out.size) > MAX_STORED_BASE64_CHARS) out = await encode(type, quality);
    if (redraw && !out) throw redrawFailed();
    return out && (redraw || out.size < blob.size) ? out : blob;
  } catch {
    if (redraw) throw redrawFailed();
    return blob;
  } finally {
    bitmap.close();
  }
}

/** Check and shrink one picture, ready to store. Throws with a learner-readable message. */
async function checkedPicture(blob: Blob, name: string, redraw: boolean): Promise<Blob> {
  if (!blob.type.startsWith('image/')) throw new Error('Choose an image file.');
  if (blob.size > MAX_SOURCE_BYTES) throw new Error('That image is over 20 MB. Export or crop it smaller first.');
  // Header dimension check, loaded lazily like the other file parsers.
  const { assertImageDimensionsSane } = await import('./imageDims');
  await assertImageDimensionsSane(blob, name);
  const out = await compressed(blob, redraw);
  // Refuse from the size alone before building a base64 string a third larger than the blob.
  if (base64Chars(out.size) > MAX_STORED_BASE64_CHARS) throw new Error('That image stays too large after resizing. Crop or compress it first.');
  return out;
}

/** A photo as a source: shrunk and redrawn, so nothing but the picture itself is kept. Nothing is stored yet. */
export const preparePicture = (blob: Blob, name: string): Promise<Blob> => checkedPicture(blob, name, true);

/** Store a picture that is already the right size and return its Markdown reference. */
export async function storePicture(blob: Blob, name = 'image'): Promise<{ id: string; markdown: string; dataUrl: string }> {
  const data = await base64For(blob);
  const id = newId();
  const stored: StoredMedia = { v: 1, mime: blob.type || 'image/png', data, at: Date.now() };
  // Through the same save path as every collection: a refused write (full
  // storage) stays pending for the "Not saved" banner and its retry, instead
  // of throwing the browser's raw quota error into the card editor.
  persist(mediaKey(id), () => JSON.stringify(stored));
  return { id, markdown: `![${cleanAlt(name)}](media:${id})`, dataUrl: `data:${stored.mime};base64,${data}` };
}

/** Whether a stored picture is this very one, so the same photo isn't added twice. */
export async function isStoredPicture(id: string, blob: Blob): Promise<boolean> {
  const saved = mediaDataUrl(id);
  return Boolean(saved && saved.length > blob.size && saved.endsWith(`,${await base64For(blob)}`));
}

/** Store one image and return its Markdown reference. Throws with a learner-readable message. */
export async function saveMedia(blob: Blob, name = 'image'): Promise<{ id: string; markdown: string; dataUrl: string }> {
  return storePicture(await checkedPicture(blob, name, false), name);
}

export function parseMediaAsset(text: string | null): { mime: string; dataUrl: string } | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as Partial<StoredMedia>;
    if (value.v !== 1 || typeof value.mime !== 'string' || !value.mime.startsWith('image/') || typeof value.data !== 'string') return null;
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value.data)) return null;
    return { mime: value.mime, dataUrl: `data:${value.mime};base64,${value.data}` };
  } catch {
    return null;
  }
}

/** The data URL for a stored image, or null when it is missing or malformed. */
export function mediaDataUrl(id: string): string | null {
  try {
    return parseMediaAsset(clientStorage.getItem(mediaKey(id)))?.dataUrl ?? null;
  } catch {
    return null;
  }
}

const number = (text: string) => {
  const value = Number(text);
  return Number.isFinite(value) ? value : 0;
};

/** Parse `media:id` plus its optional normalized occlusion rectangle (`#x,y,w,h`). */
export function parseMediaReference(src: string | undefined): MediaReference | null {
  const match = src ? MEDIA_REF_PATTERN.exec(src) : null;
  if (!match) return null;
  const id = match[1] as string;
  if (!match[2]) return { id };
  const [x = 0, y = 0, w = 0, h = 0] = match[2].split(',').map(number);
  if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1 || y + h > 1) return { id };
  return { id, box: { x, y, w, h } };
}

const fixed = (value: number) => value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
const rounded01 = (value: number) => Math.min(1, Math.max(0, Number(value.toFixed(4))));

/** Markdown for the question side of one occlusion box. Widths are clipped after rounding so a mask can never round outside the image. */
export function occlusionMarkdown(id: string, box: { x: number; y: number; w: number; h: number }): string {
  const x = rounded01(box.x);
  const y = rounded01(box.y);
  const w = Math.max(0, Math.min(rounded01(box.w), 1 - x));
  const h = Math.max(0, Math.min(rounded01(box.h), 1 - y));
  return `![Hidden label](media:${id}#${fixed(x)},${fixed(y)},${fixed(w)},${fixed(h)})`;
}

/** The first media reference in Markdown text, if one is there. */
export function firstMediaReference(markdown: string): MediaReference | null {
  const match = new RegExp(`!\\[[^\\]]*\\]\\((media:[a-z0-9]{6,24}(?:#[^)\\s]+)?)${MEDIA_TITLE_PATTERN}\\)`).exec(markdown);
  return parseMediaReference(match?.[1]);
}

/** Raw stored payloads for every media reference in these Markdown texts. */
export function mediaAssetsForMarkdown(texts: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  const refs = new RegExp(`!\\[[^\\]]*\\]\\(media:([a-z0-9]{6,24})(?:#[^)\\s]+)?${MEDIA_TITLE_PATTERN}\\)`, 'g');
  for (const text of texts) {
    for (const match of text.matchAll(refs)) {
      const id = match[1] as string;
      const key = mediaKey(id);
      if (out[key]) continue;
      try {
        const value = clientStorage.getItem(key);
        if (value && parseMediaAsset(value)) out[key] = value;
      } catch {
        // A missing or unreadable image exports as its Markdown reference only.
      }
    }
  }
  return out;
}

/**
 * Ids of the pictures these Markdown texts reference: the candidates a delete
 * hands to the sweep, so it only ever considers the deleted item's own images.
 */
export function mediaIdsIn(texts: readonly string[]): string[] {
  const ids = new Set<string>();
  for (const text of texts) for (const match of text.matchAll(/media:([a-z0-9]{6,24})/g)) ids.add(match[1] as string);
  return [...ids];
}

/** True when a backup row is exactly the stored payload for the media id in its key. */
export function validMediaSnapshot(key: string, value: unknown): boolean {
  return typeof value === 'string' && MEDIA_KEY_PATTERN.test(key) && value.length <= 1_000_000 && parseMediaAsset(value) !== null;
}

/**
 * Ask for the orphan sweep (mediaSweep.ts) without blocking on it. Loaded
 * lazily so the cleanup code stays out of the first screen's download;
 * callers that offer Undo snapshot payloads first and restore them, so the
 * sweep ordering against a quick Undo does not matter.
 */
export function sweepOrphanMediaSoon(candidates?: readonly string[]): void {
  if (candidates && !candidates.length) return;
  void import('./mediaSweep')
    .then(async (m) => {
      // A queued edit's journal can still contain the previous media references.
      // Keep journal protection in the sweep, but scan after local writes settle.
      await flushClientStorage();
      m.sweepOrphanMedia(candidates);
    })
    .catch(() => {
      // A failed sweep leaves orphans for the next delete to collect.
    });
}

/** Restore media rows from a set backup. Unknown or malformed rows are ignored. */
export function restoreMediaAssets(entries: Record<string, unknown> | undefined): void {
  for (const [key, value] of Object.entries(entries ?? {})) {
    if (!validMediaSnapshot(key, value)) continue;
    try {
      if (!parseMediaAsset(clientStorage.getItem(key))) clientStorage.setItem(key, value as string);
    } catch {
      // Quota failures are reported through the normal storage health path.
    }
  }
}
