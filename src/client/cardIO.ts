/**
 * Card import and export (PRD-10). Pure functions: no DOM, no storage.
 */

import { addedCardId, applyCardEdits, MAX_CARDS, type CardEdits, type StudyCard } from '../core/facts';
import { clean, plain } from '../core/card-text';
import { promptStatesAnswer } from '../core/leaks';
import { normalizeAnswer } from '../core/normalize';
import type { ManualOverrides } from '../core/types';
import { progressFrom, type SetProgress } from './studyStore';
import { validExamCapacity, validExamDate } from './exam';
import { validMediaSnapshot } from './media';

export type CardPair = { term: string; definition: string };

/** Largest single-set backup file the importer reads. Whole-library backups are restored from Settings instead. */
export const MAX_SET_BACKUP_FILE_BYTES = 60 * 1024 * 1024;

/** Why this set backup should not be downloaded, or null when BlankLearn can restore it again. */
export function setBackupSizeProblem(text: string, limit = MAX_SET_BACKUP_FILE_BYTES): string | null {
  const bytes = new TextEncoder().encode(text).byteLength;
  if (bytes <= limit) return null;
  const mib = Math.ceil(bytes / 1024 / 1024);
  return `This backup is ${mib} MB with its images; the restore limit is 60 MB. Use Settings → Your data → Download backup instead.`;
}

/** A term as compared for duplicates: no bold markers, case and spacing folded. */
export const plainTerm = (s: string) => normalizeAnswer(s.replace(/\*\*|__/g, ''));
export type TermSeparator = 'tab' | 'comma' | 'custom';
export type CardSeparator = 'newline' | 'semicolon' | 'custom';
export type ImportOptions = {
  term: TermSeparator;
  card: CardSeparator;
  customTerm?: string;
  customCard?: string;
};

