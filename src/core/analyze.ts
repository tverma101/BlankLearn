import { ALGORITHM_VERSION } from './constants.js';
import { extractCandidates } from './candidates.js';
import { candidateIdFor } from './hash.js';
import { parseMarkdownDocument } from './markdown.js';
import type {
  AnalyzeRequest,
  AnalyzeResponse,
  Candidate,
  ClozeWarning,
  GenerationInput,
  ProtectedSpan,
} from './types.js';

/**
 * Analyze a Markdown source for cloze candidates without generating an
 * exercise. This backs the manual-review/override UX: it returns every
 * extracted candidate (eligible or not, with reasons), the protected
 * spans candidates must avoid, and pipeline warnings.
 *
 * Difficulty defaults to 50 and is clamped to 0..100. The function never
 * throws on pathological Markdown: a parser or extractor failure yields
 * an empty candidate list plus an `UNSUPPORTED_MARKDOWN_SKIPPED`
 * warning instead of an exception. Deterministic for identical input.
 */
export function analyzeCandidates(input: AnalyzeRequest): AnalyzeResponse {
  const warnings: ClozeWarning[] = [];
  const source = safeSourceMarkdown(input);
  const difficulty = clampDifficultyValue(
    (input as { difficulty?: unknown } | null | undefined)?.difficulty,
    warnings
  );

  const generationInput: GenerationInput = {
    ...(isRecord(input) ? (input as unknown as GenerationInput) : {}),
    sourceMarkdown: source,
    difficulty,
  };

  let parsed: ReturnType<typeof parseMarkdownDocument>;
  try {
    parsed = parseMarkdownDocument(source);
  } catch {
    warnings.push({
      code: 'UNSUPPORTED_MARKDOWN_SKIPPED',
      message: 'Markdown parsing failed; no candidates were produced.',
    });
    return {
      algorithmVersion: ALGORITHM_VERSION,
      candidates: [],
      protectedSpans: [],
      warnings: dedupeWarnings(warnings),
      stats: {
        wordCount: roughWordCount(source),
        candidateCount: 0,
        eligibleCandidateCount: 0,
        protectedSpanCount: 0,
      },
    };
  }

  const protectedSpans: ProtectedSpan[] = Array.isArray(parsed?.protectedSpans)
    ? parsed.protectedSpans.filter(isRecord).map((span) => ({ ...(span as ProtectedSpan) }))
    : [];
  pushSanitizedWarnings(warnings, parsed?.warnings);

  let candidates: Candidate[] = [];
  try {
    const extraction = extractCandidates(parsed, generationInput);
    if (Array.isArray(extraction?.candidates)) {
      candidates = (extraction.candidates.filter(isRecord) as Candidate[]).map(
        withStableCandidateId
      );
    }
    pushSanitizedWarnings(warnings, extraction?.warnings);
  } catch {
    warnings.push({
      code: 'UNSUPPORTED_MARKDOWN_SKIPPED',
      message: 'Candidate extraction failed; no candidates were produced.',
    });
  }

  const wordCount =
    typeof parsed?.wordCount === 'number' && Number.isFinite(parsed.wordCount)
      ? parsed.wordCount
      : roughWordCount(source);

  return {
    algorithmVersion: ALGORITHM_VERSION,
    candidates,
    protectedSpans,
    warnings: dedupeWarnings(warnings),
    stats: {
      wordCount,
      candidateCount: candidates.length,
      eligibleCandidateCount: candidates.filter((candidate) => candidate?.eligible === true).length,
      protectedSpanCount: protectedSpans.length,
    },
  };
}

/**
 * Replace the extractor's candidate id with a stable content hash
 * (`cand_<20 hex>` over surface/range/block/kind/occurrence), so ids
 * exposed by the API do not shift when unrelated candidates are added.
 */
function withStableCandidateId(candidate: Candidate): Candidate {
  return {
    ...candidate,
    candidateId: candidateIdFor({
      algorithmVersion: ALGORITHM_VERSION,
      surface: candidate.surface ?? null,
      normalizedSurface: candidate.normalizedSurface ?? null,
      kind: candidate.kind ?? null,
      range: candidate.range ?? null,
      blockId: candidate.blockId ?? null,
      occurrence: candidate.occurrence ?? null,
    }),
  };
}

function safeSourceMarkdown(input: unknown): string {
  if (!isRecord(input)) return '';
  const raw: unknown = (input as { sourceMarkdown?: unknown }).sourceMarkdown;
  if (typeof raw === 'string') return raw;
  if (raw === null || raw === undefined) return '';
  try {
    return String(raw);
  } catch {
    return '';
  }
}

function clampDifficultyValue(raw: unknown, warnings: ClozeWarning[]): number {
  if (raw === undefined) return 50;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    warnings.push({
      code: 'TARGET_CLAMPED',
      message: 'Difficulty was invalid and has been defaulted to 50.',
    });
    return 50;
  }
  const rounded = Math.round(raw);
  if (rounded < 0) {
    warnings.push({ code: 'TARGET_CLAMPED', message: 'Difficulty clamped to 0.' });
    return 0;
  }
  if (rounded > 100) {
    warnings.push({ code: 'TARGET_CLAMPED', message: 'Difficulty clamped to 100.' });
    return 100;
  }
  return rounded;
}

function roughWordCount(source: string): number {
  try {
    return source.match(/\S+/g)?.length ?? 0;
  } catch {
    return 0;
  }
}

function pushSanitizedWarnings(target: ClozeWarning[], incoming: unknown): void {
  if (!Array.isArray(incoming)) return;
  for (const warning of incoming) {
    if (!isRecord(warning)) continue;
    const { code, message, range } = warning as ClozeWarning;
    if (typeof code !== 'string' || typeof message !== 'string') continue;
    const clean: ClozeWarning = { code, message };
    if (
      isRecord(range) &&
      typeof range.start === 'number' &&
      typeof range.end === 'number'
    ) {
      clean.range = { start: range.start, end: range.end };
    }
    target.push(clean);
  }
}

function dedupeWarnings(warnings: ClozeWarning[]): ClozeWarning[] {
  const seen = new Set<string>();
  const result: ClozeWarning[] = [];
  for (const warning of warnings) {
    const key = `${warning.code}|${warning.message}|${warning.range?.start ?? ''}|${warning.range?.end ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(warning);
    if (result.length >= 500) break;
  }
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
