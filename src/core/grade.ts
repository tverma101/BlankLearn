import { generateClozeInternal } from './generate.js';
import {
  isConservativeTypoMatch,
  normalizeAnswer,
  resolveNormalizationProfile,
} from './normalize.js';
import type {
  GradeRequest,
  GradeResponse,
  GradeResult,
  InternalBlank,
} from './types.js';

/**
 * Grading replays deterministic generation from the original
 * `generationInput` and compares normalized submissions against the hidden
 * answers and their accepted-answer aliases. Client-provided expected
 * answers are never trusted; only `blankId` + typed value are read.
 *
 * Contract judgment for malformed submissions: because `GradeResponse` has no
 * error channel and every result must describe a real blank, an exerciseId
 * mismatch, a duplicate blankId, or an unknown blankId is a validation error
 * (thrown `GradeValidationError`) rather than a fabricated incorrect result.
 * The server layer should map these to a 400-style response. Missing answers
 * for known blanks are not errors: they grade as `unanswered`.
 */

export type GradeValidationErrorCode =
  | 'INVALID_GRADE_REQUEST'
  | 'EXERCISE_ID_MISMATCH'
  | 'DUPLICATE_BLANK_ID'
  | 'UNKNOWN_BLANK_ID';

export class GradeValidationError extends Error {
  readonly code: GradeValidationErrorCode;

  constructor(code: GradeValidationErrorCode, message: string) {
    super(message);
    this.name = 'GradeValidationError';
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

function coerceBlankId(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value == null) return '';
  return String(value);
}

function coerceSubmittedValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value == null) return '';
  return String(value);
}

type AnswerCandidate = {
  /** Alias text as stored on the blank, or null for the primary answer. */
  alias: string | null;
  normalized: string;
};

function buildCandidates(
  blank: InternalBlank,
  profile: ReturnType<typeof resolveNormalizationProfile>,
): { expectedRaw: string; normalizedExpected: string; candidates: AnswerCandidate[] } {
  // Recompute from the raw answer under the grading profile rather than
  // trusting `normalizedAnswer`, which generation may have computed under a
  // different (or partial) normalization. Fall back to it only if a runtime
  // blank somehow lacks `answer`.
  const expectedRaw =
    typeof blank.answer === 'string' && blank.answer !== ''
      ? blank.answer
      : typeof blank.normalizedAnswer === 'string'
        ? blank.normalizedAnswer
        : '';
  const normalizedExpected = normalizeAnswer(expectedRaw, profile);

  const candidates: AnswerCandidate[] = [
    { alias: null, normalized: normalizedExpected },
  ];
  const aliases = Array.isArray(blank.acceptedAnswers) ? blank.acceptedAnswers : [];
  const seen = new Set<string>([normalizedExpected]);
  for (const alias of aliases) {
    if (typeof alias !== 'string') continue;
    const normalized = normalizeAnswer(alias, profile);
    if (normalized === '' || seen.has(normalized)) continue;
    seen.add(normalized);
    candidates.push({ alias, normalized });
  }
  return { expectedRaw, normalizedExpected, candidates };
}