/** Split CSV into rows of fields: quoted fields may hold commas, quotes ("") and newlines. */
export function parseCsv(text: string, delimiter = ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = 0;
  const src = text.replace(/\r\n?/g, '\n');
  while (i < src.length) {
    const ch = src[i] as string;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && field.trim() === '') {
      quoted = true;
      field = '';
      i += 1;
      continue;
    }
    if (src.startsWith(delimiter, i)) {
      row.push(field);
      field = '';
      i += delimiter.length;
      continue;
    }
    if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/**
 * Real spreadsheets quote fields that span lines, unlike Quizlet and
 * BlankLearn's plain TSV exports. Only infer that dialect when every
 * nonblank row is a strict two-column record and an enclosed field actually
 * spans lines. A tab on a continuation line could be the next plain TSV
 * card, so refuse that ambiguous inference rather than eating a card.
 */
function multilineSpreadsheetTsv(src: string): string[][] | null {
  if (!src.includes('"')) return null;
  const rows: string[][] = [];
  let row: string[] = [];
  let multiline = false;
  let allQuoted = true;
  let rowQuoted = true;
  let quotedSpecial = false;
  let escapedQuote = false;
  let ambiguous = false;
  let i = 0;
  while (i < src.length) {
    let field = '';
    if (src[i] === '"') {
      i += 1;
      let continuation = false;
      let hadTab = false;
      let closed = false;
      while (i < src.length) {
        const ch = src[i]!;
        i += 1;
        if (ch === '"') {
          if (src[i] === '"') {
            field += '"';
            escapedQuote = true;
            i += 1;
            continue;
          }
          closed = true;
          break;
        }
        if (ch === '\n') {
          continuation = true;
          multiline = true;
        } else if (ch === '\t') {
          hadTab = true;
        }
        field += ch;
      }
      if (!closed || (i < src.length && src[i] !== '\t' && src[i] !== '\n')) return null;
      if (continuation && hadTab) ambiguous = true;
      if (hadTab) quotedSpecial = true;
    } else {
      rowQuoted = false;
      const start = i;
      while (i < src.length && src[i] !== '\t' && src[i] !== '\n') {
        // A quote in an unquoted cell means this may be literal-quote TSV.
        if (src[i] === '"') return null;
        i += 1;
      }
      field = src.slice(start, i);
    }
    row.push(field);
    if (src[i] === '\t') {
      if (row.length !== 1) return null;
      i += 1;
      // Retain the empty last field if the file ends after a tab.
      if (i === src.length) row.push('');
      else continue;
    }
    if (row.length === 2) {
      rows.push(row);
      allQuoted = allQuoted && rowQuoted;
    } else if (row.length !== 1 || row[0]?.trim()) return null;
    row = [];
    rowQuoted = true;
    i += 1;
  }
  // Ambiguous literal-quote TSV (a quote that ends on what is actually the
  // next card's term line) must stay plain. Our own quoted export quotes every
  // field, so it is unambiguous.
  if (ambiguous && !allQuoted) return null;
  return multiline || (allQuoted && (quotedSpecial || escapedQuote)) ? rows : null;
}

const HEADER = /^(term|front|question|word)$/i;

/** Parse pasted or uploaded cards. Lines without both sides are counted as skipped. */
/** Longest term or definition a card keeps, from import or AI. */
export const MAX_CARD_FIELD = 1_000;

/** A card field as import stores it: whitespace (pasted line breaks too) collapsed outside code blocks, trimmed, clipped. */
export function cleanCardField(s: string): string {
  // Clip by character, not by UTF-16 unit, so an emoji at the boundary is
  // kept whole instead of leaving a lone surrogate half behind.
  return [...clean(s)].slice(0, MAX_CARD_FIELD).join('');
}

export function parseImport(text: string, options: ImportOptions): { cards: CardPair[]; skipped: number } {
  const termSep = options.term === 'tab' ? '\t' : options.term === 'comma' ? ',' : options.customTerm || '\t';
  let rows: string[][];
  if (options.card === 'newline' && options.term === 'comma') {
    rows = parseCsv(text, termSep);
  } else if (options.card === 'newline' && options.term === 'tab') {
    // Preserve literal quotes for plain Quizlet/BlankLearn TSV. A spreadsheet
    // may instead export a strict quoted multiline record.
    const src = text.replace(/\r\n?/g, '\n');
    rows = multilineSpreadsheetTsv(src) ?? src.split('\n').map((line) => line.split('\t'));
  } else {
    const cardSep = options.card === 'newline' ? '\n' : options.card === 'semicolon' ? ';' : options.customCard || '\n';
    rows = text
      .replace(/\r\n?/g, '\n')
      .split(cardSep)
      .map((chunk) => {
        const at = chunk.indexOf(termSep);
        return at < 0 ? [chunk] : [chunk.slice(0, at), chunk.slice(at + termSep.length)];
      });
  }
  const cards: CardPair[] = [];
  let skipped = 0;
  let firstContentRow = true;
  rows.forEach((fields) => {
    const [rawTerm = '', ...rest] = fields;
    const term = cleanCardField(rawTerm);
    const definition = cleanCardField(rest.join(termSep));
    if (!term && !definition) return;
    // A CSV header row ("term,definition") is not a card. Leading blank
    // lines do not stop it being the first row.
    const isFirstContentRow = firstContentRow;
    firstContentRow = false;
    if (isFirstContentRow && HEADER.test(term) && /^(definition|back|answer|meaning)$/i.test(definition)) return;
    if (!term || !definition) {
      skipped += 1;
      return;
    }
    cards.push({ term, definition });
  });
  return { cards, skipped };
}

/**
 * The rows an import would actually keep on save: the same drops the server
 * makes — a card that states its own answer, or a repeated term or definition.
 */
export function usableImportCards(cards: readonly CardPair[], existing: readonly CardPair[] = []): { cards: CardPair[]; dropped: number } {
  const seenTerms = new Set<string>();
  const seenDefinitions = new Set<string>();
  // Rows repeating a term or definition the target set already has are dropped on save too.
  for (const card of existing) {
    seenTerms.add(normalizeAnswer(plain(card.term)));
    seenDefinitions.add(normalizeAnswer(plain(card.definition)));
  }
  const kept: CardPair[] = [];
  for (const card of cards) {
    const term = normalizeAnswer(plain(card.term));
    const definition = normalizeAnswer(plain(card.definition));
    if (!term || !definition || seenTerms.has(term) || seenDefinitions.has(definition)) continue;
    if (promptStatesAnswer(plain(card.definition), plain(card.term)) || promptStatesAnswer(plain(card.term), plain(card.definition))) continue;
    seenTerms.add(term);
    seenDefinitions.add(definition);
    kept.push(card);
  }
  return { cards: kept, dropped: cards.length - kept.length };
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

/** Modes that work on prose, not on a list of cards. */
export const PROSE_ONLY_MODES = ['blanks', 'recall'] as const;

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
    cards: input.cards.map((c) => ({ term: c.term, definition: c.definition })),
    ...(input.overrides ? { overrides: input.overrides } : {}),
    ...(input.progress ? { progress: input.progress } : {}),
    ...(validExamDate(input.examDate) ? { examDate: validExamDate(input.examDate) } : {}),
    ...(validExamCapacity(input.examCapacity) ? { examCapacity: validExamCapacity(input.examCapacity) } : {}),
    ...(input.media && Object.keys(input.media).length ? { media: input.media } : {})
  };
  return `${JSON.stringify(backup, null, 2)}\n`;
}

