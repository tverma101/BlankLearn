/**
 * Pictures attached to Ask AI messages. Bytes are compacted before anything
 * is stored or sent (size checked from the file header first, then
 * downscaled and re-encoded, which drops EXIF/GPS metadata), stored once as
 * blobs in their own IndexedDB database, and referenced by id from the
 * conversation. Base64 appears only in the provider request built at send
 * time — never in the conversation JSON, localStorage or a backup.
 */

import { CHAT_IMAGE_ID, type ChatAudioRef, type ChatImageRef, type ChatMessage } from './chat';
import { newId } from '../collection';
import type { ChatImagePart, ProviderId } from './providers';

/** Longest edge sent or stored, after downscaling. */
export const MAX_IMAGE_EDGE = 1568;
/** Re-encode quality for WebP/JPEG output. */
export const IMAGE_QUALITY = 0.8;
/** Refuse a source file larger than this before decoding anything. */
export const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
/** Refuse a picture with more pixels than this (read from its header, before decode). */
export const MAX_PIXELS = 50_000_000;
/** Largest stored picture after recompression. */
export const MAX_STORED_IMAGE_BYTES = 2 * 1024 * 1024;
/** Picture bytes one conversation may hold. */
export const MAX_CHAT_IMAGE_BYTES = 25 * 1024 * 1024;
/** Picture bytes all conversations together may hold. */
export const MAX_TOTAL_IMAGE_BYTES = 100 * 1024 * 1024;
/** Older pictures than this many image-bearing turns are named, not re-sent. */
export const RECENT_IMAGE_TURNS = 3;

const RASTER_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp', 'image/avif']);

export type PreparedImage = { blob: Blob; mime: string; width: number; height: number };

const view32 = (b: Uint8Array, at: number, le: boolean): number => {
  const v = le ? b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16) | (b[at + 3]! << 24) : (b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!;
  return v >>> 0;
};
const view16 = (b: Uint8Array, at: number, le: boolean): number => (le ? b[at]! | (b[at + 1]! << 8) : (b[at]! << 8) | b[at + 1]!);
const fourCC = (b: Uint8Array, at: number): string => String.fromCharCode(b[at] ?? 0, b[at + 1] ?? 0, b[at + 2] ?? 0, b[at + 3] ?? 0);

/**
 * Picture size from its file header, without decoding it. Null when the
 * format is not recognised (AVIF, for one) — the decoded size is checked next.
 */
export function sniffImageSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const width = view32(bytes, 16, false);
    const height = view32(bytes, 20, false);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (bytes.length >= 10 && fourCC(bytes, 0) === 'GIF8') {
    const width = view16(bytes, 6, true);
    const height = view16(bytes, 8, true);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (bytes.length >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    const width = view32(bytes, 18, true) | 0;
    const height = Math.abs(view32(bytes, 22, true) | 0);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (bytes.length >= 30 && fourCC(bytes, 0) === 'RIFF' && fourCC(bytes, 8) === 'WEBP') {
    const kind = fourCC(bytes, 12);
    if (kind === 'VP8X' && bytes.length >= 30) {
      const width = (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16)) + 1;
      const height = (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16)) + 1;
      return { width, height };
    }
    if (kind === 'VP8L' && bytes.length >= 25) {
      const v = view32(bytes, 21, true);
      return { width: (v & 0x3fff) + 1, height: ((v >>> 14) & 0x3fff) + 1 };
    }
    if (kind === 'VP8 ' && bytes.length >= 30) {
      return { width: view16(bytes, 26, true) & 0x3fff, height: view16(bytes, 28, true) & 0x3fff };
    }
    return null;
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2;
    while (at + 4 < bytes.length) {
      if (bytes[at] !== 0xff) return null;
      const marker = bytes[at + 1]!;
      at += 2;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) continue;
      if (at + 2 > bytes.length) return null;
      const len = view16(bytes, at, false);
      const sof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (sof) {
        if (at + 7 > bytes.length) return null;
        const height = view16(bytes, at + 3, false);
        const width = view16(bytes, at + 5, false);
        return width > 0 && height > 0 ? { width, height } : null;
      }
      if (len < 2) return null;
      at += len;
    }
  }
  return null;
}

const tooManyPixels = (width: number, height: number): string =>
  `That image is ${width}×${height} (${(width * height / 1_000_000).toFixed(0)} megapixels). Export or crop it smaller first (at most ${MAX_PIXELS / 1_000_000} megapixels).`;

