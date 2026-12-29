import type { IllustrativeSpan, ParsedBlock, ParsedTextNode } from './internal.js';
import type { SourceRange } from './types.js';
import { buildRangeIndex } from './ranges.js';

/**
 * Deterministic detection of illustrative content: worked examples, sample
 * problems/answers, "for example" sentences, `e.g.` parentheticals, and
 * "such as ..." enumerations.
 *
 * The product rule is asymmetric on purpose: leaving a key term unblanked is
 * a small quality loss, while blanking an illustrative example teaches
 * nothing and corrupts the guide. Every heuristic here therefore errs
 * toward preserving content when the context is ambiguous.
 *
 * Detection is structural, not statistical, so identical input always
 * produces identical spans:
 * - a heading whose first word is Example/Sample/Illustration/Demo protects
 *   that whole section until the next heading of the same or higher level;
 * - a References/Bibliography/Works cited heading protects that whole section
 *   the same way: bibliographic entries are pointers to sources, not study
 *   content, and must never be blanked or carded;
 * - a block that starts with an example/sample label ("Example 1:",
 *   "Sample problem:", "e.g.", "For example,") protects that whole block;
 * - an example marker inside a sentence protects the whole sentence when it
 *   opens the sentence, otherwise just the illustrative clause (through a
 *   parenthetical close, list-ending verb, or sentence end).
 */

const EXAMPLE_LABEL =
  '(?:examples?|samples?|illustrations?|demonstrations?|demos?)';
const LABEL_KINDS =
  '(?:problem|question|scenario|case|text|passage|sentence|paragraph|answer|solution)';

const HEADING_EXAMPLE_RE = new RegExp(
  `^[ \\t]*(?:(?:worked|annotated|full|guided|simple|concrete|classic|following)[ \\t]+)*${EXAMPLE_LABEL}\\b`,
  'i',
);

/** Bibliographic headings introduce source lists, not material to learn. The
 * match is whole-heading and deliberately narrow: `Reference values` and
 * `Sources of error` stay ordinary content. */
const HEADING_REFERENCE_RE = new RegExp(
  '^[ \\t]*(?:(?:chapter|unit|section|part|module)[ \\t]+[0-9ivx]+[.:)]?[ \\t]*)?' +
    '(?:references?|bibliography|works[ \\t]+cited|literature[ \\t]+cited|' +
    'citations?|sources|further[ \\t]+reading)[ \\t]*:?[ \\t]*$',
  'i',
);

/** Whether a heading makes its whole section examples or sources, so nothing under it is studied. */
export const setsSectionAside = (heading: string): boolean => HEADING_EXAMPLE_RE.test(heading) || HEADING_REFERENCE_RE.test(heading);

const BLOCK_LABEL_RE = new RegExp(
  `^[ \\t]*(?:(?:worked|annotated|full|guided|simple|concrete|classic|following)[ \\t]+)*` +
    `${EXAMPLE_LABEL}(?:[ \\t]+${LABEL_KINDS})?[ \\t]*(?:#?\\d+(?:\\.\\d+)*)?[ \\t]*` +
    '(?:[:：.\\-–—]|\\r?\\n|$)',
  'i',
);

const BLOCK_MARKER_RE =
  /^[ \t]*(?:for\s+(?:a\s+)?(?:simple\s+|concrete\s+|classic\s+|quick\s+|common\s+|familiar\s+)?example|for\s+instance|e\.g\.|e\.g\b|eg\.|eg\b|such\s+as|to\s+illustrate|as\s+an\s+illustration|case\s+in\s+point)\b/i;

const HYPOTHETICAL_RE = /^[ \t]*(?:suppose|imagine|consider)\b/i;

/** A pointer predicate says where a subject is discussed, not what it means.
 * Only a pointer verb followed by a document location (or `in detail/passing`)
 * qualifies, so ordinary descriptions such as `covered in proteins` and
 * `described by an equation` stay ordinary facts. */
