import type { PreparedCandidate } from './internal.js';
import type { BlankHint, HintLevel, InternalBlank, NormalizationProfile } from './types.js';
import { comparePreparedDocOrder, dedupeStrings, normalizeSurface } from './candidate-utils.js';
import { rangeKeyOf } from './ranges.js';

/** Placeholder token for the 1-based blank number, e.g. `⟦BL000001⟧`. */
export function placeholderFor(index: number): string {
  const n = Number.isFinite(index) && index >= 1 ? Math.floor(index) : 1;
  return `⟦BL${String(n).padStart(6, '0')}⟧`;
}

/**
 * Convert final selections into hidden engine blanks. Blank ids, hints, and
 * accepted aliases are decided here; the public response strips answers.
 */
export function buildInternalBlanks(args: {
  source: string;
  finalSelection: PreparedCandidate[];
  forcedRangeKeys: Set<string>;
  forcedAliases: Map<string, string[]>;
  normalization?: NormalizationProfile;
  hintLevel: HintLevel;
}): InternalBlank[] {
  const sorted = [...args.finalSelection].sort(comparePreparedDocOrder);
  const placeholderNumbers = allocatePlaceholderNumbers(sorted.length, args.source);
  return sorted.map((prepared, index) => {
    const placeholderNumber = placeholderNumbers[index] ?? index + 1;
    const slice = args.source.slice(prepared.range.start, prepared.range.end);
    const surface = typeof prepared.candidate.surface === 'string' ? prepared.candidate.surface : slice;
    const answer = slice.length > 0 ? slice : surface;
    // Recomputed under the generation profile (grading does the same from
    // the raw answer) rather than trusting the candidate's normalized form.
    const normalizedAnswer = normalizeSurface(answer, args.normalization);
    const aliases = [
      ...(args.forcedAliases.get(prepared.candidateId) ?? []),
      ...(args.forcedAliases.get(rangeKeyOf(prepared.range)) ?? []),
    ];
    const acceptedAnswers = dedupeStrings([answer, ...aliases]);
    const isForced = args.forcedRangeKeys.has(rangeKeyOf(prepared.range));
    const length = codePointLength(answer);
    const hint: BlankHint = { length };
    if (args.hintLevel === 'first-and-length' && length > 1) {
      const first = firstCodePoint(answer);
      if (first) hint.firstLetter = first;
    }
    return {
      blankId: `BL${String(placeholderNumber).padStart(6, '0')}`,
      candidateId: prepared.candidateId,
      blockId: prepared.blockId,
      range: { ...prepared.range },
      displayLength: length,
      hint,
      answer,
      normalizedAnswer,
      acceptedAnswers,
      score: typeof prepared.candidate.score === 'number' ? prepared.candidate.score : 0,
      kind: prepared.candidate.kind ?? 'explicit',
      source: isForced ? 'override' : 'auto',
    };
  });
}

/** Replace answer ranges in one left-to-right pass, preserving the source elsewhere. */
export function replaceAnswerRanges(source: string, blanks: InternalBlank[]): string {
  const ascending = [...blanks].sort(
    (a, b) => a.range.start - b.range.start || a.range.end - b.range.end,
  );
  const parts: string[] = [];
  let cursor = 0;
  for (const blank of ascending) {
    if (blank.range.start < cursor || blank.range.end > source.length) continue;
    parts.push(source.slice(cursor, blank.range.start));
    parts.push(placeholderFor(blankIndexOf(blank)));
    cursor = blank.range.end;
  }
  parts.push(source.slice(cursor));
  return parts.join('');
}

function reservedPlaceholderNumbers(source: string): Set<number> {
  const reserved = new Set<number>();
  for (const match of source.matchAll(/⟦BL(\d{6})⟧/g)) {
    const n = Number.parseInt(match[1] ?? '', 10);
    if (Number.isFinite(n)) reserved.add(n);
  }
  return reserved;
}

function allocatePlaceholderNumbers(count: number, source: string): number[] {
  const reserved = reservedPlaceholderNumbers(source);
  const allocated: number[] = [];
  let next = 1;
  while (allocated.length < count) {
    if (!reserved.has(next)) allocated.push(next);
    next += 1;
  }
  return allocated;
}

function blankIndexOf(blank: InternalBlank): number {
  const digits = blank.blankId.match(/BL(\d{6})$/)?.[1];
  return digits ? Number.parseInt(digits, 10) : 1;
}

function codePointLength(text: string): number {
  return [...text].length;
}

function firstCodePoint(text: string): string | undefined {
  for (const ch of text) return ch;
  return undefined;
}
