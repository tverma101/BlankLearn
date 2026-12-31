/**
 * Card import and export (PRD-10). Pure functions: no DOM, no storage.
 */

import { applyCardEdits, MAX_CARDS, withFullText, type CardEdits, type StudyCard } from '../core/facts';
import { decoysOf } from '../core/card-decoys';
import { topicsOf } from '../core/card-topics';
import { clean, plain } from '../core/card-text';
import { promptStatesAnswer } from '../core/leaks';
import { normalizeAnswer } from '../core/normalize';
import type { ManualOverrides } from '../core/types';
import { progressFrom, type SetProgress } from './studyStore';
import { validExamCapacity, validExamDate } from './exam';
import { validMediaSnapshot } from './media';
import { BACKUP_FORMAT, type CardPair, type SetBackup } from './cardNotes';

export { addCards, BACKUP_FORMAT, buildBackup, editCard, editCardProgress, fileStem, fitFreshCards, isCardOnlyNotes, MAX_SET_BACKUP_FILE_BYTES, mergedEdits, notesFromCards, plainTerm, PROSE_ONLY_MODES, setBackupSizeProblem, toCsv, toTsv, undoDelete } from './cardNotes';
export type { CardPair, SetBackup } from './cardNotes';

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

/**
 * Semicolon cards break at "; " or a trailing ";", and at a bare ";" when
 * the next chunk carries the term separator, so a manual "a - b;c - d" list
 * splits while a semicolon inside one definition ("energy;NADH carrier") stays.
 */
function splitSemicolonCards(text: string, termSep: string): string[] {
  const chunks: string[] = [];
  let from = 0;
  let i = text.indexOf(';');
  while (i >= 0) {
    const next = text[i + 1];
    const nextSemi = text.indexOf(';', i + 1);
    const segment = text.slice(i + 1, nextSemi >= 0 ? nextSemi : text.length);
    if (next === undefined || /\s/.test(next) || (termSep !== '' && segment.includes(termSep))) {
      chunks.push(text.slice(from, i));
      from = i + 1;
    }
    i = nextSemi;
  }
  chunks.push(text.slice(from));
  return chunks;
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
    const source = text.replace(/\r\n?/g, '\n');
    const chunks =
      options.card === 'semicolon'
        ? splitSemicolonCards(source, termSep)
        : source.split(options.card === 'newline' ? '\n' : options.customCard || '\n');
    rows = chunks.map((chunk) => {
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
export function usableImportCards(cards: readonly CardPair[], existing: readonly (CardPair & { fullDefinition?: string })[] = []): { cards: CardPair[]; dropped: number } {
  const seenTerms = new Set<string>();
  const seenDefinitions = new Set<string>();
  // Rows repeating a term or definition the target set already has are dropped on save too.
  for (const card of existing) {
    seenTerms.add(normalizeAnswer(plain(card.term)));
    seenDefinitions.add(normalizeAnswer(plain(card.fullDefinition ?? card.definition)));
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
  const decoys = decoysOf(edits.decoys);
  if (decoys.length) out.decoys = decoys;
  const topics = topicsOf(edits.topics);
  if (topics.length) out.topics = topics;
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

export function editProblem(shown: readonly StudyCard[], card: StudyCard, next: CardPair): string | null {
  if (overFieldLimit(next)) return FIELD_LIMIT_PROBLEM;
  const cards = shown.map(withFullText);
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
  if (cards.some((c) => key(withFullText(c).definition) === key(next.definition))) return 'Another card already uses this definition.';
  return null;
}
