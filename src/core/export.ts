import type { BlankHint, EngineResult, SourceRange } from './types.js';

/**
 * Anki cloze export.
 *
 * Primary input is an `EngineResult`: its `clozeMarkdown` placeholders
 * (`⟦BL000001⟧`) are replaced with `{{cN::answer}}` deletions using each
 * internal blank's hidden answer. For flexibility this also accepts a plain
 * `{ clozeMarkdown?, sourceMarkdown?, blanks }` object, or
 * `(sourceMarkdown, blanks)` which splices answers into the source ranges
 * (recovering the answer text from the source when a public blank has none).
 *
 * Math and other Markdown outside the answers themselves are passed through
 * verbatim. Inside an answer, the sequences Anki would misparse are escaped
 * with HTML entities (which Anki fields render back correctly):
 * - `::` (would be read as the hint separator) -> `:&#58;`
 * - a `}` that would close the deletion early (`}}`, or a trailing `}` such
 *   as in `\text{H}_2\text{O}`) -> `&#125;`
 * - a `{` immediately followed by another `{` -> `&#123;`
 * Ordinary math answers such as `$\text{H}_2\text{O}$` or `$x^{2}$` contain
 * none of those at a dangerous position and are exported verbatim.
 *
 * Literal placeholder-shaped text in the source is never interpreted as a
 * deletion. A token resolves by blank id or numeric suffix; ordinal fallback
 * is only used when every blank id is non-numeric and the token/blank counts
 * match exactly. This keeps generated numeric ids from ever claiming a
 * literal `⟦BL000001⟧` the source already contained.
 */

export type AnkiExportOptions = {
  /** Append `::Hint: X… (N chars)` when a blank hint carries a first letter. Default false. */
  includeHints?: boolean;
  /**
   * 'sequential' (default): every blank gets its own number (c1, c2, ...).
   * 'byAnswer': blanks sharing the identical answer text share a number.
   */
  numbering?: 'sequential' | 'byAnswer';
};

export type AnkiExportBlank = {
  blankId: string;
  answer?: string;
  normalizedAnswer?: string;
  range?: SourceRange;
  hint?: BlankHint;
  [key: string]: unknown;
};

export type AnkiExportInput = {
  clozeMarkdown?: string;
  sourceMarkdown?: string;
  blanks: readonly AnkiExportBlank[];
};

const PLACEHOLDER_RE = /⟦BL(\d{6})⟧/g;

function isValidRange(
  range: SourceRange | undefined,
  sourceLength: number,
): range is SourceRange {
  return (
    range !== undefined &&
    Number.isFinite(range.start) &&
    Number.isFinite(range.end) &&
    range.start >= 0 &&
    range.end > range.start &&
    range.end <= sourceLength
  );
}

function resolveAnswerText(
  blank: AnkiExportBlank,
  sourceMarkdown: string | undefined,
): string {
  if (typeof blank.answer === 'string' && blank.answer !== '') return blank.answer;
  if (
    sourceMarkdown !== undefined &&
    blank.range !== undefined &&
    isValidRange(blank.range, sourceMarkdown.length)
  ) {
    const sliced = sourceMarkdown.slice(blank.range.start, blank.range.end);
    if (sliced !== '') return sliced;
  }
  if (typeof blank.normalizedAnswer === 'string') return blank.normalizedAnswer;
  return '';
}

function escapeAnkiClozeAnswer(answer: string): string {
  let s = answer.replace(/\s+/g, ' ').trim();
  s = s.replace(/::/g, ':&#58;');
  s = s.replace(/\{(?=\{)/g, '&#123;');
  s = s.replace(/\}(?=\}|$)/g, '&#125;');
  return s;
}

/**
 * The learner's own text may itself contain Anki cloze syntax
 * (`{{c1::target}}` as a syntax example). Left alone, Anki would parse it as a
 * deletion, nesting it inside the one this export writes (#373). Escaping the
 * brace pairs as HTML entities shows the literal text instead; the answer side
 * gets the same treatment from escapeAnkiClozeAnswer.
 */
function escapeLiteralCloze(text: string): string {
  return text.replace(/\{(?=\{)/g, '&#123;').replace(/\}(?=\}|$)/g, '&#125;');
}