const POINTER_VERBS =
  'discussed|mentioned|described|covered|listed|shown|noted|detailed|outlined|summari[sz]ed|explained|introduced|presented|defined';
const POINTER_TARGET = new RegExp(
  `^(?:in|on)\\s+(?:detail|depth|passing|(?:(?:the|this|that|a|an|my|our|your)\\s+)?` +
    `(?:(?:next|previous|following|preceding|later|earlier|above|below)\\s+)?` +
    `(?:chapter|section|part|unit|lesson|lecture|module|appendix|footnote|figure|table|diagram|text|book|notes?|article|paper|guide|summary|introduction|overview|course|class|reading|reference|bibliography|index|glossary))\\b` +
    `|^(?:below|above|later|earlier|elsewhere|here)\\b`,
  'iu',
);
const POINTER_VERB = new RegExp(`^(?:${POINTER_VERBS})\\b`, 'iu');
const ANY_POINTER_VERB = new RegExp(`\\b(?:${POINTER_VERBS})\\b`, 'iu');
const LINKING_VERB = /\b(?:is|are|was|were|becomes?|remains?|seems?)\s+/giu;

/** Clause openers that make the following predicate dependant. A pointer
 * predicate inside one (`When light is available, …`) does not make the
 * sentence a cross-reference; the main clause decides. */
const SUBORDINATE_STARTERS = new Set([
  'after', 'although', 'as', 'because', 'before', 'if', 'once', 'since',
  'though', 'unless', 'until', 'when', 'where', 'whereas', 'whether', 'while',
  'which', 'who', 'whom', 'whose',
]);

/** Split at top-level commas and semicolons, ignoring brackets. */
function sentenceClauses(sentence: string): string[] {
  const clauses: string[] = [];
  let start = 0;
  let depth = 0;
  for (let i = 0; i < sentence.length; i += 1) {
    const ch = sentence[i];
    if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if ((ch === ',' || ch === ';') && depth === 0) {
      clauses.push(sentence.slice(start, i));
      start = i + 1;
    }
  }
  clauses.push(sentence.slice(start));
  return clauses;
}

