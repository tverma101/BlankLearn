/**
 * Card helpers used by the first screen, set view and import/export paths:
 * notes formatting, card-only checks, synchronous card edits, CSV/TSV and
 * backup building. cardIO.ts keeps the larger parsers and validators lazy.
 */

import { addedCardId, MAX_CARDS, withFullText, type CardEdits, type StudyCard } from '../core/facts';
import { decoysOf, mergeDecoys } from '../core/card-decoys';
import { mergeTopics, setTopic, topicsOf } from '../core/card-topics';
import { clean, plain } from '../core/card-text';
import { normalizeAnswer } from '../core/normalize';
import type { ManualOverrides } from '../core/types';
import { validExamCapacity, validExamDate } from './exam';
import type { SetProgress } from './studyStore';

/** `decoys` are wrong answers written for the card, for its games and choice questions; `topic` is its group in Sort. */
export type CardPair = { term: string; definition: string; decoys?: string[]; topic?: string };

/** Largest single-set backup file the importer reads. Whole-library backups are restored from Settings instead. */
export const MAX_SET_BACKUP_FILE_BYTES = 60 * 1024 * 1024;

/** A term as compared for duplicates: no bold markers, case and spacing folded. */
export const plainTerm = (s: string) => normalizeAnswer(s.replace(/\*\*|__/g, ''));

/** Notes for an import-only set: a heading and one "**term**: definition" item per card. */
export function notesFromCards(title: string, cards: readonly CardPair[]): string {
  const safe = (s: string) => s.replace(/\s+/g, ' ').trim();
  const hasFence = (s: string) => s.includes('```') || s.includes('~~~');
  const lines = cards.flatMap((c) => {
    // clean() keeps fenced code on its own lines; flattening it would corrupt the code.
    if (hasFence(c.term)) return [`- ${clean(c.term)}`, '', clean(c.definition)];
    if (hasFence(c.definition)) return [`- **${safe(c.term).replace(/\*\*/g, '')}**:`, '', clean(c.definition)];
    return [`- **${safe(c.term).replace(/\*\*/g, '')}**: ${safe(c.definition)}`];
  });
  return [`# ${safe(title) || 'Imported cards'}`, '', ...lines, ''].join('\n');
}

/**
 * Whether notes are only a list of cards, as notesFromCards writes them (an
 * imported deck, or cards the AI made): a heading, then nothing but card
 * items. Most items are one "- **term**: definition" line; a card holding
 * fenced code spans lines instead (a "- **term**:" line, then the fenced
 * definition, or a "- " line whose fenced term runs several lines). Such a
 * set has no prose to blank or recall, so it offers the card modes only.
 */