function clozeForBlank(
  blank: AnkiExportBlank,
  answerText: string,
  clozeNumber: number,
  options: AnkiExportOptions,
): string {
  const escaped = escapeAnkiClozeAnswer(answerText);
  let hintPart = '';
  if (options.includeHints === true && blank.hint?.firstLetter) {
    const firstLetter = [...blank.hint.firstLetter][0] ?? '';
    if (firstLetter !== '') {
      hintPart = `::Hint: ${firstLetter}\u2026 (${blank.hint.length} chars)`;
    }
  }
  return `{{c${clozeNumber}::${escaped}${hintPart}}}`;
}

function computeClozeNumbers(
  answerTexts: readonly string[],
  numbering: 'sequential' | 'byAnswer',
): number[] {
  if (numbering !== 'byAnswer') {
    return answerTexts.map((_v, i) => i + 1);
  }
  const byAnswer = new Map<string, number>();
  return answerTexts.map((text) => {
    let n = byAnswer.get(text);
    if (n === undefined) {
      n = byAnswer.size + 1;
      byAnswer.set(text, n);
    }
    return n;
  });
}

function digitsOfBlankId(blankId: string): string | null {
  const withBl = /BL(\d{6})/.exec(blankId);
  if (withBl) return withBl[1] ?? null;
  const trailing = /(\d+)\s*$/.exec(blankId);
  if (!trailing) return null;
  const n = Number.parseInt(trailing[1] as string, 10);
  return Number.isFinite(n) ? String(n).padStart(6, '0') : null;
}

/**
 * Resolve each distinct placeholder to its blank index without guessing by
 * ordinal position when any blank has a numeric id. The fallback exists only
 * for legacy/foreign blank-id schemes, and only for an exact one-to-one
 * token/blank count. An unmatched literal token is deliberately left alone.
 */
function buildPlaceholderLookup(
  clozeMarkdown: string,
  blanks: readonly AnkiExportBlank[],
): Map<string, number> {
  const tokens = [
    ...new Set([...clozeMarkdown.matchAll(PLACEHOLDER_RE)].map((match) => match[0])),
  ];
  const byBlankId = new Map<string, number>();
  blanks.forEach((blank, i) => {
    if (!byBlankId.has(blank.blankId)) byBlankId.set(blank.blankId, i);
  });
  const hasNumericIds = blanks.some(
    (blank) => digitsOfBlankId(blank.blankId) !== null,
  );
  const allowOrdinalFallback = !hasNumericIds && tokens.length === blanks.length;
  const lookup = new Map<string, number>();

  tokens.forEach((token, ordinal) => {
    const digits = /⟦BL(\d{6})⟧/.exec(token)?.[1] ?? '';
    const num = Number.parseInt(digits, 10);
    let idx: number | undefined;

    for (const form of [`BL${digits}`, `BL${num}`, digits, String(num)]) {
      const found = byBlankId.get(form);
      if (found !== undefined) {
        idx = found;
        break;
      }
    }
    if (idx === undefined) {
      for (let i = 0; i < blanks.length; i += 1) {
        if (digitsOfBlankId((blanks[i] as AnkiExportBlank).blankId) === digits) {
          idx = i;
          break;
        }
      }
    }
    if (idx === undefined && allowOrdinalFallback && ordinal < blanks.length) {
      idx = ordinal;
    }
    if (idx !== undefined) lookup.set(token, idx);
  });

  return lookup;
}

function exportFromClozeMarkdown(
  clozeMarkdown: string,
  blanks: readonly AnkiExportBlank[],
  answerTexts: readonly string[],
  clozeNumbers: readonly number[],
  options: AnkiExportOptions,
): string {
  const lookup = buildPlaceholderLookup(clozeMarkdown, blanks);

  return escapeLiteralCloze(clozeMarkdown).replace(PLACEHOLDER_RE, (token) => {
    const idx = lookup.get(token);
    if (idx === undefined) return token;
    return clozeForBlank(
      blanks[idx] as AnkiExportBlank,
      answerTexts[idx] as string,
      clozeNumbers[idx] as number,
      options,
    );
  });
}

