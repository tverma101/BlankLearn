import { z } from 'zod';
import { MAX_SOURCE_BYTES } from '../core/constants.js';
import type {
  AnalyzeRequest,
  CandidateSelector,
  GenerationInput,
  GradeRequest,
  ManualOverrides,
  SourceRange
} from '../core/types.js';
import { MAX_CARDS } from '../core/facts.js';
import { MAX_TEST_QUESTIONS } from '../core/study.js';
import { ProblemError, formatValidationIssues } from './errors.js';

export { MAX_SOURCE_BYTES };

const MAX_SOURCE_CHARS = 1_000_000;
const MAX_ANSWERS = 10_000;
const MAX_OVERRIDE_SELECTORS = 1_000;

const difficultySchema = z
  .number()
  .int('difficulty must be an integer')
  .min(0, 'difficulty must be between 0 and 100')
  .max(100, 'difficulty must be between 0 and 100');

const sourceMarkdownSchema = z
  .string()
  .min(1, 'sourceMarkdown must not be empty')
  .max(MAX_SOURCE_CHARS, 'sourceMarkdown is too large');

const sourceRangeSchema = z
  .strictObject({
    start: z.number().int().min(0),
    end: z.number().int().min(0)
  })
  .superRefine((range, ctx) => {
    if (range.end <= range.start) {
      ctx.addIssue({
        code: 'custom',
        path: ['end'],
        message: 'range.end must be greater than range.start'
      });
    }
  });

const candidateSelectorSchema: z.ZodType<CandidateSelector> = z.union([
  z.strictObject({ candidateId: z.string().min(1).max(256) }),
  z.strictObject({
    text: z.string().min(1).max(10_000),
    occurrence: z.number().int().min(0).max(1_000_000).optional()
  }),
  z.strictObject({ range: sourceRangeSchema })
]);

const acceptedAnswersSchema = z
  .array(z.string().min(1).max(500))
  .max(50);

const includeSelectorSchema = z.union([
  z.strictObject({
    candidateId: z.string().min(1).max(256),
    acceptedAnswers: acceptedAnswersSchema.optional()
  }),
  z.strictObject({
    text: z.string().min(1).max(10_000),
    occurrence: z.number().int().min(0).max(1_000_000).optional(),
    acceptedAnswers: acceptedAnswersSchema.optional()
  }),
  z.strictObject({
    range: sourceRangeSchema,
    acceptedAnswers: acceptedAnswersSchema.optional()
  })
]);

const generationOptionsSchema = z.strictObject({
  targetBlankCount: z.number().int().min(0).max(100_000).nullable().optional(),
  maxBlanksPerBlock: z.number().int().min(0).max(100_000).optional(),
  minTokenGapWithinBlock: z.number().int().min(0).max(100_000).optional(),
  allowPhrases: z.boolean().optional(),
  includeMathExpressions: z.boolean().optional(),
  allowRepeatAnswers: z.boolean().optional(),
  hintLevel: z.enum(['auto', 'none', 'length', 'first-and-length']).optional()
});

const normalizationSchema = z.strictObject({
  caseFold: z.boolean().optional(),
  stripDiacritics: z.boolean().optional(),
  stripTrailingPunctuation: z.boolean().optional(),
  numericEquivalence: z.boolean().optional(),
  unitSpacingEquivalence: z.boolean().optional(),
  chemistryEquivalence: z.boolean().optional(),
  typoTolerance: z.enum(['none', 'conservative']).optional()
});

const manualOverridesSchema = z.strictObject({
  include: z.array(includeSelectorSchema).max(MAX_OVERRIDE_SELECTORS).optional(),
  exclude: z.array(candidateSelectorSchema).max(MAX_OVERRIDE_SELECTORS).optional()
});

const generationInputShape = {
  sourceMarkdown: sourceMarkdownSchema,
  options: generationOptionsSchema.optional(),
  normalization: normalizationSchema.optional(),
  overrides: manualOverridesSchema.optional()
} as const;

const generationInputSchema = z.strictObject({
  ...generationInputShape,
  difficulty: difficultySchema
});

