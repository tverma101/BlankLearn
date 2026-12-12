/**
 * Learner images for cards. Images are compressed in the browser and kept as
 * small data payloads under BlankLearn's IndexedDB-backed key/value storage,
 * so the normal whole-library backup carries them with the cards that use them.
 */

import { clientStorage } from './clientStorage';
import { newId } from './collection';
import { persist, unsavedEntries } from './saveHealth';

export const MEDIA_PREFIX = 'blanklearn:media:v1:';
export const MEDIA_KEY_PATTERN = /^blanklearn:media:v1:[a-z0-9]{6,24}$/;
export const MEDIA_REF_PATTERN = /^media:([a-z0-9]{6,24})(?:#(\d*\.?\d+,\d*\.?\d+,\d*\.?\d+,\d*\.?\d+))?$/;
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

/** Resize large raster images where the browser can; otherwise keep the original bytes. */
async function compressed(blob: Blob): Promise<Blob> {
  if (!blob.type.startsWith('image/') || blob.type === 'image/svg+xml' || blob.type === 'image/gif') return blob;
  if (typeof createImageBitmap === 'undefined' || typeof document === 'undefined') return blob;
  try {
    const bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && blob.size < 500_000) {
      bitmap.close();
      return blob;
    }
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) {
      bitmap.close();
      return blob;
    }
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const out = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.82));
    return out && out.size < blob.size ? out : blob;
  } catch {
    return blob;
  }
}

/** Store one image and return its Markdown reference. Throws with a learner-readable message. */
export async function saveMedia(blob: Blob, name = 'image'): Promise<{ id: string; markdown: string; dataUrl: string }> {
  if (!blob.type.startsWith('image/')) throw new Error('Choose an image file.');
  if (blob.size > MAX_SOURCE_BYTES) throw new Error('That image is over 20 MB. Export or crop it smaller first.');
  const out = await compressed(blob);
  const data = await base64For(out);
  if (data.length > MAX_STORED_BASE64_CHARS) throw new Error('That image stays too large after resizing. Crop or compress it first.');
  const id = newId();
  const stored: StoredMedia = { v: 1, mime: out.type || 'image/png', data, at: Date.now() };
  // Through the same save path as every collection: a refused write (full
  // storage) stays pending for the "Not saved" banner and its retry, instead
  // of throwing the browser's raw quota error into the card editor.
  persist(mediaKey(id), () => JSON.stringify(stored));
  return { id, markdown: `![${cleanAlt(name)}](media:${id})`, dataUrl: `data:${stored.mime};base64,${data}` };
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
  const match = /!\[[^\]]*\]\((media:[a-z0-9]{6,24}(?:#[^)\s]+)?)\)/.exec(markdown);
  return parseMediaReference(match?.[1]);
}

/** Raw stored payloads for every media reference in these Markdown texts. */
export function mediaAssetsForMarkdown(texts: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  const refs = /!\[[^\]]*\]\(media:([a-z0-9]{6,24})(?:#[^)\s]+)?\)/g;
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

/** True when a backup row is exactly the stored payload for the media id in its key. */
export function validMediaSnapshot(key: string, value: unknown): boolean {
  return typeof value === 'string' && MEDIA_KEY_PATTERN.test(key) && value.length <= 1_000_000 && parseMediaAsset(value) !== null;
}

/** How long a just-stored image is spared the orphan sweep: the maker may still be labelling it, and another tab may be about to reference it. */
const ORPHAN_GRACE_MS = 15 * 60_000;

/**
 * Delete stored images that nothing references any more, and return how many
 * went. Deleting a set or card used to strand its pictures forever, filling
 * the quota and riding along in every backup. A reference counts anywhere
 * it can live: stored values, writes still pending in the save banner, and
 * other tabs' write journals. Fresh images are spared (see the grace above);
 * callers that offer Undo snapshot the payloads first and restore them.
 */
export function sweepOrphanMedia(): number {
  const referenced = new Set<string>();
  const scan = (text: string | null) => {
    if (!text) return;
    for (const match of text.matchAll(/media:([a-z0-9]{6,24})/g)) referenced.add(match[1] as string);
  };
  const mediaKeys: string[] = [];
  for (let i = 0; i < clientStorage.length; i += 1) {
    const key = clientStorage.key(i);
    if (!key) continue;
    if (MEDIA_KEY_PATTERN.test(key)) mediaKeys.push(key);
    else scan(clientStorage.getItem(key));
  }
  for (const value of Object.values(unsavedEntries())) scan(value);
  try {
    const local = globalThis.localStorage;
    for (let i = 0; i < local.length; i += 1) {
      const key = local.key(i);
      if (key?.startsWith('blanklearn-journal:v1:')) scan(local.getItem(key));
    }
  } catch {
    // Journals are a bonus source of references, never required.
  }
  let removed = 0;
  for (const key of mediaKeys) {
    const id = key.slice(MEDIA_PREFIX.length);
    if (referenced.has(id)) continue;
    let fresh = false;
    try {
      const entry = JSON.parse(clientStorage.getItem(key) ?? '') as Partial<StoredMedia>;
      fresh = typeof entry.at === 'number' && Date.now() - entry.at < ORPHAN_GRACE_MS;
    } catch {
      // An unreadable entry is not protected by its age either way.
    }
    if (fresh) continue;
    try {
      clientStorage.removeItem(key);
      removed += 1;
    } catch {
      // A refused removal leaves the orphan for the next sweep.
    }
  }
  return removed;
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