export function isCardOnlyNotes(markdown: string): boolean {
  const lines = markdown.split('\n');
  let at = 0;
  while (at < lines.length && !lines[at]!.trim()) at += 1;
  if (lines[at]?.trim().startsWith('# ')) at += 1;
  while (at < lines.length && !lines[at]!.trim()) at += 1;
  if (at >= lines.length) return false;

  // Gather the items: each starts at a bullet line outside a fence and runs
  // to the next one. Prose before the first bullet means the notes are not
  // only cards, however the rest reads.
  const items: string[][] = [];
  let current: string[] | null = null;
  let fenced = false;
  const fenceMark = /^(`{3,}|~{3,})/;
  for (; at < lines.length; at += 1) {
    const line = lines[at]!;
    const trimmed = line.trim();
    if (fenced) {
      current?.push(line);
      if (fenceMark.test(trimmed)) fenced = false;
      continue;
    }
    if (fenceMark.test(trimmed)) {
      if (!current) return false;
      fenced = true;
      current.push(line);
      continue;
    }
    if (trimmed.startsWith('- ')) {
      current = [line];
      items.push(current);
      // A fenced term can open its code block right on the bullet line.
      if (fenceMark.test(trimmed.slice(2))) fenced = true;
      continue;
    }
    if (!trimmed) {
      current?.push(line);
      continue;
    }
    if (!current) return false;
    current.push(line);
  }
  if (!items.length) return false;

  const cardLine = /^- \*\*[^*].*?\*\*:( |$)/;
  const termOnly = /^- \*\*[^*].*?\*\*:\s*$/;
  return items.every((item) => {
    const first = item[0]!.trim();
    const continuation = item.slice(1).filter((line) => line.trim());
    if (!continuation.length) return cardLine.test(first);
    // A "- **term**: definition" card ends at its own line, so anything more
    // is prose. Lines past a term-only bullet or a plain bullet are only ever
    // a multi-line card part, and those exist because of fenced code.
    if (cardLine.test(first) && !termOnly.test(first)) return false;
    return item.some((line) => fenceMark.test(line.trim()));
  });
}

export const PROSE_ONLY_MODES = ['blanks', 'recall'] as const;

/** Add cards; the server skips any whose term already exists. */
/**
 * The new cards to add: rows whose term the set doesn't already have, limited
 * to the room left under the card cap. `skipped` counts rows already there;
 * `overflow` counts new rows that didn't fit.
 */
export function fitFreshCards(
  pairs: readonly CardPair[],
  haveTerms: ReadonlySet<string>,
  heldCount: number
): { fresh: CardPair[]; skipped: number; overflow: number } {
  // A term repeated within the new rows themselves is already there by the
  // time its second row is considered, so only the first spelling is fresh.
  const seen = new Set(haveTerms);
  const freshAll = pairs.filter((pair) => {
    const term = plainTerm(pair.term);
    if (seen.has(term)) return false;
    seen.add(term);
    return true;
  });
  const fresh = freshAll.slice(0, Math.max(0, MAX_CARDS - heldCount));
  return { fresh, skipped: pairs.length - freshAll.length, overflow: freshAll.length - fresh.length };
}

export function addCards(edits: CardEdits, cards: readonly CardPair[]): CardEdits {
  return { ...edits, added: [...(edits.added ?? []), ...cards.map(({ term, definition }) => ({ term, definition }))] };
}

/** Keep the decoys and topics these cards came with. Decoys join any their terms already have; a topic already there stays. */
export function addExtras(edits: CardEdits, cards: readonly CardPair[]): CardEdits {
  const decoys = decoysOf(cards.map(({ term, decoys: wrong }) => ({ term, wrong })));
  const topics = topicsOf(cards);
  return {
    ...edits,
    ...(decoys.length ? { decoys: mergeDecoys(edits.decoys, decoys) } : {}),
    ...(topics.length ? { topics: mergeTopics(edits.topics, topics) } : {})
  };
}

/** Whether edits change anything about a set's cards. */
export const hasCardEdits = (edits: CardEdits): boolean =>
  Boolean(edits.added?.length || edits.decoys?.length || edits.topics?.length || edits.deleted?.length || Object.keys(edits.changed ?? {}).length);

/**
 * Edits for merged notes that reproduce the union of each source set's
 * effective cards. The merged notes carry every source verbatim, so
 * extraction there yields the unedited cards: those the union changed or
 * dropped become deletions, and union cards extraction does not produce
 * become additions. Callers supply each source's extracted and effective
 * cards (from the server), keeping extraction out of the client bundle. The
 * whole texts are compared: a shortened one could match another set's card.
 */
export function mergedEdits(
  sources: readonly { extracted: readonly StudyCard[]; effective: readonly StudyCard[] }[]
): CardEdits {
  const pairKey = (term: string, definition: string) =>
    `${normalizeAnswer(plain(term))}\u0000${normalizeAnswer(plain(definition))}`;
  const seenTerms = new Set<string>();
  const seenDefinitions = new Set<string>();
  const union: StudyCard[] = [];
  for (const source of sources) {
    for (const card of source.effective.map(withFullText)) {
      const term = normalizeAnswer(plain(card.term));
      const definition = normalizeAnswer(plain(card.definition));
      if (!term || !definition || seenTerms.has(term) || seenDefinitions.has(definition)) continue;
      seenTerms.add(term);
      seenDefinitions.add(definition);
      union.push(card);
    }
  }
  // Extraction over the merged notes keeps only the first card per term and
  // per definition across the whole text, so the derivation must compare
  // against those survivors, not every per-source extracted card.
  const survivors: StudyCard[] = [];
  const survivorTerms = new Set<string>();
  const survivorDefinitions = new Set<string>();
  const seenIds = new Set<string>();
  for (const source of sources) {
    for (const card of source.extracted.map(withFullText)) {
      if (seenIds.has(card.id)) continue;
      seenIds.add(card.id);
      const term = normalizeAnswer(plain(card.term));
      const definition = normalizeAnswer(plain(card.definition));
      if (!term || !definition || survivorTerms.has(term) || survivorDefinitions.has(definition)) continue;
      survivorTerms.add(term);
      survivorDefinitions.add(definition);
      survivors.push(card);
    }
  }
  const unionKeys = new Set(union.map((c) => pairKey(c.term, c.definition)));
  const extractedKeys = new Set(survivors.map((c) => pairKey(c.term, c.definition)));
  const deleted = survivors.filter((c) => !unionKeys.has(pairKey(c.term, c.definition))).map((c) => c.id);
  const added = union
    .filter((c) => !extractedKeys.has(pairKey(c.term, c.definition)))
    .map((c) => ({ term: c.term, definition: c.definition }));
  const decoys = decoysOf(union.map((c) => ({ term: c.term, wrong: c.decoys })));
  const topics = topicsOf(union);
  return {
    ...(deleted.length ? { deleted } : {}),
    ...(added.length ? { added } : {}),
    ...(decoys.length ? { decoys } : {}),
    ...(topics.length ? { topics } : {})
  };
}

/** A safe download name from a set title. */
export function fileStem(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'blanklearn-set'
  );
}

/** Why this set backup should not be downloaded, or null when BlankLearn can restore it again. */
export function setBackupSizeProblem(text: string, limit = MAX_SET_BACKUP_FILE_BYTES): string | null {
  const bytes = new TextEncoder().encode(text).byteLength;
  if (bytes <= limit) return null;
  const mib = Math.ceil(bytes / 1024 / 1024);
  return `This backup is ${mib} MB with its images; the restore limit is 60 MB. Use Settings → Your data → Download backup instead.`;
}

// A cell starting with = + - or @ runs as a formula when the CSV is opened
// in a spreadsheet (CSV injection); the standard mitigation is a leading
// apostrophe, which spreadsheets read as plain text. Re-importing keeps it,
// since an import cannot tell it apart from a typed one.
const csvField = (s: string) => {
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function toCsv(cards: readonly CardPair[]): string {
  return ['term,definition', ...cards.map((c) => `${csvField(c.term)},${csvField(c.definition)}`)].join('\n') + '\n';
}

export function toTsv(cards: readonly CardPair[]): string {
  // TSVs opened in a spreadsheet evaluate formula-leading cells like CSVs.
  const cell = (t: string) => {
    const normal = t.replace(/\r\n?/g, '\n');
    return /^[=+\-@]/.test(normal) ? `'${normal}` : normal;
  };
  const rows = cards.map((c) => [cell(c.term), cell(c.definition)] as const);
  // Plain TSV is the default for Quizlet and BlankLearn files. When a field
  // needs quoting (a quote, tab or line break), quote every field so the
  // spreadsheet dialect can be read back without ambiguity, keeping code
  // blocks and literal quotes intact.
  if (!rows.some((row) => row.some((s) => /["\t\n]/.test(s)))) {
    return rows.map(([term, definition]) => `${term}\t${definition}`).join('\n') + '\n';
  }
  const quoted = (s: string) => `"${s.replace(/"/g, '""')}"`;
  return rows.map(([term, definition]) => `${quoted(term)}\t${quoted(definition)}`).join('\n') + '\n';
}

/** Modes that work on prose, not on a list of cards. */

export const BACKUP_FORMAT = 'blanklearn-set-v1';
export type SetBackup = {
  format: typeof BACKUP_FORMAT;
  title: string;
  sourceMarkdown: string;
  difficulty: number;
  edits: CardEdits;
  cards: CardPair[];
  /** Hand-picked blanks for the notes, when the set has any. Absent in older backups. */
  overrides?: ManualOverrides;
  /** Study progress (known, mastery, review dates, attempts). Absent in older backups. */
  progress?: SetProgress;
  /** Exam plan saved with the set. Absent in older backups. */
  examDate?: string;
  examCapacity?: number;
  /** Stored image payloads used by the cards, keyed by their blanklearn storage keys. */
  media?: Record<string, string>;
};

export function buildBackup(input: {
  title: string;
  sourceMarkdown: string;
  difficulty: number;
  edits: CardEdits;
  cards: readonly StudyCard[];
  overrides?: ManualOverrides;
  progress?: SetProgress;
  examDate?: string;
  examCapacity?: number;
  media?: Record<string, string>;
}): string {
  const backup: SetBackup = {
    format: BACKUP_FORMAT,
    title: input.title,
    sourceMarkdown: input.sourceMarkdown,
    difficulty: input.difficulty,
    edits: input.edits,
    cards: input.cards.map(withFullText).map((c) => ({ term: c.term, definition: c.definition })),
    ...(input.overrides ? { overrides: input.overrides } : {}),
    ...(input.progress ? { progress: input.progress } : {}),
    ...(validExamDate(input.examDate) ? { examDate: validExamDate(input.examDate) } : {}),
    ...(validExamCapacity(input.examCapacity) ? { examCapacity: validExamCapacity(input.examCapacity) } : {}),
    ...(input.media && Object.keys(input.media).length ? { media: input.media } : {})
  };
  return `${JSON.stringify(backup, null, 2)}\n`;
}

/** Change or delete (next = null) one card, as an edit on top of the notes. */
export function editCard(edits: CardEdits, card: StudyCard, next: CardPair | null): CardEdits {
  const out = editCardText(edits, card, next);
  // A card keeps its topic when its term is reworded.
  return next && card.topic && next.term !== card.term ? { ...out, topics: setTopic(setTopic(out.topics, card.term, ''), next.term, card.topic) } : out;
}

function editCardText(edits: CardEdits, card: StudyCard, next: CardPair | null): CardEdits {
  const added = edits.added ?? [];
  const addedIndex = added.findIndex((pair) => addedCardId(pair.term, pair.definition) === card.id);
  if (addedIndex >= 0) {
    const rest = added.filter((_p, i) => i !== addedIndex);
    const nextAdded = next ? [...rest.slice(0, addedIndex), next, ...rest.slice(addedIndex)] : rest;
    // An added card's id comes from its text. Deleting it, or editing it into
    // a different id, retires the old id so stored review history cannot count
    // as due for a card that no longer exists.
    const retired = !next || addedCardId(next.term, next.definition) !== card.id;
    const deleted = retired ? [...new Set([...(edits.deleted ?? []), card.id])] : (edits.deleted ?? []);
    return { ...edits, added: nextAdded, ...(deleted.length ? { deleted } : {}) };
  }
  const changed = { ...(edits.changed ?? {}) };
  delete changed[card.id];
  if (!next) return { ...edits, changed, deleted: [...new Set([...(edits.deleted ?? []), card.id])] };
  return { ...edits, changed: { ...changed, [card.id]: next } };
}

/**
 * `editCard` applied to a whole set's progress. Editing an added card changes
 * its text-derived id, so its star, piles, mastery, review schedule and
 * flashcard rank are carried to the new id instead of being stranded on the
 * retired one. Deleting keeps them dormant for undo, as before.
 */
export function editCardProgress(progress: SetProgress, card: StudyCard, next: CardPair | null): SetProgress {
  const edits = editCard(progress.edits, card, next);
  if (!next) return { ...progress, edits };
  const wasAdded = (progress.edits.added ?? []).some((pair) => addedCardId(pair.term, pair.definition) === card.id);
  if (!wasAdded) return { ...progress, edits };
  const newId = addedCardId(next.term, next.definition);
  if (newId === card.id) return { ...progress, edits };
  const list = (ids: readonly string[]) => ids.map((id) => (id === card.id ? newId : id));
  const record = <T,>(entries: Readonly<Record<string, T>>): Record<string, T> => {
    if (!(card.id in entries)) return entries as Record<string, T>;
    const out = { ...entries };
    const value = out[card.id] as T;
    delete out[card.id];
    if (!(newId in out)) out[newId] = value;
    return out;
  };
  return {
    ...progress,
    edits,
    starred: list(progress.starred),
    known: list(progress.known),
    learning: list(progress.learning),
    mastery: record(progress.mastery),
    review: record(progress.review),
    ...(progress.flashcardOrder ? { flashcardOrder: record(progress.flashcardOrder) } : {})
  };
}

/** Bring back a card deleted from `before`, keeping any edits made since. */
export function undoDelete(edits: CardEdits, card: StudyCard, before: CardEdits): CardEdits {
  const added = (before.added ?? []).find((pair) => addedCardId(pair.term, pair.definition) === card.id);
  if (added) {
    const deleted = (edits.deleted ?? []).filter((id) => id !== card.id);
    return { ...edits, added: [...(edits.added ?? []), added], ...(deleted.length ? { deleted } : { deleted: [] }) };
  }
  const deleted = (edits.deleted ?? []).filter((id) => id !== card.id);
  const changed = before.changed?.[card.id];
  return { ...edits, deleted, ...(changed ? { changed: { ...(edits.changed ?? {}), [card.id]: changed } } : {}) };
}