/** Hand-picked blank ranges that fit these notes; anything else is dropped, as when a recent set is read. */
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

function mediaOf(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const entries = Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([key, row]) => validMediaSnapshot(key, row)));
  return Object.keys(entries).length ? (entries as Record<string, string>) : undefined;
}

/** A savable set's notes are at most 100 KB of bytes (at most that many characters); anything far past it is not a real backup. */
const MAX_BACKUP_SOURCE_CHARS = 200_000;
/** Edit lists in a real backup stay near the 200-card cap; count-capped here so applying them stays prompt. */
const MAX_BACKUP_EDITS = 1_000;

/** One card row from a backup, or null when it is not a pair of non-empty strings. Fields are clipped like an import. */
function backupPair(value: unknown): CardPair | null {
  if (!value || typeof value !== 'object') return null;
  const pair = value as Partial<CardPair>;
  if (typeof pair.term !== 'string' || typeof pair.definition !== 'string') return null;
  const term = pair.term.trim();
  const definition = pair.definition.trim();
  if (!term || !definition) return null;
  return { term: [...term].slice(0, MAX_CARD_FIELD).join(''), definition: [...definition].slice(0, MAX_CARD_FIELD).join('') };
}

function editsOf(value: unknown): CardEdits {
  if (!value || typeof value !== 'object') return {};
  const edits = value as Record<string, unknown>;
  const out: CardEdits = {};
  if (Array.isArray(edits.added)) {
    out.added = edits.added
      .map(backupPair)
      .filter((pair): pair is CardPair => pair !== null)
      .slice(0, MAX_BACKUP_EDITS);
  }
  if (edits.changed && typeof edits.changed === 'object' && !Array.isArray(edits.changed)) {
    const changed = Object.entries(edits.changed as Record<string, unknown>)
      .flatMap(([id, row]) => {
        const pair = backupPair(row);
        return pair ? [[id, pair] as const] : [];
      })
      .slice(0, MAX_BACKUP_EDITS);
    out.changed = Object.fromEntries(changed);
  }
  if (Array.isArray(edits.deleted)) {
    out.deleted = edits.deleted.filter((id): id is string => typeof id === 'string').slice(0, MAX_BACKUP_EDITS);
  }
  return out;
}

/** Read a set backup, or null when the text is not one. */
export function parseBackup(text: string): SetBackup | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<SetBackup>;
  if (
    v.format !== BACKUP_FORMAT ||
    typeof v.sourceMarkdown !== 'string' ||
    !v.sourceMarkdown.trim() ||
    v.sourceMarkdown.length > MAX_BACKUP_SOURCE_CHARS
  ) {
    return null;
  }
  const examDate = validExamDate(v.examDate);
  const examCapacity = validExamCapacity(v.examCapacity);
  return {
    format: BACKUP_FORMAT,
    title: typeof v.title === 'string' ? v.title : '',
    sourceMarkdown: v.sourceMarkdown,
    difficulty: typeof v.difficulty === 'number' && Number.isFinite(v.difficulty) ? Math.min(100, Math.max(0, Math.round(v.difficulty))) : 45,
    edits: editsOf(v.edits),
    cards: Array.isArray(v.cards) ? v.cards.map(backupPair).filter((c): c is CardPair => c !== null).slice(0, MAX_CARDS) : [],
    ...(overridesOf(v.overrides, v.sourceMarkdown.length) ? { overrides: overridesOf(v.overrides, v.sourceMarkdown.length) } : {}),
    ...(v.progress && typeof v.progress === 'object' ? { progress: progressFrom(v.progress) } : {}),
    ...(examDate ? { examDate } : {}),
    ...(examCapacity ? { examCapacity } : {}),
    ...(mediaOf(v.media) ? { media: mediaOf(v.media) } : {})
  };
}