const analyzeRequestSchema = z.strictObject({
  ...generationInputShape,
  difficulty: difficultySchema.optional()
});

const submittedAnswerSchema = z.strictObject({
  blankId: z.string().min(1).max(256),
  value: z.string().max(2_000)
});

const gradeRequestSchema = z
  .strictObject({
    generationInput: generationInputSchema,
    exerciseId: z.string().min(1).max(256).optional(),
    answers: z.array(submittedAnswerSchema).max(MAX_ANSWERS)
  })
  .superRefine((request, ctx) => {
    const seen = new Set<string>();
    request.answers.forEach((answer, index) => {
      if (seen.has(answer.blankId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['answers', index, 'blankId'],
          message: `Duplicate answer for blankId "${answer.blankId}"`
        });
      }
      seen.add(answer.blankId);
    });
  });

function validationError(error: z.ZodError): ProblemError {
  return new ProblemError(
    'VALIDATION',
    'Request body failed validation.',
    formatValidationIssues(error.issues)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Legacy clients may still send the removed no-op `locale` field and the
 * `shuffle`/`seed` options. They are accepted only to keep old payloads
 * working; stripping them here means they never become typed settings or
 * reach the engine.
 */
function stripLegacyGenerationFields(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const cleaned = { ...value };
  delete cleaned['locale'];
  const options = cleaned['options'];
  if (isRecord(options)) {
    const cleanedOptions = { ...options };
    delete cleanedOptions['shuffle'];
    delete cleanedOptions['seed'];
    cleaned['options'] = cleanedOptions;
  }
  return cleaned;
}

function stripLegacyGradeFields(body: unknown): unknown {
  if (!isRecord(body) || !isRecord(body['generationInput'])) return body;
  return {
    ...body,
    generationInput: stripLegacyGenerationFields(body['generationInput'])
  };
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function assertSourceWithinLimit(sourceMarkdown: unknown): void {
  if (typeof sourceMarkdown !== 'string') {
    return;
  }
  const bytes = byteLength(sourceMarkdown);
  if (bytes > MAX_SOURCE_BYTES) {
    throw new ProblemError(
      'PAYLOAD_TOO_LARGE',
      `sourceMarkdown exceeds the 100 KiB limit (${bytes} bytes).`
    );
  }
}

function sourceMarkdownOf(body: unknown, nested: boolean): unknown {
  if (!isRecord(body)) return undefined;
  if (!nested) return body['sourceMarkdown'];
  return isRecord(body['generationInput'])
    ? body['generationInput']['sourceMarkdown']
    : undefined;
}

export function parseGenerationInput(body: unknown): GenerationInput {
  // Size wins over other validation so oversize sources are always 413,
  // regardless of which other fields might also be wrong.
  assertSourceWithinLimit(sourceMarkdownOf(body, false));
  const result = generationInputSchema.safeParse(stripLegacyGenerationFields(body));
  if (!result.success) {
    throw validationError(result.error);
  }
  return result.data;
}

export function parseAnalyzeRequest(body: unknown): AnalyzeRequest {
  assertSourceWithinLimit(sourceMarkdownOf(body, false));
  const result = analyzeRequestSchema.safeParse(stripLegacyGenerationFields(body));
  if (!result.success) {
    throw validationError(result.error);
  }
  return result.data;
}

export function parseGradeRequest(body: unknown): GradeRequest {
  assertSourceWithinLimit(sourceMarkdownOf(body, true));
  const result = gradeRequestSchema.safeParse(stripLegacyGradeFields(body));
  if (!result.success) {
    throw validationError(result.error);
  }
  return result.data;
}

function selectorKey(selector: CandidateSelector | { range: SourceRange }): string {
  if ('candidateId' in selector) {
    return `candidateId:${selector.candidateId}`;
  }
  if ('text' in selector) {
    return `text:${selector.text}#${selector.occurrence ?? ''}`;
  }
  return `range:${selector.range.start}-${selector.range.end}`;
}

/**
 * Exact include/exclude repeats of the same selector are a conflict no
 * matter how the core resolves selectors. Semantic checks (selector exists,
 * targets a protected span) stay in the core and surface via error mapping.
 */
export function assertNoOverrideConflicts(overrides: ManualOverrides | undefined): void {
  if (!overrides?.include?.length || !overrides.exclude?.length) {
    return;
  }
  const excluded = new Set(overrides.exclude.map(selectorKey));
  for (const selector of overrides.include) {
    if (excluded.has(selectorKey(selector))) {
      throw new ProblemError(
        'OVERRIDE_CONFLICT',
        'The same candidate is both included and excluded by manual overrides.'
      );
    }
  }
}

// ── Study modes: cards, practice test, learn ─────────────────────────────────
// Stateless like grading: every request carries the notes, and the server
// rebuilds the cards (and the paper) from them.

const seedSchema = z.string().min(1).max(200);
const cardIdSchema = z.string().regex(/^card_[0-9a-f]{16}$/, 'cardId is not a card id');
const testConfigSchema = z.strictObject({
  count: z.number().int().min(1).max(MAX_TEST_QUESTIONS),
  types: z.array(z.enum(['written', 'choice', 'true-false', 'matching'])).min(1).max(4),
  answerWith: z.enum(['term', 'definition', 'both'])
});
const cardTextSchema = z.string().trim().min(1).max(1_000);
const cardEditsSchema = z.strictObject({
  changed: z.record(cardIdSchema, z.strictObject({ term: cardTextSchema, definition: cardTextSchema })).optional(),
  deleted: z.array(cardIdSchema).max(MAX_CARDS).optional(),
  added: z.array(z.strictObject({ term: cardTextSchema, definition: cardTextSchema })).max(MAX_CARDS).optional()
});
const testShape = {
  sourceMarkdown: sourceMarkdownSchema,
  edits: cardEditsSchema.optional(),
  config: testConfigSchema,
  seed: seedSchema,
  /** Restrict the paper to these cards ("retake missed", "starred only"). */
  cardIds: z.array(cardIdSchema).max(MAX_CARDS).optional()
};
const testAnswerSchema = z.union([
  z.string().max(2_000),
  z.number().int().min(0).max(3),
  z.boolean(),
  z.array(z.number().int().min(0).max(3)).max(4),
  z.null()
]);
const masterySchema = z.record(cardIdSchema, z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]));

const cardsRequestSchema = z.strictObject({ sourceMarkdown: sourceMarkdownSchema, edits: cardEditsSchema.optional() });
const testRequestSchema = z.strictObject(testShape);
const testGradeRequestSchema = z.strictObject({
  ...testShape,
  testId: z.string().min(1).max(100),
  answers: z.record(z.string().regex(/^q\d{1,3}$/), testAnswerSchema)
});
const learnRoundRequestSchema = z.strictObject({
  sourceMarkdown: sourceMarkdownSchema,
  edits: cardEditsSchema.optional(),
  mastery: masterySchema,
  seed: seedSchema
});
const learnAnswerRequestSchema = z.strictObject({
  sourceMarkdown: sourceMarkdownSchema,
  edits: cardEditsSchema.optional(),
  mastery: masterySchema,
  cardId: cardIdSchema,
  type: z.enum(['choice', 'written']),
  response: z.string().max(2_000),
  override: z.boolean().optional()
});

function parseStudy<T>(schema: z.ZodType<T>, body: unknown): T {
  assertSourceWithinLimit(sourceMarkdownOf(body, false));
  const result = schema.safeParse(body);
  if (!result.success) {
    throw validationError(result.error);
  }
  return result.data;
}

export const parseCardsRequest = (body: unknown) => parseStudy(cardsRequestSchema, body);
export const parseTestRequest = (body: unknown) => parseStudy(testRequestSchema, body);
export const parseTestGradeRequest = (body: unknown) => parseStudy(testGradeRequestSchema, body);
export const parseLearnRoundRequest = (body: unknown) => parseStudy(learnRoundRequestSchema, body);
export const parseLearnAnswerRequest = (body: unknown) => parseStudy(learnAnswerRequestSchema, body);
