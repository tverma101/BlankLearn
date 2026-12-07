import { ALGORITHM_VERSION, MAX_SOURCE_BYTES } from './constants.js';
import { extractCandidates } from './candidates.js';
import { isRecord, stableCandidateId } from './candidate-utils.js';
import { parseMarkdownDocument } from './markdown.js';
import {
  normalizeGenerationRequest,
  sanitizeParsed,
  sourceByteLength,
  roughWordCount,
} from './request.js';
import { finalizeWarnings, pushSanitizedWarnings } from './warnings.js';
import type { AnalyzeRequest, AnalyzeResponse, Candidate, ClozeWarning, ProtectedSpan } from './types.js';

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
  const request = normalizeGenerationRequest(input, warnings);
  const source = request.source;

  if (sourceByteLength(source) > MAX_SOURCE_BYTES) {
    warnings.push({
      code: 'SOURCE_TOO_LARGE',
      message: `Source exceeds the ${Math.floor(MAX_SOURCE_BYTES / 1024)} KiB engine limit; no candidates were produced.`,
    });
    return {
      algorithmVersion: ALGORITHM_VERSION,
      candidates: [],
      protectedSpans: [],
      warnings: finalizeWarnings(warnings),
      stats: {
        wordCount: 0,
        candidateCount: 0,
        eligibleCandidateCount: 0,
        protectedSpanCount: 0,
      },
    };
  }

  let parsed: ReturnType<typeof sanitizeParsed>;
  try {
    parsed = sanitizeParsed(parseMarkdownDocument(source), source);
  } catch {
    warnings.push({
      code: 'UNSUPPORTED_MARKDOWN_SKIPPED',
      message: 'Markdown parsing failed; no candidates were produced.',
    });
    return {
      algorithmVersion: ALGORITHM_VERSION,
      candidates: [],
      protectedSpans: [],
      warnings: finalizeWarnings(warnings),
      stats: {
        wordCount: roughWordCount(source),
        candidateCount: 0,
        eligibleCandidateCount: 0,
        protectedSpanCount: 0,
      },
    };
  }

  const protectedSpans: ProtectedSpan[] = parsed.protectedSpans.map((span) => ({ ...span }));
  pushSanitizedWarnings(warnings, parsed.warnings);

  let candidates: Candidate[] = [];
  try {
    const extraction = extractCandidates(parsed, request.generationInput);
    candidates = (extraction.candidates.filter(isRecord) as Candidate[]).map((candidate) => ({
      ...candidate,
      candidateId: stableCandidateId(candidate),
    }));
    pushSanitizedWarnings(warnings, extraction.warnings);
  } catch {
    warnings.push({
      code: 'UNSUPPORTED_MARKDOWN_SKIPPED',
      message: 'Candidate extraction failed; no candidates were produced.',
    });
  }

  return {
    algorithmVersion: ALGORITHM_VERSION,
    candidates,
    protectedSpans,
    warnings: finalizeWarnings(warnings),
    stats: {
      wordCount: parsed.wordCount,
      candidateCount: candidates.length,
      eligibleCandidateCount: candidates.filter((candidate) => candidate?.eligible === true).length,
      protectedSpanCount: protectedSpans.length,
    },
  };
}