export function gradeAnswers(request: GradeRequest): GradeResponse {
  if (!request || typeof request !== 'object') {
    throw new GradeValidationError(
      'INVALID_GRADE_REQUEST',
      'gradeAnswers requires a GradeRequest object.',
    );
  }
  if (!request.generationInput || typeof request.generationInput !== 'object') {
    throw new GradeValidationError(
      'INVALID_GRADE_REQUEST',
      'GradeRequest.generationInput is required.',
    );
  }
  if (!Array.isArray(request.answers)) {
    throw new GradeValidationError(
      'INVALID_GRADE_REQUEST',
      'GradeRequest.answers must be an array of { blankId, value }.',
    );
  }

  // Replay deterministic generation; this is the only source of truth for
  // the exercise identity, blank set, and hidden answers.
  const engine = generateClozeInternal(request.generationInput, {
    validateOverrides: true,
  });

  if (request.exerciseId != null && request.exerciseId !== engine.exerciseId) {
    throw new GradeValidationError(
      'EXERCISE_ID_MISMATCH',
      `Submitted answers belong to exercise "${request.exerciseId}", ` +
        `but the generation input replayed to exercise "${engine.exerciseId}".`,
    );
  }

  const profile = resolveNormalizationProfile(request.generationInput.normalization);
  const knownBlankIds = new Set(engine.blanks.map((blank) => blank.blankId));

  const submittedByBlankId = new Map<string, string>();
  for (let i = 0; i < request.answers.length; i += 1) {
    const entry: unknown = request.answers[i];
    if (!entry || typeof entry !== 'object') {
      throw new GradeValidationError(
        'INVALID_GRADE_REQUEST',
        `GradeRequest.answers[${i}] must be an object with blankId and value.`,
      );
    }
    const record = entry as { blankId?: unknown; value?: unknown };
    const blankId = coerceBlankId(record.blankId);
    if (submittedByBlankId.has(blankId)) {
      throw new GradeValidationError(
        'DUPLICATE_BLANK_ID',
        `Duplicate submitted answer for blank "${blankId}".`,
      );
    }
    submittedByBlankId.set(blankId, coerceSubmittedValue(record.value));
  }

  for (const blankId of submittedByBlankId.keys()) {
    if (!knownBlankIds.has(blankId)) {
      throw new GradeValidationError(
        'UNKNOWN_BLANK_ID',
        `Submitted answer references unknown blank "${blankId}" for exercise "${engine.exerciseId}".`,
      );
    }
  }

  const results: GradeResult[] = engine.blanks.map((blank) => {
    const { expectedRaw, normalizedExpected, candidates } = buildCandidates(blank, profile);
    const hasSubmission = submittedByBlankId.has(blank.blankId);
    const submitted = hasSubmission ? (submittedByBlankId.get(blank.blankId) as string) : null;
    const normalizedSubmitted = hasSubmission
      ? normalizeAnswer(submitted as string, profile)
      : null;

    if (normalizedSubmitted === null || normalizedSubmitted === '') {
      return {
        blankId: blank.blankId,
        status: 'unanswered',
        submitted,
        normalizedSubmitted,
        expected: expectedRaw,
        normalizedExpected,
        matchedAlias: null,
      };
    }

    // Exact normalized match wins first (primary, then aliases in order),
    // then conservative typo tolerance (primary, then aliases) when configured.
    const exactMatch = candidates.find((c) => c.normalized === normalizedSubmitted);
    if (exactMatch) {
      return {
        blankId: blank.blankId,
        status: 'correct',
        submitted,
        normalizedSubmitted,
        expected: expectedRaw,
        normalizedExpected,
        matchedAlias: exactMatch.alias,
      };
    }

    if (profile.typoTolerance === 'conservative') {
      const typoMatch = candidates.find((c) =>
        isConservativeTypoMatch(c.normalized, normalizedSubmitted),
      );
      if (typoMatch) {
        return {
          blankId: blank.blankId,
          status: 'correct',
          submitted,
          normalizedSubmitted,
          expected: expectedRaw,
          normalizedExpected,
          matchedAlias: typoMatch.alias,
        };
      }
    }

    return {
      blankId: blank.blankId,
      status: 'incorrect',
      submitted,
      normalizedSubmitted,
      expected: expectedRaw,
      normalizedExpected,
      matchedAlias: null,
    };
  });

  let correct = 0;
  let incorrect = 0;
  let unanswered = 0;
  for (const result of results) {
    if (result.status === 'correct') correct += 1;
    else if (result.status === 'incorrect') incorrect += 1;
    else unanswered += 1;
  }
  const total = results.length;

  return {
    exerciseId: engine.exerciseId,
    score: {
      correct,
      incorrect,
      unanswered,
      total,
      ratio: total === 0 ? 0 : correct / total,
    },
    results,
    warnings: [...engine.warnings],
  };
}
