/**
 * Source-to-unit adaptation for card extraction: turn parser blocks into
 * mapped prose units, two-column rows and sentence ranges. This module knows
 * Markdown structure and source offsets; it does not decide what a definition
 * is or admit cards.
 */

import type { ParsedDocument, ParsedTextNode } from './internal.js';
import type { SourceRange } from './types.js';
import { isSentenceEndDot } from './illustrative.js';

/** Text copied from the source plus a map from each character to its source offset. */
export type MappedText = { text: string; map: number[] };

export type ProseUnit = MappedText & {
  /** 1-based source line where the block starts. */
  line: number;
  /** A list item gets whole-item definition detection before sentence fallback. */
  list: boolean;
};

export type TableRow = {
  term: string;
  definition: string;
  termRange: SourceRange;
  definitionRange: SourceRange;
  line: number;
};

export type SentencePart = { text: string; start: number; end: number };

function lineStartsOf(source: string): number[] {
  const starts = [0];
  for (let i = 0; i < source.length; i += 1) {
    if (source.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

/** 1-based line for a source offset. */
function lineAt(starts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  let found = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if ((starts[mid] as number) <= offset) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found + 1;
}

/**
 * Copy a source slice into a parser-friendly single line. Structural prefixes
 * (list markers, blockquote `>`, table pipes) are removed, but every kept
 * character keeps its exact source offset so a sentence can be checked
 * against the parser's protected/illustrative spans.
 */
function mappedSlice(
  source: string,
  start: number,
  end: number,
  opts: { list?: boolean; quote?: boolean; tableCell?: boolean } = {},
): MappedText {
  let from = Math.max(0, Math.min(source.length, start));
  let to = Math.max(from, Math.min(source.length, end));

  if (opts.list) {
    const raw = source.slice(from, to);
    const marker = /^[ \t]*(?:>[ \t]*)*(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/.exec(raw);
    if (marker) from += marker[0].length;
  }
  if (opts.tableCell) {
    while (from < to && /[ \t|]/.test(source[from] as string)) from += 1;
    while (to > from && /[ \t|\r]/.test(source[to - 1] as string)) to -= 1;
  }

  const chars: string[] = [];
  const map: number[] = [];
  let atLineStart = true;
  for (let i = from; i < to; i += 1) {
    if (opts.quote && atLineStart) {
      let j = i;
      while (j < to && (source[j] === ' ' || source[j] === '\t')) j += 1;
      if (source[j] === '>') {
        j += 1;
        if (source[j] === ' ') j += 1;
        i = j - 1;
        continue;
      }
    }
    const ch = source[i] as string;
    if (ch === '\r') continue;
    if (ch === '\n') {
      // One Markdown source line is one prose space for definition matching.
      chars.push(' ');
      map.push(i);
      atLineStart = true;
      continue;
    }
    chars.push(ch);
    map.push(i);
    atLineStart = false;
  }

  let left = 0;
  let right = chars.length;
  while (left < right && /\s/.test(chars[left] as string)) left += 1;
  while (right > left && /\s/.test(chars[right - 1] as string)) right -= 1;
  return { text: chars.slice(left, right).join(''), map: map.slice(left, right) };
}

export function mappedRange(
  mapped: MappedText,
  start = 0,
  end = mapped.text.length,
): SourceRange | null {
  if (start < 0 || end > mapped.text.length || end <= start) return null;
  const first = mapped.map[start];
  const last = mapped.map[end - 1];
  if (first === undefined || last === undefined) return null;
  return { start: first, end: last + 1 };
}

function textNodesByBlock(parsed: ParsedDocument): Map<string, ParsedTextNode[]> {
  const byBlock = new Map<string, ParsedTextNode[]>();
  for (const node of parsed.textNodes) {
    const list = byBlock.get(node.blockId);
    if (list) list.push(node);
    else byBlock.set(node.blockId, [node]);
  }
  for (const list of byBlock.values()) {
    list.sort((a, b) => a.range.start - b.range.start || a.range.end - b.range.end);
  }
  return byBlock;
}

/**
 * Prose is what the parser says is prose: paragraph, list-item and blockquote
 * blocks with their own text nodes. Headings, code, display math, HTML and
 * front matter never reach this stage.
 */
function proseUnits(parsed: ParsedDocument, nodesByBlock: Map<string, ParsedTextNode[]>): ProseUnit[] {
  const starts = lineStartsOf(parsed.sourceMarkdown);
  const protectedByStart = [...parsed.protectedSpans].sort(
    (a, b) => a.range.start - b.range.start || a.range.end - b.range.end,
  );
  const firstProtectedAtOrAfter = (offset: number): number => {
    let lo = 0;
    let hi = protectedByStart.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((protectedByStart[mid] as (typeof protectedByStart)[number]).range.start < offset) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo;
  };
  // Link text and its destination are separate protected spans; the syntax
  // between them (`](`, `][`, a title quote) is not prose. Allow only those
  // delimiters when bridging spans, never a word or a nested-list marker.
  const isMarkupGap = (gap: string): boolean =>
    /^[\s\]\[\(\)<>"'`*_{}~|.,;:!?]*$/u.test(gap);
  const units: ProseUnit[] = [];
  for (const block of parsed.blocks) {
    if (block.type !== 'paragraph' && block.type !== 'list-item' && block.type !== 'blockquote') {
      continue;
    }
    const nodes = nodesByBlock.get(block.blockId);
    if (!nodes || nodes.length === 0) continue;
    // Stop at the block's own last node. A containing list item's range can
    // include nested items; only its own nodes belong to this card unit.
    // A trailing protected span (math-only definition, link destination) has
    // no text node of its own. Include those spans, but stop at a line break:
    // a child block or a different source line is not this unit's text.
    const last = nodes[nodes.length - 1] as ParsedTextNode;
    let end = last.range.end;
    for (let i = firstProtectedAtOrAfter(end); i < protectedByStart.length; i += 1) {
      const span = protectedByStart[i] as (typeof protectedByStart)[number];
      if (span.range.start >= block.range.end) break;
      const gap = parsed.sourceMarkdown.slice(end, span.range.start);
      if (/[\r\n]/u.test(gap) || !isMarkupGap(gap)) break;
      const spanEnd = Math.min(block.range.end, span.range.end);
      if (spanEnd > end) end = spanEnd;
    }
    // A nested item can make the block range cover later lines; only extend
    // over delimiter characters on the card's own line (e.g. the closing `)`).
    const lineTail =
      parsed.sourceMarkdown.slice(end, block.range.end).split(/[\r\n]/u, 1)[0] ?? '';
    if (isMarkupGap(lineTail)) end += lineTail.length;
    const mapped = mappedSlice(parsed.sourceMarkdown, block.range.start, end, {
      list: block.type === 'list-item',
      quote: block.type === 'blockquote' || block.type === 'list-item',
    });
    if (mapped.text.trim() === '') continue;
    units.push({
      ...mapped,
      line: lineAt(starts, block.range.start),
      list: block.type === 'list-item',
    });
  }
  return units;
}

/**
 * Two-column tables only, with the parser's header row and example-column
 * spans excluded. Cells are grouped by source line because each table cell is
 * its own parser block.
 */
function tableRows(
  parsed: ParsedDocument,
  nodesByBlock: Map<string, ParsedTextNode[]>,
): TableRow[] {
  const starts = lineStartsOf(parsed.sourceMarkdown);
  const rowsByLine = new Map<
    number,
    Array<{ header: boolean; text: MappedText; range: SourceRange; plainText: string }>
  >();
  for (const block of parsed.blocks) {
    if (block.type !== 'table-cell') continue;
    const nodes = nodesByBlock.get(block.blockId);
    if (!nodes || nodes.length === 0) continue;
    const mapped = mappedSlice(parsed.sourceMarkdown, block.range.start, block.range.end, {
      tableCell: true,
    });
    const range = mappedRange(mapped);
    if (!range || mapped.text.trim() === '') continue;
    const line = lineAt(starts, block.range.start);
    const row = rowsByLine.get(line) ?? [];
    row.push({ header: block.isTableHeader === true, text: mapped, range, plainText: nodes.map((node) => node.text).join('') });
    rowsByLine.set(line, row);
  }

  const rows: TableRow[] = [];
  for (const line of [...rowsByLine.keys()].sort((a, b) => a - b)) {
    const cells = rowsByLine.get(line) as Array<{
      header: boolean;
      text: MappedText;
      range: SourceRange;
      plainText: string;
    }>;
    if (cells.length !== 2 || cells.some((cell) => cell.header)) continue;
    const [termCell, definitionCell] = cells as [
      (typeof cells)[number],
      (typeof cells)[number],
    ];
    rows.push({
      term: termCell.plainText,
      definition: definitionCell.text.text,
      termRange: termCell.range,
      definitionRange: definitionCell.range,
      line,
    });
  }
  return rows;
}

/** Months, works and page references that a number often follows. */
const NUMBER_ABBREVIATION_RE = /(?:^|[^\p{L}])(?:art|ch(?:ap)?|ex|op|pgs?|pp|pt|ref|sec|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\.$/iu;

/**
 * Whether the stop before a gap belongs to an abbreviation ("approx. 37",
 * "No. 9", "Oct. 14"). An upper-case letter or an opening mark straight after
 * a stop always starts a sentence.
 */
function followsAbbreviation(text: string, gap: number, next: number): boolean {
  const stop = /[.!?]/.test(text[gap - 1] as string) ? gap - 1 : gap - 2;
  if (text[stop] !== '.' || (stop === gap - 1 && /^[\p{Lu}*$`(“"]/u.test(text.slice(next, next + 2)))) return false;
  return !isSentenceEndDot(text, stop) || NUMBER_ABBREVIATION_RE.test(text.slice(Math.max(0, stop - 5), stop + 1));
}

function splitAt(text: string, boundary: RegExp, joined?: (gap: number, next: number) => boolean): SentencePart[] {
  const parts: SentencePart[] = [];
  const push = (from: number, to: number): void => {
    let start = from;
    let end = to;
    while (start < end && /\s/.test(text[start] as string)) start += 1;
    while (end > start && /\s/.test(text[end - 1] as string)) end -= 1;
    if (end > start) parts.push({ text: text.slice(start, end), start, end });
  };

  let from = 0;
  for (const match of text.matchAll(boundary)) {
    const index = match.index ?? 0;
    if (joined?.(index, index + match[0].length)) continue;
    push(from, index);
    from = index + match[0].length;
  }
  push(from, text.length);
  return parts;
}

/**
 * Sentence ranges that leave "vs.", "e.g." and decimals alone. The offsets
 * are relative to the mapped unit text, so mappedRange can recover source
 * ranges for protection checks. Card ids come from these sentences: a new
 * boundary here gives cards new ids and drops the learner's history.
 */
export function sentencesOf(text: string): SentencePart[] {
  return splitAt(text, /(?<=[.!?])\s+(?=[\p{Lu}*$`(“"])/gu);
}

/**
 * The same text split also where the next sentence starts with a number, a
 * quote or an emphasis marker, or follows a closing bracket. Only shortens
 * what a card shows; the card itself still comes from `sentencesOf`.
 */
export function shortSentencesOf(text: string): SentencePart[] {
  return splitAt(text, /(?<=[.!?][)"'”’\]]?)\s+(?=[\p{Lu}\d*$`(“"'_~{])/gu, (gap, next) => followsAbbreviation(text, gap, next));
}

export function sentenceRange(
  unit: MappedText,
  sentence: SentencePart,
  start: number,
  length: number,
): SourceRange | null {
  return mappedRange(unit, sentence.start + start, sentence.start + start + length);
}

export type ExtractionUnits = {
  prose: ProseUnit[];
  rows: TableRow[];
};

/** Build every source unit extraction needs from one parsed document. */
export function collectUnits(parsed: ParsedDocument): ExtractionUnits {
  const nodesByBlock = textNodesByBlock(parsed);
  return {
    prose: proseUnits(parsed, nodesByBlock),
    rows: tableRows(parsed, nodesByBlock),
  };
}