/**
 * Compact one attached picture for storage and sending: refuse absurd files
 * before decoding, downscale to MAX_IMAGE_EDGE, and re-encode (WebP, else
 * JPEG, quality 0.8). Re-encoding through a canvas writes no EXIF or GPS
 * metadata, so location data in the original is stripped. Throws with a
 * learner-readable message.
 */
export async function prepareChatImage(blob: Blob, name = 'image'): Promise<PreparedImage> {
  const type = blob.type || '';
  if (type === 'image/svg+xml') throw new Error(`“${name}” is an SVG. Save the picture as PNG, JPEG or WebP first.`);
  if (!type.startsWith('image/') && !RASTER_MIMES.has(type)) throw new Error('Choose an image file (PNG, JPEG, WebP, GIF, BMP or AVIF).');
  if (blob.size > MAX_SOURCE_BYTES) throw new Error(`“${name}” is over ${Math.round(MAX_SOURCE_BYTES / 1024 / 1024)} MB. Export or crop it smaller first.`);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const sniffed = sniffImageSize(bytes);
  if (sniffed && sniffed.width * sniffed.height > MAX_PIXELS) throw new Error(tooManyPixels(sniffed.width, sniffed.height));

  const bitmapApi = (globalThis as { createImageBitmap?: typeof createImageBitmap }).createImageBitmap;
  const doc = (globalThis as { document?: Document }).document;
  if (typeof bitmapApi === 'function' && doc) {
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await bitmapApi(blob);
      if (bitmap.width * bitmap.height > MAX_PIXELS) throw new Error(tooManyPixels(bitmap.width, bitmap.height));
      const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height));
      const canvas = doc.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('This browser could not read that image.');
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const encode = (mime: string, quality: number) =>
        new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, quality));
      let out = await encode('image/webp', IMAGE_QUALITY);
      if (!out || out.type !== 'image/webp') out = await encode('image/jpeg', IMAGE_QUALITY);
      if (out && out.size > MAX_STORED_IMAGE_BYTES) out = (await encode('image/jpeg', 0.65)) ?? out;
      if (!out) throw new Error('This browser could not compress that image.');
      if (out.size > MAX_STORED_IMAGE_BYTES) throw new Error(`“${name}” stays too large after resizing. Crop it smaller first.`);
      return { blob: out, mime: out.type || 'image/jpeg', width: canvas.width, height: canvas.height };
    } finally {
      bitmap?.close?.();
    }
  }
  // No canvas decoding here (tests, very old browsers): keep the original
  // bytes, but only within the stored-size cap.
  if (blob.size > MAX_STORED_IMAGE_BYTES) throw new Error(`“${name}” is too large, and this browser could not resize it. Crop it smaller first.`);
  const mime = RASTER_MIMES.has(type) ? type : 'image/png';
  return { blob, mime, width: sniffed?.width ?? 0, height: sniffed?.height ?? 0 };
}

/** Why the next picture cannot be stored, or null when there is room. */
export function imageRoomProblem(chatBytes: number, totalBytes: number, incomingBytes: number): string | null {
  const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (incomingBytes > MAX_STORED_IMAGE_BYTES) return `One picture can be at most ${mb(MAX_STORED_IMAGE_BYTES)} after resizing.`;
  if (chatBytes + incomingBytes > MAX_CHAT_IMAGE_BYTES)
    return `This chat already holds ${mb(chatBytes)} of pictures (limit ${mb(MAX_CHAT_IMAGE_BYTES)}). Delete this chat or attach fewer pictures.`;
  if (totalBytes + incomingBytes > MAX_TOTAL_IMAGE_BYTES)
    return `Chat pictures in this browser are full (${mb(totalBytes)} of ${mb(MAX_TOTAL_IMAGE_BYTES)}). Delete a chat with pictures to free space.`;
  return null;
}

/**
 * Whether this model accepts picture input. Known families per provider;
 * anything media-shaped (embeddings, speech, image generation) is refused.
 * Unknown custom models are treated as text-only until named like a vision one.
 */
