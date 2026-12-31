import type { ProtectedSpan, SourceRange } from './types.js';
import { buildRangeIndex, type RangeIndex } from './ranges.js';
import { inflectionalVariants } from './morphology.js';
import { stripEmphasis } from './card-text.js';

/**
 * A blank is only a usable question when its answer is not readable anywhere
 * else in the preserved output. This module answers one question: given the
 * current blank ranges, does every occurrence of a candidate's answer sit
 * inside a blank?
 *
 * Occurrence matching is case-insensitive, respects word boundaries, and
 * treats any whitespace run (including a Markdown soft line break) as one
 * space, so "system" does not match inside "ecosystem" and a wrapped phrase
 * is still a visible duplicate. Math delimiters are also stripped for the
 * visibility check (`$H$` cannot hide behind a visible `H` in another
 * formula).
 */

export type AnswerLeakEntry = {
  /** Stable grouping key, typically the normalized answer. */
  key: string;
  /** Raw answer surface as it appears in the source. */
  surface: string;
  range: SourceRange;
};

type AnswerVisibility = {
  /** Keys with at least one occurrence outside every supplied blank range. */
  leakedKeys(entries: readonly AnswerLeakEntry[]): Set<string>;
  /**
   * Whether one key leaks when `extra` joins the cover ranges in `cover`:
   * the same answer as `leakedKeys` for that key alone, but only that key's
   * surfaces are checked and the caller keeps the cover index between
   * calls, so a refill loop does not rebuild both for every candidate.
   */
  keyLeaked(key: string, surfaces: readonly string[], cover: RangeIndex, extra: SourceRange): boolean;
};

const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;

function isWordCharAt(text: string, index: number): boolean {
  if (index < 0 || index >= text.length) return false;
  return WORD_CHAR_RE.test(text[index] as string);
}

