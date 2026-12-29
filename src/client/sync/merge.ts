/**
 * Three-way merges for account sync: what this device and the last-synced copy
 * (`base`) had, against what another device saved since. Pure, and careful
 * about one thing above all: writing that both devices changed is never
 * dropped. What can't be combined is kept as a second item beside the first.
 */

import { longerText, mergeText } from '../textMerge';

export type Json = Record<string, unknown>;
export type RowKind = 'notes' | 'folders' | 'quizzes' | 'decks' | 'sets';
/** `copy` is the losing version, ready to be added under its own id. */
export type RowMerge = { row: Json; copy: Json | null };

export const isJson = (value: unknown): value is Json => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (!isJson(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().filter((key) => value[key] !== undefined).map((key) => [key, sorted(value[key])]));
}
/** The same text for the same data, whatever order its fields were written in. */
export const canonical = (value: unknown): string => JSON.stringify(sorted(value)) ?? 'null';
const same = (a: unknown, b: unknown): boolean => a === b || canonical(a) === canonical(b);

const time = (row: Json): number => (typeof row.updatedAt === 'number' && Number.isFinite(row.updatedAt) ? row.updatedAt : 0);
/** Every device must pick the same winner, so a tie falls to the text itself. */
const localIsNewer = (local: Json, remote: Json): boolean => time(local) - time(remote) > 0 || (time(local) === time(remote) && canonical(local) > canonical(remote));

/** FNV-1a from a chosen start; two of them name a copy. */
function hash(text: string, start: number): string {
  let h = start;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}
/** From what is in the copy, so a retry, or another device, makes the same copy and not one more. */
const copyId = (id: string, content: string): string => {
  const text = `${id}\n${content}`;
  return `copy${hash(text, 0x811c9dc5)}${hash(text, 0x1b873593)}`;
};

/** Fields that only make sense with the content they were made for, so they travel with it. */
const CONTENT: Record<RowKind, { field: string; text: boolean; with: readonly string[] } | null> = {
  notes: { field: 'body', text: true, with: [] },
  sets: { field: 'sourceMarkdown', text: true, with: ['title', 'blankCount', 'overrides', 'score', 'difficulty'] },
  quizzes: { field: 'questions', text: false, with: ['best', 'last', 'review'] },
  decks: { field: 'slides', text: false, with: [] },
  folders: null
};

/** A value only one side changed, or `undefined` in `both` when each changed it its own way. */
function pick(base: unknown, local: unknown, remote: unknown): { value: unknown } | null {
  if (same(local, remote) || same(remote, base)) return { value: local };
  if (same(local, base)) return { value: remote };
  return null;
}

/** Items added on either side, without those either side removed. */
function mergeList<T>(base: readonly T[], local: readonly T[], remote: readonly T[], keyOf: (item: T) => string): T[] {
  const [was, mine, theirs] = [base, local, remote].map((list) => new Set(list.map(keyOf))) as [Set<string>, Set<string>, Set<string>];
  const out = new Map<string, T>();
  for (const item of [...local, ...remote]) {
    const key = keyOf(item);
    if (!out.has(key) && (!was.has(key) || (mine.has(key) && theirs.has(key)))) out.set(key, item);
  }
  return [...out.values()];
}