function isSubordinateClause(clause: string): boolean {
  const first = /^[\s"'“”‘’«»]*([\p{L}]+)/u.exec(clause)?.[1]?.toLowerCase() ?? '';
  return SUBORDINATE_STARTERS.has(first);
}

export function isPointerDefinition(definition: string): boolean {
  // Sentence-form facts keep the linking verb in their predicate text
  // (`is discussed in Chapter 4`), while definition splits consume it.
  const text = definition
    .trim()
    .replace(/^(?:is|are|was|were|becomes?|remains?|seems?)\s+/iu, '');
  const verb = POINTER_VERB.exec(text);
  if (!verb) return false;
  return POINTER_TARGET.test(text.slice(verb[0].length).trimStart());
}

/** A sentence is navigation only when its main-clause predicates are all
 * pointers. A real definition before or after a pointer (`is defined as … and
 * is discussed in …`) keeps its card and blanks; a pointer inside a dependant
 * clause (`When light is available, … is discussed in Chapter 2`) does not
 * hide the main-clause pointer. */
export function isPointerSentence(sentence: string): boolean {
  if (!ANY_POINTER_VERB.test(sentence)) return false;
  let pointer = false;
  for (const clause of sentenceClauses(sentence)) {
    if (isSubordinateClause(clause)) continue;
    for (const link of clause.matchAll(LINKING_VERB)) {
      const rest = clause.slice((link.index ?? 0) + link[0].length);
      if (isPointerDefinition(rest)) pointer = true;
      else return false;
    }
  }
  return pointer;
}

/** Row-label columns carry no subject matter. They are protected only when
 * the same table has an Example/Sample column, so an ordinary notes table keeps
 * its first column blankable. */
const STRUCTURAL_TABLE_COLUMN_RE = /^(?:#|no\.?|number|step|index|row)$/i;

const SENTENCE_MARKERS: ReadonlyArray<{
  re: RegExp;
  scope: 'clause' | 'sentence';
}> = [
  {
    re: /\bfor\s+(?:a\s+)?(?:simple\s+|concrete\s+|classic\s+|quick\s+|common\s+|familiar\s+)?example\b/i,
    scope: 'sentence',
  },
  { re: /\bfor\s+instance\b/i, scope: 'sentence' },
  { re: /\b(?:e\.g\.|e\.g\b|eg\.|eg\b)/i, scope: 'clause' },
  { re: /\bsuch\s+as\b/i, scope: 'clause' },
  { re: /\bto\s+illustrate\b/i, scope: 'sentence' },
  { re: /\bas\s+an\s+illustration\b/i, scope: 'sentence' },
  { re: /\bcase\s+in\s+point\b/i, scope: 'sentence' },
  {
    re: /\bexamples?\s+(?:include|includes|are|is|can\s+be|might\s+be|would\s+be)\b/i,
    scope: 'sentence',
  },
  {
    re: /\b(?:common|typical|familiar|everyday|classic)\s+(?:\w+\s+){0,3}(?:include|includes)\b/i,
    scope: 'sentence',
  },
  { re: /\bexamples?\s*:/i, scope: 'sentence' },
  {
    re: /\b(?:a|an|one|another|concrete|specific|simple|classic|common|familiar|typical|good)\s+example\b/i,
    scope: 'sentence',
  },
  { re: /^\s*(?:suppose|imagine)\b/i, scope: 'sentence' },
];

const ABBREVIATIONS = new Set([
  'e.g',
  'eg',
  'i.e',
  'ie',
  'vs',
  'etc',
  'fig',
  'figs',
  'eq',
  'eqs',
  'no',
  'nos',
  'vol',
  'vols',
  'al',
  'approx',
  'cf',
  'resp',
  'ca',
  'dr',
  'mr',
  'mrs',
  'ms',
  'prof',
  'st',
  'jr',
  'sr',
  'inc',
  'ltd',
  'dept',
  'est',
  'min',
  'max',
  'avg',
]);

const BOUNDARY_STARTERS = new Set([
  'which',
  'that',
  'whose',
  'where',
  'when',
  'but',
  'while',
  'although',
  'though',
  'because',
  'so',
  'whereas',
  'making',
  'forming',
  'producing',
  'allowing',
  'causing',
  'leading',
  'resulting',
  'yielding',
  'giving',
  'showing',
  'meaning',
  'indicating',
  'to',
  'as',
]);

// Verbs that commonly close a comma-delimited example phrase and start the
// claim being illustrated: "Metals, e.g. copper, conduct electricity."
export const COMMON_CLAUSE_VERBS = new Set([
  'absorb',
  'accelerate',
  'accept',
  'account',
  'add',
  'affect',
  'alter',
  'apply',
  'attach',
  'bind',
  'break',
  'build',
  'calculate',
  'carry',
  'cause',
  'change',
  'combine',
  'compare',
  'conduct',
  'connect',
  'consist',
  'contain',
  'continue',
  'convert',
  'create',
  'decrease',
  'define',
  'depend',
  'describe',
  'determine',
  'diffuse',
  'divide',
  'emit',
  'enable',
  'equal',
  'escape',
  'exchange',
  'explain',
  'express',
  'flow',
  'form',
  'gain',
  'generate',
  'give',
  'grow',
  'hold',
  'increase',
  'indicate',
  'involve',
  'keep',
  'lead',
  'lose',
  'make',
  'mean',
  'measure',
  'move',
  'need',
  'occur',
  'produce',
  'provide',
  'react',
  'reduce',
  'release',
  'represent',
  'require',
  'result',
  'rise',
  'show',
  'split',
  'store',
  'transfer',
  'transport',
  'use',
  'yield',
]);

const INLINE_BOUNDARIES = new Set(['which', 'that', 'whose', 'where', 'when', 'to']);

const LINKING_VERBS = new Set([
  'is',
  'are',
  'was',
  'were',
  'has',
  'have',
  'had',
  'can',
  'could',
  'may',
  'might',
  'must',
  'will',
  'would',
  'does',
  'do',
  'did',
  'remains',
  'remain',
  'becomes',
  'become',
  'seems',
  'seem',
]);

type VisibleBlock = {
  block: ParsedBlock;
  text: string;
  /** Source offset for each visible character; -1 marks a synthetic gap space. */
  positions: number[];
};

function buildVisibleBlock(block: ParsedBlock, nodes: ParsedTextNode[]): VisibleBlock | null {
  if (nodes.length === 0) return null;
  const sorted = [...nodes].sort((a, b) => a.range.start - b.range.start || a.range.end - b.range.end);
  let text = '';
  const positions: number[] = [];
  let previousEnd = -1;
  for (const node of sorted) {
    if (previousEnd >= 0 && node.range.start > previousEnd) {
      text += ' ';
      positions.push(-1);
    }
    text += node.text;
    for (let i = 0; i < node.text.length; i += 1) {
      positions.push(node.range.start + i);
    }
    previousEnd = node.range.end;
  }
  return text.trim().length === 0 ? null : { block, text, positions };
}

export function isSentenceEndDot(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 16), index);
  const match = /([\p{L}.]+)$/u.exec(before);
  if (!match) return true;
  const token = (match[1] as string).toLowerCase();
  if (ABBREVIATIONS.has(token)) return false;
  if (/^(?:[a-z]\.)+[a-z]$/.test(token)) return false;
  if ([...token].length === 1) return false;
  return true;
}

