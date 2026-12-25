import { ZodError } from 'zod';
import type { ClozeWarning, ProblemDetails } from '../core/types.js';

/**
 * RFC 9457 problem-details errors for the HTTP layer.
 *
 * Domain codes are part of the public API contract. Framework problems
 * (unknown route, wrong method, unexpected failure) reuse the same shape
 * with additional codes so clients never receive Fastify's default HTML/JSON
 * error envelopes.
 */
export const PROBLEM_CODES = [
  'VALIDATION',
  'PAYLOAD_TOO_LARGE',
  'UNSUPPORTED_MEDIA_TYPE',
  'NO_ELIGIBLE_CANDIDATES',
  'OVERRIDE_CONFLICT',
  'OVERRIDE_NOT_FOUND',
  'OVERRIDE_FRAGMENT',
  'PROTECTED_OVERRIDE',
  'EXERCISE_MISMATCH',
  // Framework-level problems, mapped for consistency.
  'NOT_FOUND',
  'METHOD_NOT_ALLOWED',
  'TOO_MANY_REQUESTS',
  'INTERNAL_ERROR'
] as const;

export type ProblemCode = (typeof PROBLEM_CODES)[number];

const PROBLEM_STATUS: Record<ProblemCode, number> = {
  VALIDATION: 400,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  NO_ELIGIBLE_CANDIDATES: 422,
  OVERRIDE_CONFLICT: 409,
  OVERRIDE_NOT_FOUND: 422,
  OVERRIDE_FRAGMENT: 422,
  PROTECTED_OVERRIDE: 422,
  EXERCISE_MISMATCH: 409,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  TOO_MANY_REQUESTS: 429,
  INTERNAL_ERROR: 500
};

const PROBLEM_TITLE: Record<ProblemCode, string> = {
  VALIDATION: 'Validation failed',
  PAYLOAD_TOO_LARGE: 'Payload too large',
  UNSUPPORTED_MEDIA_TYPE: 'Unsupported media type',
  NO_ELIGIBLE_CANDIDATES: 'No eligible candidates',
  OVERRIDE_CONFLICT: 'Override conflict',
  OVERRIDE_NOT_FOUND: 'Override not found',
  OVERRIDE_FRAGMENT: 'Override fragment',
  PROTECTED_OVERRIDE: 'Protected override',
  EXERCISE_MISMATCH: 'Exercise mismatch',
  NOT_FOUND: 'Not found',
  METHOD_NOT_ALLOWED: 'Method not allowed',
  TOO_MANY_REQUESTS: 'Too many requests',
  INTERNAL_ERROR: 'Internal server error'
};

/** Codes a core error object may carry that should normalize to a public code. */
const PROBLEM_CODE_ALIASES: Record<string, ProblemCode> = {
  VALIDATION_ERROR: 'VALIDATION',
  INVALID_INPUT: 'VALIDATION',
  BAD_REQUEST: 'VALIDATION',
  ERR_BAD_REQUEST: 'VALIDATION',
  SOURCE_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  UNSUPPORTED_MEDIA: 'UNSUPPORTED_MEDIA_TYPE',
  NO_CANDIDATES: 'NO_ELIGIBLE_CANDIDATES',
  NOT_FOUND: 'NOT_FOUND',
  // Codes thrown by the core grading layer (GradeValidationError).
  EXERCISE_ID_MISMATCH: 'EXERCISE_MISMATCH',
  INVALID_GRADE_REQUEST: 'VALIDATION',
  DUPLICATE_BLANK_ID: 'VALIDATION',
  UNKNOWN_BLANK_ID: 'VALIDATION'
};

export class ProblemError extends Error {
  readonly status: number;
  readonly code: ProblemCode;
  readonly detail: string;
  readonly errors?: unknown[];
  readonly warnings?: ClozeWarning[];

  constructor(
    code: ProblemCode,
    detail: string,
    errors?: unknown[],
    warnings?: ClozeWarning[]
  ) {
    super(detail);
    this.name = 'ProblemError';
    this.code = code;
    this.status = PROBLEM_STATUS[code];
    this.detail = detail;
    this.errors = errors;
    this.warnings = warnings;
  }