function exportFromSourceRanges(
  sourceMarkdown: string,
  blanks: readonly AnkiExportBlank[],
  answerTexts: readonly string[],
  clozeNumbers: readonly number[],
  options: AnkiExportOptions,
): string {
  const indexed = blanks
    .map((blank, i) => ({ blank, i }))
    .filter(({ blank }) => isValidRange(blank.range, sourceMarkdown.length))
    .sort((a, b) => {
      const aStart = (a.blank.range as SourceRange).start;
      const bStart = (b.blank.range as SourceRange).start;
      return aStart === bStart ? a.i - b.i : aStart - bStart;
    });

  let out = '';
  let cursor = 0;
  for (const { blank, i } of indexed) {
    const range = blank.range as SourceRange;
    // Overlapping later blanks are skipped: the earliest blank covering a
    // span wins, keeping the output deterministic.
    if (range.start < cursor) continue;
    out += escapeLiteralCloze(sourceMarkdown.slice(cursor, range.start));
    out += clozeForBlank(
      blank,
      answerTexts[i] as string,
      clozeNumbers[i] as number,
      options,
    );
    cursor = range.end;
  }
  out += escapeLiteralCloze(sourceMarkdown.slice(cursor));
  return out;
}

export function exportAnkiCloze(
  engineResult: EngineResult,
  options?: AnkiExportOptions,
): string;
export function exportAnkiCloze(
  input: AnkiExportInput,
  options?: AnkiExportOptions,
): string;
export function exportAnkiCloze(
  sourceMarkdown: string,
  blanks: readonly AnkiExportBlank[],
  options?: AnkiExportOptions,
): string;
export function exportAnkiCloze(...args: unknown[]): string {
  let clozeMarkdown: string | undefined;
  let sourceMarkdown: string | undefined;
  let blanks: readonly AnkiExportBlank[] = [];
  let options: AnkiExportOptions = {};

  const [first, second, third] = args;

  if (typeof first === 'string') {
    sourceMarkdown = first;
    if (!Array.isArray(second)) {
      throw new TypeError(
        'exportAnkiCloze(sourceMarkdown, blanks) requires a blanks array.',
      );
    }
    blanks = second as AnkiExportBlank[];
    if (third && typeof third === 'object' && !Array.isArray(third)) {
      options = third as AnkiExportOptions;
    }
  } else if (first && typeof first === 'object') {
    const obj = first as AnkiExportInput;
    if (typeof obj.clozeMarkdown === 'string') clozeMarkdown = obj.clozeMarkdown;
    if (typeof obj.sourceMarkdown === 'string') sourceMarkdown = obj.sourceMarkdown;
    blanks = Array.isArray(obj.blanks) ? obj.blanks : [];
    if (second && typeof second === 'object' && !Array.isArray(second)) {
      options = second as AnkiExportOptions;
    }
  } else {
    throw new TypeError(
      'exportAnkiCloze requires an EngineResult, an export input object, or (sourceMarkdown, blanks).',
    );
  }

  const usableBlanks = blanks.filter(
    (b) => b !== null && typeof b === 'object',
  ) as AnkiExportBlank[];
  const answerTexts = usableBlanks.map((blank) =>
    resolveAnswerText(blank, sourceMarkdown),
  );
  const clozeNumbers = computeClozeNumbers(
    answerTexts,
    options.numbering === 'byAnswer' ? 'byAnswer' : 'sequential',
  );

  if (clozeMarkdown !== undefined && clozeMarkdown !== '') {
    return exportFromClozeMarkdown(
      clozeMarkdown,
      usableBlanks,
      answerTexts,
      clozeNumbers,
      options,
    );
  }
  if (sourceMarkdown !== undefined) {
    return exportFromSourceRanges(
      sourceMarkdown,
      usableBlanks,
      answerTexts,
      clozeNumbers,
      options,
    );
  }
  if (clozeMarkdown !== undefined) return clozeMarkdown;
  throw new TypeError(
    'exportAnkiCloze requires clozeMarkdown (with blanks) or sourceMarkdown (with blank ranges).',
  );
}