function nextNonSpace(text: string, from: number): string | null {
  for (let i = from; i < text.length; i += 1) {
    if (!/\s/.test(text[i] as string)) return text[i] as string;
  }
  return null;
}

function splitSentences(text: string): SourceRange[] {
  const spans: SourceRange[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] as string;
    if (ch !== '.' && ch !== '!' && ch !== '?') continue;
    let end = i + 1;
    while (end < text.length && /["'”’)\]]/.test(text[end] as string)) end += 1;
    if (end < text.length && !/\s/.test(text[end] as string)) {
      i = end - 1;
      continue;
    }
    if (ch === '.' && !isSentenceEndDot(text, i)) {
      i = end - 1;
      continue;
    }
    const next = nextNonSpace(text, end);
    // An abbreviation followed by a lower-case continuation is not a new
    // sentence. This keeps "e.g. iron ..." inside one illustrative unit.
    if (next !== null && /\p{Ll}/u.test(next)) {
      i = end - 1;
      continue;
    }
    spans.push({ start, end });
    start = end;
    i = end - 1;
  }
  if (start < text.length) spans.push({ start, end: text.length });
  return spans;
}

function readNextWord(text: string, from: number, limit: number): string | null {
  let i = from;
  while (i < limit && /\s/.test(text[i] as string)) i += 1;
  let word = '';
  while (i < limit) {
    const ch = text[i] as string;
    if (!/[\p{L}'’-]/u.test(ch)) break;
    word += ch;
    i += 1;
  }
  return word.length > 0 ? word.toLowerCase() : null;
}

/** End of an illustrative clause introduced mid-sentence. */
function findClauseEnd(text: string, from: number, limit: number): number {
  for (let i = from; i < limit; i += 1) {
    const ch = text[i] as string;
    if (ch === ';') return i;
    if (ch === ',') {
      let word = readNextWord(text, i + 1, limit);
      if (word === 'and' || word === 'or') {
        let j = i + 1;
        while (j < limit && /\s/.test(text[j] as string)) j += 1;
        j += word.length;
        word = readNextWord(text, j, limit);
      }
      if (
        word !== null &&
        (BOUNDARY_STARTERS.has(word) ||
          LINKING_VERBS.has(word) ||
          COMMON_CLAUSE_VERBS.has(word))
      ) {
        return i;
      }
      continue;
    }
    if (/\s/.test(ch)) {
      const word = readNextWord(text, i, limit);
      if (word !== null && (LINKING_VERBS.has(word) || INLINE_BOUNDARIES.has(word))) return i;
    }
  }
  return limit;
}

function findOpenParen(text: string, sentenceStart: number, markerStart: number): number {
  const open = text.lastIndexOf('(', markerStart);
  if (open < sentenceStart) return -1;
  const close = text.indexOf(')', open);
  if (close >= 0 && close < markerStart) return -1;
  return open;
}

function sentenceInitialPrefixIsEmpty(text: string, sentenceStart: number, markerStart: number): boolean {
  const prefix = text
    .slice(sentenceStart, markerStart)
    .replace(/[\s*_~"'“”‘’«»()[\]{}:;,.!?–—-]+/gu, '');
  return prefix === '';
}

function sourceRangeForVisible(
  visible: VisibleBlock,
  start: number,
  end: number,
): SourceRange | null {
  let sourceStart = -1;
  for (let i = start; i < end; i += 1) {
    const position = visible.positions[i];
    if (position !== undefined && position >= 0) {
      sourceStart = position;
      break;
    }
  }
  if (sourceStart < 0) return null;
  let sourceEnd = -1;
  for (let i = end - 1; i >= start; i -= 1) {
    const position = visible.positions[i];
    if (position !== undefined && position >= 0) {
      sourceEnd = position + 1;
      break;
    }
  }
  if (sourceEnd <= sourceStart) return null;
  return { start: sourceStart, end: sourceEnd };
}

function collectSentenceSpans(
  visible: VisibleBlock,
  target: IllustrativeSpan[],
): void {
  for (const sentence of splitSentences(visible.text)) {
    const sentenceText = visible.text.slice(sentence.start, sentence.end);
    if (isPointerSentence(sentenceText)) {
      const range = sourceRangeForVisible(visible, sentence.start, sentence.end);
      if (range) target.push({ range, kind: 'example-sentence', blockId: visible.block.blockId });
      continue;
    }
    let earliest: { index: number; matchEnd: number; scope: 'clause' | 'sentence' } | null = null;
    for (const marker of SENTENCE_MARKERS) {
      const match = marker.re.exec(visible.text.slice(sentence.start, sentence.end));
      if (!match) continue;
      const index = sentence.start + (match.index ?? 0);
      if (index < sentence.start || index >= sentence.end) continue;
      if (earliest === null || index < earliest.index) {
        earliest = { index, matchEnd: sentence.start + (match.index ?? 0) + match[0].length, scope: marker.scope };
      }
    }
    if (!earliest) continue;

    const initial = sentenceInitialPrefixIsEmpty(visible.text, sentence.start, earliest.index);
    const start = initial ? sentence.start : earliest.index;
    let end: number;
    if (initial) {
      end = sentence.end;
    } else {
      const openParen = findOpenParen(visible.text, sentence.start, earliest.index);
      if (openParen >= 0) {
        const close = visible.text.indexOf(')', earliest.matchEnd);
        end = close >= 0 && close < sentence.end ? close + 1 : sentence.end;
      } else if (earliest.scope === 'clause') {
        end = findClauseEnd(visible.text, Math.max(earliest.matchEnd, earliest.index + 1), sentence.end);
      } else {
        end = sentence.end;
      }
    }
    const range = sourceRangeForVisible(visible, start, end);
    if (range) target.push({ range, kind: 'example-sentence', blockId: visible.block.blockId });
  }
}

type TableRows = ParsedBlock[][];

/** Group a run of table cells into rows, and adjacent tables when a blank line separates them. */
function groupTableRows(cells: readonly ParsedBlock[], source: string): TableRows[] {
  const tables: TableRows[] = [];
  let table: TableRows = [];
  let row: ParsedBlock[] = [];

  for (let i = 0; i < cells.length; i += 1) {
    const cell = cells[i] as ParsedBlock;
    if (i > 0) {
      const gap = source.slice((cells[i - 1] as ParsedBlock).range.end, cell.range.start);
      if (/\r?\n/.test(gap)) {
        if (row.length > 0) table.push(row);
        row = [];
        if (table.length > 0 && /\n[ \t]*\n/.test(gap)) {
          tables.push(table);
          table = [];
        }
      }
    }
    row.push(cell);
  }

  if (row.length > 0) table.push(row);
  if (table.length > 0) tables.push(table);
  return tables;
}

/**
 * A table header named Example/Sample/Illustration protects that column's
 * cells, not the document after the table. Header labels are ordinary table
 * cells structurally, so they must not be treated as label-only blocks that
 * extend protection to the next heading.
 */
function collectTableExampleColumnSpans(args: {
  source: string;
  blocks: readonly ParsedBlock[];
  visibleByBlock: ReadonlyMap<string, VisibleBlock>;
}): IllustrativeSpan[] {
  const { source, blocks, visibleByBlock } = args;
  const spans: IllustrativeSpan[] = [];

  for (let i = 0; i < blocks.length; ) {
    if ((blocks[i] as ParsedBlock).type !== 'table-cell') {
      i += 1;
      continue;
    }
    const cells: ParsedBlock[] = [];
    while (i < blocks.length && (blocks[i] as ParsedBlock).type === 'table-cell') {
      cells.push(blocks[i] as ParsedBlock);
      i += 1;
    }

    for (const rows of groupTableRows(cells, source)) {
      const header = rows[0];
      if (!header) continue;
      const examples = new Set<number>();
      const structural = new Set<number>();
      header.forEach((cell, column) => {
        const text = visibleByBlock.get(cell.blockId)?.text.trim() ?? '';
        if (text !== '' && BLOCK_LABEL_RE.test(text)) examples.add(column);
        else if (text !== '' && STRUCTURAL_TABLE_COLUMN_RE.test(text)) structural.add(column);
      });
      if (examples.size === 0) continue;

      for (const row of rows) {
        for (const column of [...examples, ...structural]) {
          const cell = row[column];
          if (!cell) continue;
          spans.push({ range: cell.range, kind: 'example-block', blockId: cell.blockId });
        }
      }
    }
  }

  return spans;
}

function normalizeSpans(spans: IllustrativeSpan[]): IllustrativeSpan[] {
  const sorted = [...spans].sort(
    (a, b) =>
      a.range.start - b.range.start ||
      b.range.end - a.range.end ||
      (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0),
  );
  const merged: IllustrativeSpan[] = [];
  for (const span of sorted) {
    if (span.range.end <= span.range.start) continue;
    const last = merged[merged.length - 1];
    if (last && span.range.start <= last.range.end) {
      if (span.range.end > last.range.end) last.range.end = span.range.end;
      continue;
    }
    merged.push({ range: { ...span.range }, kind: span.kind, blockId: span.blockId });
  }
  return merged;
}

/**
 * Find illustrative ranges in a parsed document. Pure and deterministic.
 */
export function detectIllustrativeContent(args: {
  sourceMarkdown: string;
  blocks: readonly ParsedBlock[];
  textNodes: readonly ParsedTextNode[];
}): IllustrativeSpan[] {
  const { sourceMarkdown: source, blocks, textNodes } = args;
  const sourceLength = source.length;
  const nodesByBlock = new Map<string, ParsedTextNode[]>();
  for (const node of textNodes) {
    const list = nodesByBlock.get(node.blockId);
    if (list) list.push(node);
    else nodesByBlock.set(node.blockId, [node]);
  }

  const visibleByBlock = new Map<string, VisibleBlock>();
  for (const block of blocks) {
    const visible = buildVisibleBlock(block, nodesByBlock.get(block.blockId) ?? []);
    if (visible) visibleByBlock.set(block.blockId, visible);
  }

  const spans: IllustrativeSpan[] = [];

  // ---- Example sections ---------------------------------------------------
  const headings = blocks.filter((block) => block.type === 'heading');
  const nextSectionBoundary = new Map<string, number>();
  const stack: ParsedBlock[] = [];
  for (let i = headings.length - 1; i >= 0; i -= 1) {
    const heading = headings[i] as ParsedBlock;
    const depth = heading.depth ?? 1;
    while (stack.length > 0 && (stack[stack.length - 1] as ParsedBlock).depth! > depth) {
      stack.pop();
    }
    // Equal-depth headings are boundaries; the stack keeps the nearest one
    // because headings are pushed in reverse document order.
    const boundary = stack[stack.length - 1];
    nextSectionBoundary.set(heading.blockId, boundary ? boundary.range.start : sourceLength);
    stack.push(heading);
  }

  for (const heading of headings) {
    const visible = visibleByBlock.get(heading.blockId);
    if (!visible) continue;
    const kind = HEADING_REFERENCE_RE.test(visible.text)
      ? 'reference-section'
      : HEADING_EXAMPLE_RE.test(visible.text)
        ? 'example-section'
        : null;
    if (kind === null) continue;
    const end = nextSectionBoundary.get(heading.blockId) ?? sourceLength;
    if (end > heading.range.start) {
      spans.push({
        range: { start: heading.range.start, end },
        kind,
        blockId: heading.blockId,
      });
    }
  }

  // ---- Example table columns ---------------------------------------------
  spans.push(
    ...collectTableExampleColumnSpans({ source, blocks, visibleByBlock }),
  );

  // ---- Whole illustrative blocks -----------------------------------------
  const sectionCoverage = buildRangeIndex(spans.map((span) => span.range));
  const isCovered = (block: ParsedBlock): boolean =>
    sectionCoverage.covers(block.range.start, block.range.end);

  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
    const block = blocks[blockIndex] as ParsedBlock;
    if (block.type === 'heading' || block.type === 'code-block') continue;
    if (isCovered(block)) continue;
    const visible = visibleByBlock.get(block.blockId);
    if (!visible) continue;
    const labelMatch = BLOCK_LABEL_RE.exec(visible.text) ?? BLOCK_MARKER_RE.exec(visible.text);
    if (block.type === 'table-cell') {
      // Table cells are structurally isolated. A label protects only its own
      // cell; extending it would make an `Example` header swallow the table
      // and everything after it. Example columns are handled above.
      if (labelMatch) {
        spans.push({
          range: block.range,
          kind: 'example-block',
          blockId: block.blockId,
        });
      }
      continue;
    }
    const hypothetical = HYPOTHETICAL_RE.test(visible.text);
    if (!labelMatch && !hypothetical) continue;

    // A bare label line ("Sample problem:") introduces the following content.
    // Protect through the next heading so the problem statement itself is not
    // blanked. Labels that already carry their content protect just the block.
    const labelOnly =
      labelMatch !== null && visible.text.slice(labelMatch[0].length).trim() === '';
    let end = block.range.end;
    if (labelOnly) {
      end = sourceLength;
      for (let j = blockIndex + 1; j < blocks.length; j += 1) {
        const next = blocks[j] as ParsedBlock;
        if (next.type === 'heading') {
          end = next.range.start;
          break;
        }
      }
    }
    if (end > block.range.start) {
      spans.push({
        range: { start: block.range.start, end },
        kind: 'example-block',
        blockId: block.blockId,
      });
    }
  }

  // ---- Sentence-level examples -------------------------------------------
  const blockCoverage = buildRangeIndex(spans.map((span) => span.range));
  const isFullyCovered = (block: ParsedBlock): boolean =>
    blockCoverage.covers(block.range.start, block.range.end);

  for (const block of blocks) {
    if (block.type === 'code-block') continue;
    if (isFullyCovered(block)) continue;
    const visible = visibleByBlock.get(block.blockId);
    if (!visible) continue;
    collectSentenceSpans(visible, spans);
  }

  return normalizeSpans(spans);
}
