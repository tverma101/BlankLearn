/**
 * Saved sets: the first screen's "pick up" list and the library.
 *
 * Interim slice of the library (PRD-2, issue #21): only the source text and
 * difficulty are kept, because generation is deterministic — reopening a
 * recent quiz regenerates the identical exercise. Answers are not stored here.
 */

import type { ManualOverrides } from '../core/types';
import { folderIdOf } from './folders';

export const RECENT_KEY = 'blanklearn:recent:v1';
const MAX_TITLE_CHARS = 60;

export type RecentQuiz = {
  id: string;
  title: string;
  sourceMarkdown: string;
  difficulty: number;
  blankCount: number;
  /** Epoch milliseconds of the last generate or grade. */
  updatedAt: number;
  /** Last checked score, or null when never checked. */
  score: { correct: number; total: number } | null;
  /** The learner's blank edits (UX-1) for these notes. */
  overrides?: ManualOverrides;
  /** The folder it is in; absent when it isn't in one. */
  folderId?: string | null;
};

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** Stable FNV-1a hash of the source text, so the same notes map to one entry. */
export function recentIdFor(sourceMarkdown: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < sourceMarkdown.length; i += 1) {
    hash ^= sourceMarkdown.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function clip(text: string): string {
  if (text.length <= MAX_TITLE_CHARS) return text;
  return `${text.slice(0, MAX_TITLE_CHARS - 1).trimEnd()}…`;
}

/** The notes' lines outside code fences: a "# comment" in code is not a heading. */
function visibleLines(sourceMarkdown: string): string[] {
  const out: string[] = [];
  let fence: string | null = null;
  for (const raw of sourceMarkdown.split('\n')) {
    const line = raw.trim();
    const f = /^(`{3,}|~{3,})/.exec(line);
    if (f) {
      const run = f[1] as string;
      if (fence === null) fence = run;
      else if (run[0] === fence[0] && run.length >= fence.length) fence = null;
      continue;
    }
    if (fence === null) out.push(line);
  }
  return out;
}

/** Plain-text title: the first heading, else the first few words. */
export function titleFromMarkdown(sourceMarkdown: string): string {
  const lines = visibleLines(sourceMarkdown);
  const heading = lines.find((line) => /^#{1,6}\s+\S/.test(line));
  const raw = heading ?? lines.find(Boolean) ?? '';
  const plain = raw
    .replace(/^#{1,6}\s+/, '')
    .replace(/\\text\{([^}]*)\}/g, '$1')
    .replace(/[*_`$>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return 'Untitled notes';
  if (heading) return clip(plain);
  const words = plain.split(' ');
  return clip(words.length > 6 ? `${words.slice(0, 6).join(' ')}…` : plain);
}

/** Keep only range selectors that fit these notes; the server validates the rest. */
function overridesOf(value: unknown, sourceLength: number): ManualOverrides | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const list = (v: unknown) =>
    (Array.isArray(v) ? v : [])
      .filter((s): s is { range: { start: number; end: number } } => {
        const r = (s as { range?: { start?: unknown; end?: unknown } } | null)?.range;
        return (
          Boolean(r) &&
          Number.isInteger(r?.start) &&
          Number.isInteger(r?.end) &&
          (r!.start as number) >= 0 &&
          (r!.end as number) > (r!.start as number) &&
          (r!.end as number) <= sourceLength
        );
      })
      .map((s) => ({ range: { start: s.range.start, end: s.range.end } }))
      .slice(0, 200);
  const v = value as Record<string, unknown>;
  const include = list(v.include);
  const exclude = list(v.exclude);
  if (!include.length && !exclude.length) return undefined;
  return { ...(include.length ? { include } : {}), ...(exclude.length ? { exclude } : {}) };
}

function isRecent(value: unknown): value is RecentQuiz {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  const score = v.score as Record<string, unknown> | null | undefined;
  return (
    typeof v.id === 'string' &&
    typeof v.title === 'string' &&
    typeof v.sourceMarkdown === 'string' &&
    v.sourceMarkdown.trim() !== '' &&
    typeof v.difficulty === 'number' &&
    Number.isFinite(v.difficulty) &&
    // JSON numbers like 1e999 overflow to Infinity, which sorts and
    // displays as nonsense; an entry without finite counts is not usable.
    Number.isInteger(v.blankCount) &&
    (v.blankCount as number) >= 0 &&
    Number.isFinite(v.updatedAt) &&
    (score === null ||
      (Boolean(score) && typeof score?.correct === 'number' && typeof score?.total === 'number'))
  );
}

/** Parse stored recents, skipping any entry that fails validation. */
export function parseRecent(raw: string | null): RecentQuiz[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter(isRecent)
    .map((r) => {
      const { overrides, folderId, score, ...rest } = r;
      const folder = folderIdOf(folderId);
      const ok = overridesOf(overrides, r.sourceMarkdown.length);
      // A damaged score (more right than questions, or none at all) would
      // display as an impossible result; the set itself is still usable.
      const usableScore =
        score !== null &&
        Number.isInteger(score.correct) &&
        Number.isInteger(score.total) &&
        score.total > 0 &&
        score.correct >= 0 &&
        score.correct <= score.total
          ? score
          : null;
      return { ...rest, score: usableScore, difficulty: Math.min(100, Math.max(0, Math.round(r.difficulty))), ...(ok ? { overrides: ok } : {}), ...(folder ? { folderId: folder } : {}) };
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function loadRecent(storage: StorageLike | null = defaultStorage()): RecentQuiz[] {
  return readRecent(storage) ?? [];
}

/** The stored list, or null when storage can't be read (so callers keep what they have in memory). */
export function readRecent(storage: StorageLike | null = defaultStorage()): RecentQuiz[] | null {
  if (!storage) return null;
  try {
    return parseRecent(storage.getItem(RECENT_KEY));
  } catch {
    return null;
  }
}

/** What one change did to the list: the rows it added or changed, and the ids it removed. */
export function diffRecent(
  before: readonly RecentQuiz[],
  after: readonly RecentQuiz[]
): { upserts: RecentQuiz[]; deletes: string[] } {
  const old = new Map(before.map((r) => [r.id, r]));
  const kept = new Set(after.map((r) => r.id));
  return {
    upserts: after.filter((r) => old.get(r.id) !== r),
    deletes: before.filter((r) => !kept.has(r.id)).map((r) => r.id)
  };
}

/**
 * Apply one tab's changes to the stored list by set id, so sets another tab saved
 * in the meantime are kept. Newest first, like the stored order.
 */
export function mergeRecent(
  stored: readonly RecentQuiz[],
  upserts: readonly RecentQuiz[],
  deletes: Iterable<string>
): RecentQuiz[] {
  const drop = new Set(deletes);
  upserts.forEach((r) => drop.add(r.id));
  return [...upserts, ...stored.filter((r) => !drop.has(r.id))].sort((a, b) => b.updatedAt - a.updatedAt);
}

/** The stored form of the list: null removes the key. */
export function serializeRecent(list: readonly RecentQuiz[]): string | null {
  return list.length === 0 ? null : JSON.stringify(list);
}

/** Write the list; false when the browser refused (quota, private mode or no storage). */
export function saveRecent(list: readonly RecentQuiz[], storage: StorageLike | null = defaultStorage()): boolean {
  if (!storage) return false;
  try {
    const text = serializeRecent(list);
    if (text === null) storage.removeItem(RECENT_KEY);
    else storage.setItem(RECENT_KEY, text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Sets hidden from Pick up by Clear history (#216). They stay saved and in the
 * Library; opening one again takes it off this list.
 */
export const PICK_UP_HIDDEN_KEY = 'blanklearn:pickup-hidden:v1';

export function loadPickUpHidden(storage: StorageLike | null = defaultStorage()): string[] {
  try {
    const value: unknown = JSON.parse(storage?.getItem(PICK_UP_HIDDEN_KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/** Insert or refresh the entry for this source text and move it to the front. */
export function upsertRecent(
  list: readonly RecentQuiz[],
  /** `folderId` left out keeps the folder the set is already in. */
  entry: { sourceMarkdown: string; difficulty: number; blankCount: number; overrides?: ManualOverrides; folderId?: string | null },
  now: number
): RecentQuiz[] {
  const id = recentIdFor(entry.sourceMarkdown);
  const previous = list.find((r) => r.id === id);
  const folderId = entry.folderId === undefined ? previous?.folderId : entry.folderId;
  const next: RecentQuiz = {
    id,
    title: titleFromMarkdown(entry.sourceMarkdown),
    sourceMarkdown: entry.sourceMarkdown,
    difficulty: entry.difficulty,
    blankCount: entry.blankCount,
    updatedAt: now,
    // A new difficulty is a different quiz, so an old score no longer applies.
    // Manual blank picks change the count without the difficulty: a score
    // out of the old count is not a score for the new set of blanks.
    score: previous && previous.difficulty === entry.difficulty && previous.blankCount === entry.blankCount ? previous.score : null,
    ...(entry.overrides && (entry.overrides.include?.length || entry.overrides.exclude?.length) ? { overrides: entry.overrides } : {}),
    ...(folderId ? { folderId } : {})
  };
  return [next, ...list.filter((r) => r.id !== id)];
}

/** Record the latest checked score for the quiz built from this source text. */
export function recordRecentScore(
  list: readonly RecentQuiz[],
  sourceMarkdown: string,
  score: { correct: number; total: number },
  now: number
): RecentQuiz[] {
  const id = recentIdFor(sourceMarkdown);
  const found = list.find((r) => r.id === id);
  if (!found) return [...list];
  const updated = { ...found, score, updatedAt: now };
  return [updated, ...list.filter((r) => r.id !== id)];
}
