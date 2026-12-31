import { z } from 'zod';
import { MAX_BLANKS_PER_GENERATION, MAX_SOURCE_BYTES } from '../core/constants.js';
import type {
  AnalyzeRequest,
  CandidateSelector,
  GenerationInput,
  GradeRequest
} from '../core/types.js';
import { MAX_DECOY_CARDS, MAX_DECOY_CHARS, MAX_DECOYS } from '../core/card-decoys.js';
import { MAX_TOPIC_CARDS, MAX_TOPIC_CHARS } from '../core/card-topics.js';
import { MAX_CARDS } from '../core/facts.js';
import { MAX_QUIZ_SOURCES } from '../core/quiz-cards.js';
import { MAX_MATCHING_CUES, MAX_TEST_QUESTIONS } from '../core/study.js';
import { ProblemError, formatValidationIssues } from './errors.js';

export { MAX_SOURCE_BYTES };

const MAX_SOURCE_CHARS = 1_000_000;
const MAX_ANSWERS = 10_000;
const MAX_OVERRIDE_SELECTORS = 1_000;
const MAX_CHANGED_EDITS = 1_000;
const MAX_MASTERY_ENTRIES = 1_000;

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
  // Selection never exceeds the core generation ceiling. Reject larger HTTP
  // values here rather than accepting work the engine will clamp anyway.
  targetBlankCount: z.number().int().min(0).max(MAX_BLANKS_PER_GENERATION).nullable().optional(),
  maxBlanksPerBlock: z.number().int().min(0).max(MAX_BLANKS_PER_GENERATION).optional(),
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
 * Legacy clients may still send the removed no-op `locale` field. Strip only
 * that compatibility field; `shuffle`/`seed` are deliberately not stripped.
 * Cloze generation has no meaningful use for either, so the strict schemas
 * reject them with a validation error instead of pretending to honour them.
 * Study endpoints keep their required, real `seed`.
 */
function stripLegacyGenerationFields(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const cleaned = { ...value };
  delete cleaned['locale'];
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
  changed: z
    .record(cardIdSchema, z.strictObject({ term: cardTextSchema, definition: cardTextSchema }))
    .refine(
      (entries) => Object.keys(entries).length <= MAX_CHANGED_EDITS,
      `edits.changed cannot exceed ${MAX_CHANGED_EDITS} entries`
    )
    .optional(),
  // Deleted ids accumulate across edits (and across synced devices) and are
  // ignored when not present, so allow the same total the client stores.
  deleted: z.array(cardIdSchema).max(MAX_CHANGED_EDITS).optional(),
  added: z.array(z.strictObject({ term: cardTextSchema, definition: cardTextSchema })).max(MAX_CARDS).optional(),
  decoys: z
    .array(z.strictObject({ term: cardTextSchema, wrong: z.array(z.string().trim().min(1).max(MAX_DECOY_CHARS * 2)).max(MAX_DECOYS) }))
    .max(MAX_DECOY_CARDS)
    .optional(),
  topics: z
    .array(z.strictObject({ term: cardTextSchema, topic: z.string().trim().min(1).max(MAX_TOPIC_CHARS * 2) }))
    .max(MAX_TOPIC_CARDS)
    .optional()
});
/** The learner's own quiz questions a set's cards were made from, so those cards are asked as the quiz asks them. */
const quizSourcesSchema = z
  .array(
    z
      .strictObject({
        prompt: z.string().min(1).max(6_000),
        choices: z.array(z.string().min(1).max(1_000)).min(2).max(6),
        answer: z.number().int().min(0).max(5),
        why: z.string().max(2_000)
      })
      .refine((q) => q.answer < q.choices.length, 'answer is not one of the choices')
  )
  .max(MAX_QUIZ_SOURCES);
const testShape = {
  sourceMarkdown: sourceMarkdownSchema,
  edits: cardEditsSchema.optional(),
  quiz: quizSourcesSchema.optional(),
  config: testConfigSchema,
  seed: seedSchema,
  /** Restrict the paper to these cards ("retake missed", "starred only"). */
  cardIds: z.array(cardIdSchema).max(MAX_CARDS).optional()
};
const testAnswerSchema = z.union([
  z.string().max(2_000),
  // A quiz question keeps its own choices, up to six.
  z.number().int().min(0).max(5),
  z.boolean(),
  // The client writes -1 for a matching slot the learner has not answered yet.
  z.array(z.number().int().min(-1).max(MAX_MATCHING_CUES - 1)).max(MAX_MATCHING_CUES),
  z.null()
]);
const masterySchema = z
  .record(cardIdSchema, z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]))
  .refine(
    (entries) => Object.keys(entries).length <= MAX_MASTERY_ENTRIES,
    `mastery cannot exceed ${MAX_MASTERY_ENTRIES} entries`
  );

const cardsRequestSchema = z.strictObject({ sourceMarkdown: sourceMarkdownSchema, edits: cardEditsSchema.optional(), quiz: quizSourcesSchema.optional() });
const testRequestSchema = z.strictObject(testShape);
const testGradeRequestSchema = z.strictObject({
  ...testShape,
  testId: z.string().min(1).max(100),
  answers: z
    .record(z.string().regex(/^q\d{1,3}$/), testAnswerSchema)
    .refine(
      (entries) => Object.keys(entries).length <= MAX_TEST_QUESTIONS,
      `answers cannot exceed ${MAX_TEST_QUESTIONS} entries`
    )
});
const learnRoundRequestSchema = z.strictObject({
  sourceMarkdown: sourceMarkdownSchema,
  edits: cardEditsSchema.optional(),
  quiz: quizSourcesSchema.optional(),
  mastery: masterySchema,
  seed: seedSchema
});
const learnAnswerRequestSchema = z.strictObject({
  sourceMarkdown: sourceMarkdownSchema,
  edits: cardEditsSchema.optional(),
  quiz: quizSourcesSchema.optional(),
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