function boundaryOk(text: string, start: number, end: number, needle: string): boolean {
  const first = needle[0];
  const last = needle[needle.length - 1];
  if (first !== undefined && WORD_CHAR_RE.test(first) && isWordCharAt(text, start - 1)) {
    return false;
  }
  if (last !== undefined && WORD_CHAR_RE.test(last) && isWordCharAt(text, end)) {
    return false;
  }
  return true;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function mathInner(surface: string): string | null {
  if (surface.startsWith('$$') && surface.endsWith('$$') && surface.length >= 4) {
    return surface.slice(2, -2).trim() || null;
  }
  if (surface.startsWith('$') && surface.endsWith('$') && surface.length >= 2) {
    return surface.slice(1, -1).trim() || null;
  }
  if (surface.startsWith('\\(') && surface.endsWith('\\)') && surface.length >= 4) {
    return surface.slice(2, -2).trim() || null;
  }
  if (surface.startsWith('\\[') && surface.endsWith('\\]') && surface.length >= 4) {
    return surface.slice(2, -2).trim() || null;
  }
  return null;
}

type VisibleSource = { text: string; starts: number[]; ends: number[] };

const INLINE_MARKS = new Set(['*', '_', '~', '`', '$']);
const ALNUM_RE = /[\p{L}\p{N}]/u;
const HTML_TAG_RE = /^<\/?[A-Za-z][^>\n]{0,1000}>/;
const MAX_LINK_TARGET = 1000;
const ENTITY_RE = /^&(?:#(\d+)|#x([0-9a-f]+)|(nbsp|amp|lt|gt|quot|apos));/i;
const NAMED_ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/**
 * Source text as it is read on screen, with the original range of every
 * character: inline Markdown marks and HTML tags are dropped, link syntax
 * keeps only its text, and entities become the character they stand for.
 * Whitespace and blank lines stay as written, so a soft line break is still
 * one space and a phrase never joins across a paragraph break.
 */
function visibleProjection(source: string): VisibleSource {
  const chars: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  const push = (value: string, from: number, to: number) => {
    for (let k = 0; k < value.length; k += 1) {
      chars.push(value[k] as string);
      starts.push(from);
      ends.push(to);
    }
  };
  let i = 0;
  while (i < source.length) {
    const ch = source[i] as string;
    if (INLINE_MARKS.has(ch)) {
      // `_` inside a name such as `var_1` or `CO_2` is not emphasis.
      if (!(ch === '_' && i > 0 && i + 1 < source.length && ALNUM_RE.test(source[i - 1] as string) && ALNUM_RE.test(source[i + 1] as string))) {
        i += 1;
        continue;
      }
    }
    if (ch === '<') {
      const tag = HTML_TAG_RE.exec(source.slice(i, i + 1004));
      if (tag) {
        i += tag[0].length;
        continue;
      }
    }
    if (ch === '&') {
      const entity = ENTITY_RE.exec(source.slice(i, i + 16));
      if (entity) {
        const codePoint = entity[1] !== undefined ? Number.parseInt(entity[1], 10) : entity[2] !== undefined ? Number.parseInt(entity[2], 16) : -1;
        const decoded =
          codePoint >= 0
            ? codePoint > 0 && codePoint <= 0x10ffff
              ? String.fromCodePoint(codePoint)
              : ''
            : (NAMED_ENTITIES[(entity[3] as string).toLowerCase()] ?? '');
        const value = /\s/.test(decoded) ? ' ' : decoded;
        if (value !== '') {
          push(value, i, i + entity[0].length);
          i += entity[0].length;
          continue;
        }
      }
    }
    if (ch === '[') {
      i += 1;
      continue;
    }
    if (ch === ']') {
      // A link destination `(url)` or reference label `[label]` is not shown.
      const rest = source.slice(i + 1, i + 1 + MAX_LINK_TARGET);
      if (rest.startsWith('(')) {
        let depth = 1;
        let at = 1;
        for (; at < rest.length && depth > 0; at += 1) {
          if (rest[at] === '(') depth += 1;
          else if (rest[at] === ')') depth -= 1;
        }
        if (depth === 0) {
          i += at + 1;
          continue;
        }
      } else if (rest.startsWith('[')) {
        const close = rest.indexOf(']');
        if (close >= 0) {
          i += close + 2;
          continue;
        }
      }
      i += 1;
      continue;
    }
    push(ch, i, i + 1);
    i += 1;
  }
  return { text: chars.join(''), starts, ends };
}

const WORD_RUN_RE = /[\p{L}\p{N}]+/gu;

/**
 * Every word spelling present in the source. A needle can only match if each
 * of its words appears somewhere in the source; this rejects the many
 * generated inflections (`buffered`, `buffering`, `buffer's`) without scanning
 * the whole document for each one. Word boundaries make the check necessary
 * but not sufficient, so a passing needle still takes the exact scan below.
 */
function sourceWordSet(sourceLower: string): Set<string> {
  const words = new Set<string>();
  for (const match of sourceLower.matchAll(WORD_RUN_RE)) {
    words.add(match[0]);
  }
  return words;
}

function couldOccur(needle: string, words: Set<string>): boolean {
  for (const match of needle.toLowerCase().matchAll(WORD_RUN_RE)) {
    if (!words.has(match[0])) return false;
  }
  // A symbol-only needle (`+`, `→`) has no words to check; never skip it.
  return true;
}

/**
 * Element symbols with counts (`CO2`, `Ca(OH)2`), or one letter with an index
 * (`x1`). Other names stay as written: `var1` is not `var_1`.
 */
const FORMULA_RE = /^(?=\D+\d)(?:(?:\(?[A-Z][a-z]?\)?\d*)+|[a-z]\d+)$/;

/**
 * An answer as it reads on screen, or null when it holds code, math or a lone
 * mark: those are part of the answer (`` `is` ``, `A*`, `2 * 3`), not formatting.
 */
function visibleAnswer(surface: string): string | null {
  const bare = stripEmphasis(surface);
  return /[*`~$]/.test(bare) ? null : visibleProjection(bare).text.trim() || null;
}

function needlesFor(surface: string): string[] {
  const trimmed = surface.trim();
  if (trimmed === '') return [];
  const needles = new Set<string>([trimmed]);
  const plain = visibleAnswer(trimmed);
  if (plain && plain !== trimmed) needles.add(plain);
  const inner = mathInner(trimmed);
  if (inner && inner !== trimmed) needles.add(inner);
  // Exact matching is exact; the inflection layer only adds grammatical
  // variants, never derivational ones (`cell` stays distinct from `cellular`).
  for (const variant of inflectionalVariants(trimmed)) needles.add(variant);
  // `CO2`, `CO₂` and the TeX `CO_2`, `CO_{2}` and `\mathrm{CO}_2` read the same.
  const flat = (inner ?? trimmed)
    .replace(/\\(?:mathrm|text|ce)|[_{}]/g, '')
    .replace(/[₀-₉]/g, (digit) => `${digit.charCodeAt(0) - 0x2080}`);
  if (FORMULA_RE.test(flat)) {
    needles.add(flat);
    needles.add(flat.replace(/\d/g, (digit) => String.fromCharCode(+digit + 0x2080)));
    needles.add(flat.replace(/\d+/g, (n) => (n[1] ? `_{${n}}` : `_${n}`)));
    for (const mark of ['_{$&}', '}_$&', '}_{$&}']) needles.add(flat.replace(/\d+/g, mark));
  }
  return [...needles];
}

function findOccurrences(
  source: string,
  sourceLower: string,
  offsetsAligned: boolean,
  needle: string,
  visible: () => VisibleSource,
): SourceRange[] {
  if (needle === '') return [];
  const ranges: SourceRange[] = [];
  // Markdown renders a soft line break or a run of spaces as one space, so a
  // visible duplicate may not be byte-identical to the blanked phrase. A
  // blank line starts a new block, so do not match across it. Multiword
  // phrases match the visible projection, whose map turns the match back
  // into original source ranges.
  if (/\s/.test(needle)) {
    const separator = '(?:[ \\t]+|[ \\t]*\\r?\\n[ \\t]*)';
    const scan = (text: string, phrase: string, at: (start: number, end: number) => SourceRange) => {
      const words = phrase.trim().split(/\s+/).filter(Boolean);
      if (!words.length) return;
      const pattern = new RegExp(words.map(escapeRegExp).join(separator), 'giu');
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(text)) !== null) {
        const start = match.index;
        const end = start + match[0].length;
        if (boundaryOk(text, start, end, words.join(' '))) ranges.push(at(start, end));
        if (match.index === pattern.lastIndex) pattern.lastIndex += 1;
      }
    };
    // As written first, so nothing found before is missed (`cell membrane<br>`, `cell membrane[1]`).
    scan(source, needle, (start, end) => ({ start, end }));
    const phrase = visibleAnswer(needle);
    if (phrase) {
      const view = visible();
      scan(view.text, phrase, (start, end) => ({
        start: view.starts[start] as number,
        end: view.ends[end - 1] as number,
      }));
    }
    return ranges;
  }
  if (offsetsAligned) {
    const lowerNeedle = needle.toLowerCase();
    let from = 0;
    while (from <= sourceLower.length - lowerNeedle.length) {
      const start = sourceLower.indexOf(lowerNeedle, from);
      if (start < 0) break;
      const end = start + lowerNeedle.length;
      if (boundaryOk(source, start, end, needle)) {
        ranges.push({ start, end });
      }
      from = start + 1;
    }
    return ranges;
  }

  // Rare Unicode case fold that changes UTF-16 length. Regex matching keeps
  // offsets in the original source while still being case-insensitive.
  try {
    const re = new RegExp(escapeRegExp(needle), 'giu');
    let match: RegExpExecArray | null;
    while ((match = re.exec(source)) !== null) {
      const start = match.index;
      const end = start + match[0].length;
      if (boundaryOk(source, start, end, needle)) ranges.push({ start, end });
      if (match.index === re.lastIndex) re.lastIndex += 1;
    }
  } catch {
    // A malformed literal must never take the engine down. Treat it as
    // not found; the blank still has to cover its own source occurrence.
  }
  return ranges;
}

/**
 * Source ranges that render as nothing: HTML comments. An answer that occurs
 * only inside a comment is not readable in the preserved output, so it must
 * not suppress the blank. Other protected spans (code, URLs, tags) still
 * count as visible text.
 */
export function htmlCommentRanges(
  source: string,
  protectedSpans: readonly ProtectedSpan[],
): SourceRange[] {
  return protectedSpans
    .filter((span) => span.kind === 'html' && source.startsWith('<!--', span.range.start))
    .map((span) => span.range);
}

export function createAnswerVisibility(
  source: string,
  ignoredRanges: readonly SourceRange[] = [],
): AnswerVisibility {
  const sourceLower = source.toLowerCase();
  const offsetsAligned = sourceLower.length === source.length;
  // When lowercasing changes UTF-16 length, a word extracted from sourceLower
  // is not a reliable substring of the original. Skip the prefilter there and
  // keep the Unicode-safe regex scan.
  const words = offsetsAligned ? sourceWordSet(sourceLower) : null;
  const occurrenceCache = new Map<string, SourceRange[]>();
  let visibleCache: VisibleSource | null = null;
  const visible = (): VisibleSource => (visibleCache ??= visibleProjection(source));
  let visibleWordCache: Set<string> | null = null;
  const visibleWords = (): Set<string> => (visibleWordCache ??= sourceWordSet(visible().text.toLowerCase()));

  const occurrencesFor = (surface: string): SourceRange[] => {
    const cached = occurrenceCache.get(surface);
    if (cached) return cached;
    const ranges: SourceRange[] = [];
    const seen = new Set<string>();
    for (const needle of needlesFor(surface)) {
      if (words && !couldOccur(needle, words) && !(/\s/.test(needle) && couldOccur(needle, visibleWords()))) continue;
      for (const range of findOccurrences(source, sourceLower, offsetsAligned, needle, visible)) {
        const key = `${range.start}:${range.end}`;
        if (seen.has(key)) continue;
        seen.add(key);
        ranges.push(range);
      }
    }
    ranges.sort((a, b) => a.start - b.start || a.end - b.end);
    occurrenceCache.set(surface, ranges);
    return ranges;
  };

  const ignored = ignoredRanges.length ? buildRangeIndex(ignoredRanges) : null;

  return {
    leakedKeys(entries: readonly AnswerLeakEntry[]): Set<string> {
      const groups = new Map<string, AnswerLeakEntry[]>();
      for (const entry of entries) {
        const group = groups.get(entry.key);
        if (group) group.push(entry);
        else groups.set(entry.key, [entry]);
      }
      const covered = buildRangeIndex(entries.map((entry) => entry.range));
      const leaked = new Set<string>();
      for (const [key, group] of groups) {
        for (const entry of group) {
          const visible = occurrencesFor(entry.surface).some(
            (occurrence) =>
              !covered.covers(occurrence.start, occurrence.end) &&
              !(ignored?.covers(occurrence.start, occurrence.end) ?? false),
          );
          if (visible) {
            leaked.add(key);
            break;
          }
        }
      }
      return leaked;
    },
    keyLeaked(_key: string, surfaces: readonly string[], cover: RangeIndex, extra: SourceRange): boolean {
      // Union coverage with one extra range: an occurrence is covered when
      // the kept cover holds it alone, or when the parts left and right of
      // `extra` are covered and `extra` itself bridges the middle segment.
      const covered = (start: number, end: number): boolean =>
        cover.covers(start, end) || (cover.covers(start, extra.start) && cover.covers(extra.end, end));
      for (const surface of surfaces) {
        for (const occurrence of occurrencesFor(surface)) {
          if (
            !covered(occurrence.start, occurrence.end) &&
            !(ignored?.covers(occurrence.start, occurrence.end) ?? false)
          ) {
            return true;
          }
        }
      }
      return false;
    },
  };
}

/**
 * True when `prompt` already states `answer` as a whole word (or an accepted
 * inflection). A card built this way can never make a fair question, so card
 * validity rejects it instead of letting each study mode rediscover it.
 */
export function promptStatesAnswer(
  prompt: string,
  answer: string,
  visibility?: ReturnType<typeof createAnswerVisibility>,
): boolean {
  const text = prompt.trim();
  const surface = answer.trim();
  if (!text || !surface) return false;
  return (visibility ?? createAnswerVisibility(text))
    .leakedKeys([{ key: 'card-answer', surface, range: { start: 0, end: 0 } }])
    .has('card-answer');
}