  toProblem(instance?: string): ProblemDetails {
    return {
      type: `https://blanklearn.local/problems/${this.code.toLowerCase()}`,
      title: PROBLEM_TITLE[this.code],
      status: this.status,
      code: this.code,
      detail: this.detail,
      ...(instance ? { instance } : {}),
      ...(this.errors ? { errors: this.errors } : {}),
      ...(this.warnings ? { warnings: this.warnings } : {})
    };
  }
}

export function formatValidationIssues(
  issues: ReadonlyArray<{ path: ReadonlyArray<unknown>; message: string; code: string }>
): Array<{ path: string; message: string; code: string }> {
  return issues.map((issue) => ({
    path: issue.path.map((segment) => String(segment)).join('.'),
    message: issue.message,
    code: issue.code
  }));
}

function recordOf(error: unknown): Record<string, unknown> | null {
  return error !== null && typeof error === 'object'
    ? (error as Record<string, unknown>)
    : null;
}

function stringProp(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Trim a core error message for use as problem detail without leaking stacks. */
function cleanDetail(message: string | undefined, fallback: string): string {
  const cleaned = message?.trim().replace(/\s+/g, ' ').slice(0, 500);
  return cleaned ? cleaned : fallback;
}

function isKnownProblemCode(value: string): value is ProblemCode {
  return (PROBLEM_CODES as ReadonlyArray<string>).includes(value);
}

/**
 * Map any thrown value (zod, Fastify, or core domain errors) to a
 * ProblemError. Core errors are recognized first by an explicit `code`,
 * then by stable message patterns from the core contract; anything else is
 * masked as a generic 500.
 */
export function problemFromUnknown(error: unknown): ProblemError {
  if (error instanceof ProblemError) {
    return error;
  }

  if (error instanceof ZodError) {
    return new ProblemError(
      'VALIDATION',
      'Request body failed validation.',
      formatValidationIssues(error.issues)
    );
  }

  const record = recordOf(error);
  const message = error instanceof Error ? error.message : undefined;
  const rawCode =
    record !== null
      ? (stringProp(record, 'code') ??
        stringProp(record, 'problemCode') ??
        stringProp(record, 'errorCode'))
      : undefined;

  // Fastify parser/routing errors arrive before any route handler runs.
  if (rawCode?.startsWith('FST_')) {
    if (rawCode === 'FST_STATIC_FORBIDDEN_PATH') {
      // A static path containing NULs, backslashes, or traversal is missing,
      // not a server failure. Keep the contract at 404 without leaking why.
      return new ProblemError('NOT_FOUND', 'Route not found.');
    }
    if (rawCode.includes('BODY_TOO_LARGE')) {
      return new ProblemError(
        'PAYLOAD_TOO_LARGE',
        'Request body is too large.'
      );
    }
    if (rawCode.includes('INVALID_MEDIA_TYPE')) {
      return new ProblemError(
        'UNSUPPORTED_MEDIA_TYPE',
        'Content-Type must be application/json.'
      );
    }
    if (
      rawCode.includes('INVALID_JSON') ||
      rawCode.includes('JSON_BODY') ||
      rawCode.includes('EMPTY_BODY')
    ) {
      return new ProblemError('VALIDATION', 'Request body must be valid JSON.');
    }
    const statusCode = record?.statusCode ?? record?.status;
    if (statusCode === 405 || rawCode.includes('METHOD_NOT_ALLOWED')) {
      return new ProblemError(
        'METHOD_NOT_ALLOWED',
        cleanDetail(message, 'Method not allowed for this route.')
      );
    }
    if (statusCode === 404) {
      return new ProblemError(
        'NOT_FOUND',
        cleanDetail(message, 'Route not found.')
      );
    }
  }

  // Explicit machine-readable codes carried by core errors.
  if (rawCode) {
    const upperCode = rawCode.toUpperCase();
    if (isKnownProblemCode(upperCode)) {
      return new ProblemError(
        upperCode,
        cleanDetail(message, PROBLEM_TITLE[upperCode] + '.')
      );
    }
    const alias = PROBLEM_CODE_ALIASES[upperCode];
    if (alias) {
      return new ProblemError(alias, cleanDetail(message, PROBLEM_TITLE[alias] + '.'));
    }
  }

  const haystack = `${rawCode ?? ''} ${message ?? ''} ${
    error instanceof Error ? error.name : ''
  }`.toLowerCase();

  if (/exercise/.test(haystack) && /mismatch|does not match|matched|different/.test(haystack)) {
    return new ProblemError(
      'EXERCISE_MISMATCH',
      cleanDetail(message, 'exerciseId does not match the replayed generation.')
    );
  }
  if (/unsupported media|media type/.test(haystack)) {
    return new ProblemError(
      'UNSUPPORTED_MEDIA_TYPE',
      cleanDetail(message, 'Content-Type must be application/json.')
    );
  }
  // A stack overflow is never a size problem: "Maximum call stack size
  // exceeded" would otherwise match the too-large heuristic below and tell
  // the learner their (small) notes are too big. Mask it as a 500.
  if (/call stack|too much recursion/.test(haystack)) {
    return new ProblemError(
      'INTERNAL_ERROR',
      'An unexpected error occurred. Please try again later.'
    );
  }
  if (
    /payload too large|too large/.test(haystack) ||
    (/exceed/.test(haystack) && /size|bytes|kib|limit/.test(haystack))
  ) {
    return new ProblemError(
      'PAYLOAD_TOO_LARGE',
      cleanDetail(message, 'Request payload is too large.')
    );
  }
  if (/protected/.test(haystack) && /override|include|select|blank|span/.test(haystack)) {
    return new ProblemError(
      'PROTECTED_OVERRIDE',
      cleanDetail(message, 'A manual override targets a protected span.')
    );
  }
  if (
    /conflict/.test(haystack) ||
    /both.*include.*exclude/.test(haystack) ||
    /included and excluded/.test(haystack)
  ) {
    return new ProblemError(
      'OVERRIDE_CONFLICT',
      cleanDetail(message, 'Conflicting manual overrides.')
    );
  }
  if (
    /(override|selector|candidate)/.test(haystack) &&
    /not found|unknown|no such|does not exist/.test(haystack)
  ) {
    return new ProblemError(
      'OVERRIDE_NOT_FOUND',
      cleanDetail(message, 'A manual override selector was not found.')
    );
  }
  if (/no eligible|no candidates|no selectable|no candidate/.test(haystack)) {
    return new ProblemError(
      'NO_ELIGIBLE_CANDIDATES',
      cleanDetail(message, 'No eligible candidates could be selected.')
    );
  }

  // Zod-shaped errors from another module instance still carry `issues`.
  if (record !== null && Array.isArray(record.issues)) {
    const issues = record.issues as Array<{
      path?: ReadonlyArray<unknown>;
      message?: unknown;
      code?: unknown;
    }>;
    return new ProblemError(
      'VALIDATION',
      'Request body failed validation.',
      issues.map((issue) => ({
        path: (issue.path ?? []).map((segment) => String(segment)).join('.'),
        message: typeof issue.message === 'string' ? issue.message : 'Invalid value.',
        code: typeof issue.code === 'string' ? issue.code : 'invalid'
      }))
    );
  }

  if (
    /validation/.test(haystack) ||
    (error instanceof Error && error.name === 'ValidationError')
  ) {
    return new ProblemError(
      'VALIDATION',
      cleanDetail(message, 'Request body failed validation.')
    );
  }

  const statusValue = record?.statusCode ?? record?.status;
  if (typeof statusValue === 'number') {
    if (statusValue === 413) {
      return new ProblemError('PAYLOAD_TOO_LARGE', 'Request body is too large.');
    }
    if (statusValue === 415) {
      return new ProblemError(
        'UNSUPPORTED_MEDIA_TYPE',
        'Content-Type must be application/json.'
      );
    }
    if (statusValue === 400) {
      return new ProblemError(
        'VALIDATION',
        cleanDetail(message, 'Request body failed validation.')
      );
    }
    if (statusValue === 404) {
      return new ProblemError('NOT_FOUND', cleanDetail(message, 'Route not found.'));
    }
    if (statusValue === 405) {
      return new ProblemError(
        'METHOD_NOT_ALLOWED',
        cleanDetail(message, 'Method not allowed for this route.')
      );
    }
  }

  return new ProblemError(
    'INTERNAL_ERROR',
    'An unexpected error occurred. Please try again later.'
  );
}