export function supportsImages(provider: ProviderId, model: string): boolean {
  const m = model.trim().toLowerCase();
  if (!m) return false;
  if (/(embed|whisper|tts\b|realtime|moderation|dall-e|image-gen|stable-diffusion)/.test(m)) return false;
  switch (provider) {
    case 'openai':
      return /^(gpt-4o|gpt-4\.1|gpt-5|chatgpt-4o|o\d|gpt-4-turbo|gpt-4-vision)/.test(m);
    case 'anthropic':
      return /^claude-(?:[3-9]|\d{2}|opus|sonnet|haiku)/.test(m);
    case 'gemini':
      return /^gemini-/.test(m);
    case 'xai':
      return /vision|grok-[34]/.test(m);
    case 'mistral':
      return /pixtral|mistral-(small-latest|medium|large)|magistral/.test(m);
    default:
      return /vision|llava|pixtral|(^|[-_.])vl([-_.]|$)|qwen[0-9.]*-?vl|gemma-?3|gpt-4o|gpt-5|claude|gemini|grok-[34]|internvl|moondream/.test(m);
  }
}

/** The learner is talking about a picture they sent ("the diagram I sent", "that screenshot"). */
export function mentionsImage(text: string): boolean {
  return /\b(image|picture|photo|screenshot|diagram|drawing|snapshot|chart (i|you|we) (sent|shared)|\bi sent\b|you sent|the one i (sent|shared|uploaded))\b/i.test(text);
}

/**
 * Which stored pictures travel with this request: the most recent
 * RECENT_IMAGE_TURNS image-bearing turns of the live history, plus — when
 * the learner mentions a picture — the most recent one in the whole chat
 * (it may sit behind a summary). Older pictures are named in text instead.
 */
export function imageIdsToSend(recent: readonly ChatMessage[], all: readonly ChatMessage[], learnerText: string): Set<string> {
  const ids = new Set<string>();
  let taken = 0;
  for (let i = recent.length - 1; i >= 0 && taken < RECENT_IMAGE_TURNS; i -= 1) {
    const refs = recent[i]?.images ?? [];
    if (!refs.length) continue;
    taken += 1;
    for (const ref of refs) ids.add(ref.id);
  }
  if (mentionsImage(learnerText)) {
    for (let i = all.length - 1; i >= 0; i -= 1) {
      const refs = all[i]?.images ?? [];
      if (refs.length) {
        for (const ref of refs) ids.add(ref.id);
        break;
      }
    }
  }
  return ids;
}

// --- blob store: one IndexedDB database, in-memory fallback off-browser ---

/** One stored attachment. Audio clips (chatAudio.ts) share this store and its cleanup. */
export type StoredChatImage = (ChatImageRef | (ChatAudioRef & { width?: undefined; height?: undefined })) & {
  conversationId: string;
  createdAt: number;
  blob: Blob;
};

const DB_NAME = 'blanklearn-chat-images';
const STORE = 'images';

// Tab-only fallback when IndexedDB is unavailable (tests without it, private modes seeing errors).
const memory = new Map<string, StoredChatImage>();
let dbPromise: Promise<IDBDatabase | null> | undefined;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    const idb = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
    if (!idb) return resolve(null);
    let req: IDBOpenDBRequest;
    try {
      req = idb.open(DB_NAME, 1);
    } catch {
      return resolve(null);
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
  return dbPromise;
}

function tx<T>(db: IDBDatabase, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = run(t.objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Chat image storage failed.'));
    t.oncomplete = () => undefined;
    t.onerror = () => reject(t.error ?? new Error('Chat image storage failed.'));
  });
}

function allFromDb(db: IDBDatabase): Promise<StoredChatImage[]> {
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, 'readonly').objectStore(STORE).getAll();
    req.onsuccess = () => resolve((req.result ?? []) as StoredChatImage[]);
    req.onerror = () => reject(req.error ?? new Error('Chat image storage failed.'));
  });
}

/**
 * Store one compacted picture under a fresh id. This is the write the size
 * check guards: a full budget or a storage error throws a learner-readable
 * message and stores nothing.
 */
export async function putChatImage(
  meta: { conversationId: string; name: string },
  prepared: PreparedImage
): Promise<ChatImageRef> {
  const id = newId();
  const ref: ChatImageRef = {
    id,
    name: meta.name || 'image',
    mime: prepared.mime,
    bytes: prepared.blob.size,
    width: prepared.width,
    height: prepared.height
  };
  await putRecord(
    { ...ref, conversationId: meta.conversationId, createdAt: Date.now(), blob: prepared.blob },
    'That picture could not be saved in this browser (storage may be full). Nothing was attached.'
  );
  return ref;
}

/** Store one encoded audio clip (chatAudio.ts) under a fresh id; same rules as pictures. */
export async function putChatAudio(meta: { conversationId: string; name: string }, prepared: { blob: Blob; seconds: number }): Promise<ChatAudioRef> {
  const ref: ChatAudioRef = { id: newId(), name: meta.name || 'audio', mime: 'audio/wav', bytes: prepared.blob.size, seconds: prepared.seconds };
  await putRecord(
    { ...ref, conversationId: meta.conversationId, createdAt: Date.now(), blob: prepared.blob },
    'That clip could not be saved in this browser (storage may be full). Nothing was attached.'
  );
  return ref;
}

