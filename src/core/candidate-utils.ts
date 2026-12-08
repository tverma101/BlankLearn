import { ALGORITHM_VERSION } from './constants.js';
import { candidateIdFor, fastHashHex } from './hash.js';
import { normalizeAnswer } from './normalize.js';
import { rangeKeyOf, validSourceRange } from './ranges.js';
import type { PreparedCandidate } from './internal.js';
import type { Candidate, NormalizationProfile } from './types.js';

/** Small runtime guard shared by the engine's request and override boundaries. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Fill-only seed sources enter final selection after normal blanking. */
export function isFillOnlySeed(candidate: Candidate): boolean {
  return candidate.origin === 'fact-seed' || candidate.origin === 'object-seed';
}

/**
 * Stable content-hash candidate id. This is the only place the descriptor
 * shape lives.
 *
 * The descriptor has a fixed shape, so build its already-key-sorted canonical
 * JSON directly. `candidateIdFor` has to sort arbitrary object keys and walk
 * the whole value recursively; on a 100 KiB document that runs for every one
 * of ~15k candidates and was a measurable share of generation time. The
 * fallback keeps malformed candidates on the general path.
 */
export function stableCandidateId(candidate: Candidate): string {
  const range = candidate?.range;
  if (
    typeof candidate?.surface !== 'string' ||
    typeof candidate.kind !== 'string' ||
    typeof candidate.blockId !== 'string' ||
    typeof candidate.occurrence !== 'number' ||
    !Number.isFinite(candidate.occurrence) ||
    !range ||
    typeof range.start !== 'number' ||
    typeof range.end !== 'number' ||
    !Number.isFinite(range.start) ||
    !Number.isFinite(range.end)
  ) {
    return candidateIdFor({
      algorithmVersion: ALGORITHM_VERSION,
      surface: candidate?.surface ?? null,
      normalizedSurface: candidate?.normalizedSurface ?? null,
      kind: candidate?.kind ?? null,
      range: candidate?.range ?? null,
      blockId: candidate?.blockId ?? null,
      occurrence: candidate?.occurrence ?? null,
    });
  }
  const json =
    `{"algorithmVersion":${JSON.stringify(ALGORITHM_VERSION)},` +
    `"blockId":${JSON.stringify(candidate.blockId)},` +
    `"kind":${JSON.stringify(candidate.kind)},` +
    `"normalizedSurface":${JSON.stringify(candidate.normalizedSurface ?? null)},` +
    `"occurrence":${JSON.stringify(candidate.occurrence)},` +
    `"range":{"end":${JSON.stringify(range.end)},"start":${JSON.stringify(range.start)}},` +
    `"surface":${JSON.stringify(candidate.surface)}}`;
  return `cand_${fastHashHex(json, 20)}`;
}

/** Existing id when present, otherwise a deterministic id derived from the candidate. */
export function candidateIdOf(candidate: Candidate, source: string): string {
  if (typeof candidate?.candidateId === 'string' && candidate.candidateId.length > 0) {
    return candidate.candidateId;
  }
  return candidateIdFor({
    algorithmVersion: ALGORITHM_VERSION,
    surface: candidate?.surface ?? null,
    range: candidate?.range ?? null,
    blockId: candidate?.blockId ?? null,
    kind: candidate?.kind ?? null,
    occurrence: candidate?.occurrence ?? null,
    sourceLength: source.length,
  });
}

export function candidateRangeKey(candidate: Candidate, source: string): string | null {
  const range = validSourceRange(candidate?.range, source);
  return range ? rangeKeyOf(range) : null;
}

/**
 * Normalize a source surface for repeat/leak grouping. Normalization failures
 * fall back to a conservative local form so a malformed profile cannot throw.
 */
export function normalizeSurface(text: string, profile?: NormalizationProfile): string {
  try {
    return normalizeAnswer(text, profile);
  } catch {
    let out = text.trim().replace(/\s+/g, ' ');
    if (profile?.stripDiacritics) {
      out = out.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    }
    if (profile?.caseFold !== false) out = out.toLowerCase();
    if (profile?.stripTrailingPunctuation) {
      out = out.replace(/[.,;:!?]+$/, '');
    }
    return out;
  }
}

export function comparePreparedDocOrder(a: PreparedCandidate, b: PreparedCandidate): number {
  return (
    a.range.start - b.range.start ||
    a.range.end - b.range.end ||
    (a.candidateId < b.candidateId ? -1 : a.candidateId > b.candidateId ? 1 : 0)
  );
}

export function dedupeStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}