/** Change or delete (next = null) one card, as an edit on top of the notes. */
export function editCard(edits: CardEdits, card: StudyCard, next: CardPair | null): CardEdits {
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

/**
 * Why changing `card` to `next` would drop it or another card from the set,
 * or null when the edit is safe to save. It applies the change to the set's
 * current cards with the same rules the server uses (`applyCardEdits`), so an
 * edit that states its own answer or reuses another card's term or definition
 * is caught before it is saved.
 */
/** Terms and definitions the server accepts: at most MAX_CARD_FIELD characters each. */
const overFieldLimit = (pair: CardPair) =>
  [...pair.term].length > MAX_CARD_FIELD || [...pair.definition].length > MAX_CARD_FIELD;
const FIELD_LIMIT_PROBLEM = `A term or definition is limited to ${MAX_CARD_FIELD.toLocaleString('en')} characters.`;

export function editProblem(cards: readonly StudyCard[], card: StudyCard, next: CardPair): string | null {
  if (overFieldLimit(next)) return FIELD_LIMIT_PROBLEM;
  const after = applyCardEdits(cards, { changed: { [card.id]: next } });
  if (after.length === cards.length && after.some((c) => c.id === card.id)) return null;
  const term = plain(next.term);
  const definition = plain(next.definition);
  if (promptStatesAnswer(definition, term)) return 'The definition gives away the term.';
  if (promptStatesAnswer(term, definition)) return 'The term gives away the definition.';
  const key = (s: string) => normalizeAnswer(plain(s));
  const others = cards.filter((c) => c.id !== card.id);
  if (others.some((c) => key(c.term) === key(next.term))) return 'Another card already uses this term.';
  if (others.some((c) => key(c.definition) === key(next.definition))) return 'Another card already uses this definition.';
  return 'This change would remove a card from the set.';
}

/**
 * Why adding `next` to `cards` would drop it on save — the same rules
 * `editProblem` applies to edits — or null when it can be added. `room` is
 * how many more cards the set can take, when the caller knows it.
 */
export function addProblem(cards: readonly StudyCard[], next: CardPair, room?: number): string | null {
  if (room !== undefined && room <= 0) return `This set is at the ${MAX_CARDS}-card limit.`;
  const term = plain(next.term);
  const definition = plain(next.definition);
  if (!term.trim() || !definition.trim()) return 'A card needs a term and a definition.';
  if (overFieldLimit(next)) return FIELD_LIMIT_PROBLEM;
  if (promptStatesAnswer(definition, term)) return 'The definition gives away the term.';
  if (promptStatesAnswer(term, definition)) return 'The term gives away the definition.';
  const key = (s: string) => normalizeAnswer(plain(s));
  if (cards.some((c) => key(c.term) === key(next.term))) return 'Another card already uses this term.';
  if (cards.some((c) => key(c.definition) === key(next.definition))) return 'Another card already uses this definition.';
  return null;
}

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
  return { ...edits, added: [...(edits.added ?? []), ...cards] };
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

/**
 * Edits for merged notes that reproduce the union of each source set's
 * effective cards. The merged notes carry every source verbatim, so
 * extraction there yields the unedited cards: those the union changed or
 * dropped become deletions, and union cards extraction does not produce
 * become additions. Callers supply each source's extracted and effective
 * cards (from the server), keeping extraction out of the client bundle.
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
    for (const card of source.effective) {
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
    for (const card of source.extracted) {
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
  return {
    ...(deleted.length ? { deleted } : {}),
    ...(added.length ? { added } : {})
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