async function putRecord(record: StoredChatImage, failure: string): Promise<void> {
  const db = await openDb();
  if (!db) {
    memory.set(record.id, record);
    return;
  }
  try {
    await tx(db, 'readwrite', (store) => store.put(record));
  } catch {
    throw new Error(failure);
  }
}

/** One stored picture, or null when its bytes are gone. */
export async function getChatImage(imageId: string): Promise<StoredChatImage | null> {
  if (!CHAT_IMAGE_ID.test(imageId)) return null;
  const db = await openDb();
  if (!db) return memory.get(imageId) ?? null;
  try {
    return (await tx(db, 'readonly', (store) => store.get(imageId))) ?? null;
  } catch {
    return memory.get(imageId) ?? null;
  }
}

/** Bytes as a send-ready base64 part. Built at send/attach time only; never stored. */
export async function blobToChatPart(blob: Blob, mime = blob.type || 'application/octet-stream'): Promise<ChatImagePart> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { mime, data: btoa(binary) };
}

/** The picture as a send-ready part (base64 built here, at send time only). */
export async function getChatImagePart(imageId: string): Promise<ChatImagePart | null> {
  const stored = await getChatImage(imageId);
  if (!stored) return null;
  return blobToChatPart(stored.blob, stored.mime);
}

/** Picture bytes in use, per chat and overall, for the budget checks. */
export function chatImageUsage(conversationId?: string): Promise<{ chatBytes: number; totalBytes: number; count: number }> {
  return usage(conversationId, 'image/');
}

/** Audio bytes in use, per chat and overall (audio has its own budget). */
export function chatAudioUsage(conversationId?: string): Promise<{ chatBytes: number; totalBytes: number; count: number }> {
  return usage(conversationId, 'audio/');
}

async function usage(conversationId: string | undefined, kind: 'image/' | 'audio/'): Promise<{ chatBytes: number; totalBytes: number; count: number }> {
  const db = await openDb();
  const all = (db ? await allFromDb(db).catch(() => [...memory.values()]) : [...memory.values()]).filter((r) => r.mime.startsWith(kind));
  let chatBytes = 0;
  let totalBytes = 0;
  for (const img of all) {
    totalBytes += img.bytes;
    if (img.conversationId === conversationId) chatBytes += img.bytes;
  }
  return { chatBytes, totalBytes, count: all.length };
}

/** Free every picture belonging to a chat (chat deletion). */
export async function deleteChatImages(conversationId: string): Promise<void> {
  const db = await openDb();
  if (!db) {
    for (const [id, img] of memory) if (img.conversationId === conversationId) memory.delete(id);
    return;
  }
  const all = await allFromDb(db).catch(() => [] as StoredChatImage[]);
  const mine = all.filter((img) => img.conversationId === conversationId).map((img) => img.id);
  for (const id of mine) await deleteChatImage(id).catch(() => undefined);
}

/** Free one picture (a discarded attachment). */
export async function deleteChatImage(imageId: string): Promise<void> {
  memory.delete(imageId);
  const db = await openDb();
  if (!db) return;
  await tx(db, 'readwrite', (store) => store.delete(imageId));
}

/** Free every chat picture (Delete everything). */
export async function clearAllChatImages(): Promise<void> {
  memory.clear();
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const t = db.transaction(STORE, 'readwrite');
    t.objectStore(STORE).clear();
    t.oncomplete = () => resolve();
    t.onerror = () => resolve();
    t.onabort = () => resolve();
  });
}

/**
 * Free pictures and audio whose conversation is not in `keep` (null: free
 * all), after a backup restore replaced the chats. Bytes never travel in a
 * backup, so media left behind by replaced or removed chats is orphaned.
 */
export async function pruneChatImages(keep: ReadonlySet<string> | null): Promise<void> {
  if (keep === null) return clearAllChatImages();
  const db = await openDb();
  const all = db ? await allFromDb(db).catch(() => [...memory.values()]) : [...memory.values()];
  for (const record of all) {
    if (keep.has(record.conversationId)) continue;
    memory.delete(record.id);
    if (db) await tx(db, 'readwrite', (store) => store.delete(record.id)).catch(() => undefined);
  }
}