/** Keyed records merged one key at a time. */
function mergeRecord(base: Json, local: Json, remote: Json, both: (key: string, local: unknown, remote: unknown) => unknown): Json {
  const out: Json = {};
  for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    const one = pick(base[key], local[key], remote[key]);
    // Changed on one side and removed on the other: the change stays.
    const value = one ? one.value : local[key] === undefined ? remote[key] : remote[key] === undefined ? local[key] : both(key, local[key], remote[key]);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const record = (value: unknown): Json => (isJson(value) ? value : {});

/** The schedule from the later review: more reviews seen, then the later day. */
function laterReview(local: unknown, remote: unknown): unknown {
  const rank = (value: unknown) => {
    const { seen, fsrs } = record(value);
    return [Number(seen) || 0, Number(record(fsrs).lastReview) || 0] as const;
  };
  const [a, b] = [rank(local), rank(remote)];
  return (a[0] - b[0] || a[1] - b[1] || (canonical(local) > canonical(remote) ? 1 : -1)) > 0 ? local : remote;
}

/** The newest finished sittings of both sides, oldest first. */
const mergeSittings = (base: unknown, local: unknown, remote: unknown): unknown[] =>
  mergeList(list(base), list(local), list(remote), canonical)
    .sort((a, b) => Number(record(a).at) - Number(record(b).at))
    .slice(-60);

/** Blanks picked by hand are places in `from`. The ones the merge left alone, before or after what it changed, as places in `to`. */
function movedPicks(picks: Json, from: string, to: string): Json | undefined {
  const shorter = Math.min(from.length, to.length);
  let head = 0;
  while (head < shorter && from[head] === to[head]) head += 1;
  let tail = 0;
  // When text was taken out, what is left must not count as unchanged from both ends: two picks could meet on it.
  while (tail < (to.length > from.length ? shorter : shorter - head) && from.at(-1 - tail) === to.at(-1 - tail)) tail += 1;
  const shift = to.length - from.length;
  // A pick that now touches more letters is part of another word.
  const splits = (at: number) => /^[\p{L}\p{N}\p{M}'’-]{2}$/u.test(to.slice(Math.max(at - 1, 0), at + 1));
  const out: Json = {};
  for (const key of ['include', 'exclude']) {
    const kept = list(picks[key]).flatMap((pick) => {
      const range = record(record(pick).range);
      const [start, end] = [Number(range.start), Number(range.end)];
      if (end < head || (end === head && !splits(end))) return [pick];
      const later = start + tail - from.length;
      return later > 0 || (later === 0 && !splits(start + shift)) ? [{ range: { start: start + shift, end: end + shift } }] : [];
    });
    if (kept.length) out[key] = kept;
  }
  return Object.keys(out).length ? out : undefined;
}

/** One note, folder, set, quiz or presentation. `base` is null when the two were never in step. */
export function mergeRow(kind: RowKind, base: Json | null, local: Json, remote: Json): RowMerge {
  if (same(local, remote)) return { row: local, copy: null };
  const was = base ?? {};
  if (base && same(local, base)) return { row: remote, copy: null };
  if (base && same(remote, base)) return { row: local, copy: null };

  const winner = localIsNewer(local, remote) ? local : remote;
  const loser = winner === local ? remote : local;
  const row = mergeRecord(was, local, remote, (key) => winner[key]);
  // A field taken away (a set out of its folder) stays away when only that side touched it, or did so last.
  for (const key of Object.keys(row)) {
    if (key in local && key in remote) continue;
    const one = pick(was[key], local[key], remote[key]);
    if ((one ? one.value : winner[key]) === undefined) delete row[key];
  }
  if (time(local) || time(remote)) row.updatedAt = Math.max(time(local), time(remote));
  if (kind === 'quizzes' && (local.sittings || remote.sittings)) row.sittings = mergeSittings(was.sittings, local.sittings, remote.sittings);

  const content = CONTENT[kind];
  if (!content) return { row, copy: null };
  const { field } = content;
  const one = pick(was[field], local[field], remote[field]);
  if (one) {
    // Only one side has new content, or both have the same.
    if (!same(local[field], remote[field])) {
      const from = same(one.value, local[field]) ? local : remote;
      for (const key of content.with) {
        if (from[key] === undefined) delete row[key];
        else row[key] = from[key];
      }
    } else if (kind === 'quizzes') {
      row.review = mergeRecord(record(was.review), record(local.review), record(remote.review), (_key, a, b) => laterReview(a, b));
    }
    return { row, copy: null };
  }
  const [mine, theirs] = [local[field], remote[field]];
  const text = !content.text || typeof mine !== 'string' || typeof theirs !== 'string' ? null
    : typeof was[field] === 'string' ? mergeText(was[field], mine, theirs) : longerText(mine, theirs);
  if (text !== null) {
    row[field] = text;
    // The blanks belong to a text neither side had: opening the set makes them again.
    if (kind === 'sets') {
      row.score = null;
      row.title = winner.title;
      const from = same(row.overrides, winner.overrides) ? winner : loser;
      // Picks neither side changed are places in the text both started from.
      if (row.overrides && same(row.overrides, was.overrides)) row.overrides = movedPicks(record(row.overrides), String(was[field]), String(from[field]));
      if (row.overrides) row.overrides = movedPicks(record(row.overrides), String(from[field]), text);
      if (!row.overrides) delete row.overrides;
    }
    return { row, copy: null };
  }
  row[field] = winner[field];
  for (const key of content.with) {
    if (winner[key] === undefined) delete row[key];
    else row[key] = winner[key];
  }
  // Nothing was written on that side: an empty page isn't worth keeping.
  if (loser[field] === '' || (Array.isArray(loser[field]) && !loser[field].length)) return { row, copy: null };
  const { legacyId: _old, ...kept } = loser;
  const title = typeof loser.title === 'string' && loser.title.trim() ? loser.title.trim().slice(0, 100) : 'Untitled';
  return { row, copy: { ...kept, id: copyId(String(loser.id), canonical(loser[field])), title: `${title} (other copy)` } };
}

/** Kept on the device that is in the middle of them. */
const DEVICE_ONLY = ['testDraft', 'recallDraft'] as const;
/** The part of a set's progress that syncs. */
export function sharedProgress(progress: Json): Json {
  const out = { ...progress };
  for (const key of DEVICE_ONLY) delete out[key];
  return out;
}
/** Synced progress with this device's unfinished sittings put back. */
export function withDrafts(progress: Json, local: Json | null): Json {
  const out = { ...progress };
  for (const key of DEVICE_ONLY) if (local?.[key] !== undefined) out[key] = local[key];
  return out;
}

const BIGGER = ['testBest', 'arcadeBest', 'blocksBest', 'cardCount'];
const SMALLER = ['matchBest', 'memoryBest'];
const biggest = (a: unknown, b: unknown) => Math.max(Number(a) || 0, Number(b) || 0);
const MAX_ADDED = 200;

/** A set's study progress: cards reviewed on both devices keep the later review, and every sitting counts once. */
export function mergeSetProgress(base: Json | null, local: Json, remote: Json): Json {
  if (same(local, remote)) return local;
  const was = base ?? {};
  const out = mergeRecord(was, local, remote, (key, a, b) => {
    if (a === null || b === null) return a ?? b;
    if (BIGGER.includes(key)) return biggest(a, b);
    if (SMALLER.includes(key)) return Math.min(Number(a), Number(b));
    if (key === 'gameBest') return mergeRecord(record(was[key]), record(a), record(b), (_game, x, y) => biggest(x, y));
    if (key === 'played') return mergeRecord(record(was[key]), record(a), record(b), (_mode, x, y) => biggest(x, y));
    if (key === 'mastery') return mergeRecord(record(was[key]), record(a), record(b), (_card, x, y) => biggest(x, y));
    if (key === 'review') return mergeRecord(record(was[key]), record(a), record(b), (_card, x, y) => laterReview(x, y));
    if (key === 'attempts') return mergeSittings(was[key], a, b);
    if (key === 'starred' || key === 'known' || key === 'learning') return mergeList(list(was[key]), list(a), list(b), String);
    if (key === 'edits') return mergeEdits(record(was[key]), record(a), record(b));
    return a;
  });
  // Sorted "know" here and "still learning" there: study it again.
  const learning = new Set(list(out.learning));
  if (out.known) out.known = list(out.known).filter((id) => !learning.has(id));
  return out;
}

function mergeEdits(base: Json, local: Json, remote: Json): Json {
  const lost: unknown[] = [];
  const changed = mergeRecord(record(base.changed), record(local.changed), record(remote.changed), (_card, mine, theirs) => {
    lost.push(mine);
    return theirs;
  });
  const lists = (key: string) => mergeList(list(base[key]), list(local[key]), list(remote[key]), canonical);
  // One card reworded two ways: both wordings stay, the second as a card of its own.
  const added = mergeList([], lists('added'), lost, canonical);
  const deleted = lists('deleted');
  const decoys = lists('decoys');
  const topics = lists('topics');
  return {
    ...(Object.keys(changed).length ? { changed } : {}),
    ...(deleted.length ? { deleted } : {}),
    ...(added.length ? { added: added.slice(0, MAX_ADDED) } : {}),
    ...(decoys.length ? { decoys } : {}),
    ...(topics.length ? { topics } : {})
  };
}
