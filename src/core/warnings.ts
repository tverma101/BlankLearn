import type { ClozeWarning, GenerationOptions } from './types.js';
import { isRecord } from './candidate-utils.js';
import { readCounterOption } from './selection-policy.js';

const MAX_WARNINGS = 500;

/** Copy only shape-valid warnings from an untrusted parser/selector result. */
export function pushSanitizedWarnings(target: ClozeWarning[], incoming: unknown): void {
  if (!Array.isArray(incoming)) return;
  for (const warning of incoming) {
    if (!isRecord(warning)) continue;
    const { code, message, range } = warning as ClozeWarning;
    if (typeof code !== 'string' || typeof message !== 'string') continue;
    const clean: ClozeWarning = { code, message };
    if (isRecord(range) && typeof range.start === 'number' && typeof range.end === 'number') {
      clean.range = { start: range.start, end: range.end };
    }
    target.push(clean);
  }
}

/** Deduplicate and cap warnings at the public response boundary. */
export function finalizeWarnings(warnings: ClozeWarning[]): ClozeWarning[] {
  const seen = new Set<string>();
  const result: ClozeWarning[] = [];
  for (const warning of warnings) {
    const key = `${warning.code}|${warning.message}|${warning.range?.start ?? ''}|${warning.range?.end ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(warning);
    if (result.length >= MAX_WARNINGS) break;
  }
  return result;
}

export function pushAdjacencyWarnings(
  warnings: ClozeWarning[],
  source: string,
  finalSelection: ReadonlyArray<{ blockId: string; range: { start: number; end: number } }>,
  options?: GenerationOptions,
): void {
  const threshold = readCounterOption(options?.minTokenGapWithinBlock) ?? 1;
  const sorted = [...finalSelection].sort(
    (a, b) => a.range.start - b.range.start || a.range.end - b.range.end,
  );
  for (let i = 1; i < sorted.length; i += 1) {
    const previous = sorted[i - 1]!;
    const current = sorted[i]!;
    if (previous.blockId !== current.blockId) continue;
    if (wordsBetween(source, previous.range, current.range) < threshold) {
      warnings.push({
        code: 'ADJACENT_BLANKS',
        message: 'Adjacent blanks are close together.',
        range: { start: previous.range.end, end: current.range.start },
      });
    }
  }
}

function wordsBetween(source: string, left: { end: number }, right: { start: number }): number {
  const gap = source.slice(left.end, right.start);
  return gap.match(/\S+/g)?.length ?? 0;
}
