/**
 * Deleting the orphan sweep from the first screen's download: it runs rarely
 * (after deletes and cancelled card drafts), so callers load it on demand
 * through `sweepOrphanMediaSoon` in media.ts.
 */

import { clientStorage } from './clientStorage';
import { unsavedEntries } from './saveHealth';
import { mediaAssetsForMarkdown } from './media';

/** How long a just-stored image is spared: the maker may still be labelling it, and another tab may be about to reference it. */
const ORPHAN_GRACE_MS = 15 * 60_000;
const MEDIA_PREFIX = 'blanklearn:media:v1:';
const MEDIA_KEY_PATTERN = /^blanklearn:media:v1:[a-z0-9]{6,24}$/;

/**
 * The stored payloads of every picture the given sets reference (in their
 * notes text or their card edits, which live in the progress entry). Delete
 * flows capture these before sweeping so Undo can restore them. Contents
 * are read from storage directly: the payloads are still there until the
 * sweep runs, whenever this resolves.
 */
export function mediaAssetsForDeletedSets(ids: readonly string[]): Record<string, string> {
  const texts: string[] = [];
  const unsaved = unsavedEntries();
  const recentText = unsaved['blanklearn:recent:v1'] ?? clientStorage.getItem('blanklearn:recent:v1');
  try {
    const rows = JSON.parse(recentText ?? '[]') as Array<{ id?: string; sourceMarkdown?: string }>;
    if (Array.isArray(rows)) {
      for (const row of rows) if (row.id && ids.includes(row.id) && typeof row.sourceMarkdown === 'string') texts.push(row.sourceMarkdown);
    }
  } catch {
    // Unreadable index: the progress entries below still cover card images.
  }
  for (const id of ids) {
    const key = `blanklearn:set:v1:${id}`;
    const progress = unsaved[key] ?? clientStorage.getItem(key);
    if (progress) texts.push(progress);
  }
  return mediaAssetsForMarkdown(texts);
}

/**
 * Delete stored images that nothing references any more, and return how many
 * went. Deleting a set or card used to strand its pictures forever, filling
 * the quota and riding along in every backup. A reference counts anywhere
 * it can live: stored values, writes still pending in the save banner, and
 * other tabs' write journals. Fresh images are spared (see the grace above);
 * callers that offer Undo snapshot the payloads first and restore them.
 */
export function sweepOrphanMedia(candidates?: readonly string[]): number {
  // With candidates (a delete or a cancelled draft names its own pictures),
  // only those are considered. Without them (Settings > delete all sets) the
  // whole store is, and fresh images are spared. A full sweep after an
  // ordinary delete could take a picture that only an unsaved draft, here
  // or in another tab, still points at.
  const only = candidates ? new Set(candidates) : null;
  const referenced = new Set<string>();
  const scan = (text: string | null) => {
    if (!text) return;
    for (const match of text.matchAll(/media:([a-z0-9]{6,24})/g)) referenced.add(match[1] as string);
  };
  const mediaKeys: string[] = [];
  for (let i = 0; i < clientStorage.length; i += 1) {
    const key = clientStorage.key(i);
    if (!key) continue;
    if (MEDIA_KEY_PATTERN.test(key)) {
      if (!only || only.has(key.slice(MEDIA_PREFIX.length))) mediaKeys.push(key);
    }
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
      const entry = JSON.parse(clientStorage.getItem(key) ?? '') as { at?: unknown };
      fresh = typeof entry.at === 'number' && Date.now() - entry.at < ORPHAN_GRACE_MS;
    } catch {
      // An unreadable entry is not protected by its age either way.
    }
    if (fresh && !only) continue;
    try {
      clientStorage.removeItem(key);
      removed += 1;
    } catch {
      // A refused removal leaves the orphan for the next sweep.
    }
  }
  return removed;
}
