import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest
} from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALGORITHM_VERSION,
  analyzeCandidates,
  generateCloze,
  gradeAnswers
} from '../core/index.js';
import type {
  AnalyzeResponse,
  Candidate,
  CandidateSelector,
  GenerateResponse,
  GenerationInput,
  GradeResponse,
  ManualOverrides,
  NormalizationProfile,
  ProtectedSpan,
  SourceRange
} from '../core/types.js';
import { applyCardEdits, extractCards, type CardEdits, type StudyCard } from '../core/facts.js';
import { buildTest, checkLearnAnswer, gradeTest, learnRound } from '../core/study.js';
import { ProblemError, problemFromUnknown } from './errors.js';
import {
  assertNoOverrideConflicts,
  parseAnalyzeRequest,
  parseGenerationInput,
  parseCardsRequest,
  parseGradeRequest,
  parseLearnAnswerRequest,
  parseLearnRoundRequest,
  parseTestGradeRequest,
  parseTestRequest
} from './schemas.js';

export type BuildServerOptions = {
  logger?: boolean;
};

/** HTTP body cap. The stricter 100 KiB source limit is enforced per-field. */
const BODY_LIMIT_BYTES = 1024 * 1024;

function sendProblem(
  reply: FastifyReply,
  error: ProblemError,
  request: FastifyRequest
): FastifyReply {
  return reply
    .code(error.status)
    .type('application/problem+json')
    .send(error.toProblem(request.url));
}

function isJsonMediaType(contentType: string | undefined): boolean {
  if (!contentType) {
    return false;
  }
  const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  return mediaType === 'application/json' || mediaType.endsWith('+json');
}

/**
 * Rebuild the public generate payload from known fields only. The core
 * public response already strips answers; picking fields here guarantees a
 * stray internal field can never leak an answer key to clients.
 */
function publicGenerateResponse(result: GenerateResponse): GenerateResponse {
  return {
    exerciseId: result.exerciseId,
    algorithmVersion: result.algorithmVersion,
    difficulty: result.difficulty,
    clozeMarkdown: result.clozeMarkdown,
    blanks: result.blanks.map((blank) => ({
      blankId: blank.blankId,
      candidateId: blank.candidateId,
      blockId: blank.blockId,
      range: blank.range,
      displayLength: blank.displayLength,
      hint: blank.hint
    })),
    warnings: result.warnings,
    stats: result.stats
  };
}

function publicAnalyzeResponse(result: AnalyzeResponse): AnalyzeResponse {
  return {
    algorithmVersion: result.algorithmVersion,
    candidates: result.candidates.map((candidate) => ({
      candidateId: candidate.candidateId,
      surface: candidate.surface,
      normalizedSurface: candidate.normalizedSurface,
      kind: candidate.kind,
      range: candidate.range,
      blockId: candidate.blockId,
      score: candidate.score,
      reasons: candidate.reasons,
      eligible: candidate.eligible,
      ineligibleReasons: candidate.ineligibleReasons,
      occurrence: candidate.occurrence
    })),
    protectedSpans: result.protectedSpans.map((span) => ({
      kind: span.kind,
      raw: span.raw,
      range: span.range,
      ...(span.blockId !== undefined ? { blockId: span.blockId } : {})
    })),
    warnings: result.warnings,
    stats: result.stats
  };
}

function publicGradeResponse(result: GradeResponse): GradeResponse {
  return {
    exerciseId: result.exerciseId,
    score: result.score,
    results: result.results.map((gradeResult) => ({
      blankId: gradeResult.blankId,
      status: gradeResult.status,
      submitted: gradeResult.submitted,
      normalizedSubmitted: gradeResult.normalizedSubmitted,
      expected: gradeResult.expected,
      normalizedExpected: gradeResult.normalizedExpected,
      matchedAlias: gradeResult.matchedAlias
    })),
    warnings: result.warnings
  };
}

function rangesOverlap(left: SourceRange, right: SourceRange): boolean {
  return left.start < right.end && right.start < left.end;
}

/** Mirrors the core selector text normalization in generate.ts. */
function normalizeSelectorText(
  text: string,
  profile: NormalizationProfile | undefined
): string {
  let out = text.trim().replace(/\s+/g, ' ');
  if (profile?.stripDiacritics) {
    out = [...out.normalize('NFD')]
      .filter((ch) => {
        const code = ch.codePointAt(0) ?? 0;
        return code < 0x0300 || code > 0x036f;
      })
      .join('');
  }
  if (profile?.caseFold !== false) {
    out = out.toLowerCase();
  }
  if (profile?.stripTrailingPunctuation) {
    out = out.replace(/[.,;:!?]+$/, '');
  }
  return out;
}

/**
 * Candidates matching a candidateId/text selector, in document order.
 * Returns null for range selectors, which are resolved separately.
 * Matching mirrors the core: exact surface, normalized surface, or the
 * request's normalization profile applied to the surface.
 */
function selectorMatches(
  selector: CandidateSelector,
  candidates: Candidate[],
  profile: NormalizationProfile | undefined
): Candidate[] | null {
  if ('range' in selector) {
    return null;
  }
  if ('candidateId' in selector) {
    const found = candidates.find((candidate) => candidate.candidateId === selector.candidateId);
    return found ? [found] : [];
  }
  const normalizedText = normalizeSelectorText(selector.text, profile);
  return candidates
    .filter(
      (candidate) =>
        candidate.surface === selector.text ||
        (candidate.normalizedSurface.length > 0 &&
          candidate.normalizedSurface === normalizedText) ||
        normalizeSelectorText(candidate.surface, profile) === normalizedText
    )
    .sort((a, b) => a.range.start - b.range.start || a.range.end - b.range.end);
}

function describeSelector(selector: CandidateSelector): string {
  if ('candidateId' in selector) {
    return `candidateId "${selector.candidateId}"`;
  }
  if ('text' in selector) {
    return selector.occurrence !== undefined
      ? `text "${selector.text}" occurrence ${selector.occurrence}`
      : `text "${selector.text}"`;
  }
  return `range ${selector.range.start}-${selector.range.end}`;
}

/** A candidate is protected unless it is atomic math on a math span. */
function candidateOverlapsProtectedSpan(
  candidate: Candidate,
  protectedSpans: ProtectedSpan[]
): boolean {
  return protectedSpans.some((span) => {
    if (!rangesOverlap(candidate.range, span.range)) {
      return false;
    }
    const isMathSpan = span.kind === 'inline-math' || span.kind === 'display-math';
    return !(candidate.kind === 'math' && isMathSpan);
  });
}

/**
 * Validate manual override selectors against analyzed candidates.
 *
 * The core generation pipeline resolves unmatched or protected overrides
 * leniently (it warns and ignores them), which would make these problem
 * codes unreachable. The API contract instead surfaces them, so include
 * and exclude selectors are resolved here against analyzeCandidates:
 * unknown candidateId/text selectors are OVERRIDE_NOT_FOUND, includes
 * landing on protected spans are PROTECTED_OVERRIDE, and a candidate
 * resolved by both lists is an OVERRIDE_CONFLICT. Range includes with no
 * exact candidate are left to the core, which can build an explicit
 * candidate from a valid prose range.
 */
function validateOverrides(
  overrides: ManualOverrides | undefined,
  analysis: AnalyzeResponse,
  profile: NormalizationProfile | undefined
): void {
  if (!overrides?.include?.length && !overrides?.exclude?.length) {
    return;
  }

  const candidates = analysis.candidates ?? [];
  const protectedSpans = analysis.protectedSpans ?? [];

  const excludedIds = new Set<string>();
  for (const selector of overrides.exclude ?? []) {
    if ('range' in selector) {
      for (const candidate of candidates) {
        if (rangesOverlap(candidate.range, selector.range)) {
          excludedIds.add(candidate.candidateId);
        }
      }
      continue;
    }
    const matches = selectorMatches(selector, candidates, profile) ?? [];
    const picks =
      'text' in selector && selector.occurrence !== undefined
        ? (matches[selector.occurrence] ? [matches[selector.occurrence]] : [])
        : matches;
    if (picks.length === 0) {
      throw new ProblemError(
        'OVERRIDE_NOT_FOUND',
        `Manual override selector was not found: ${describeSelector(selector)}.`
      );
    }
    for (const pick of picks) {
      excludedIds.add(pick.candidateId);
    }
  }

  const includedIds = new Set<string>();
  for (const selector of overrides.include ?? []) {
    if ('range' in selector) {
      const exact = candidates.find(
        (candidate) =>
          candidate.range.start === selector.range.start &&
          candidate.range.end === selector.range.end
      );
      if (exact) {
        if (candidateOverlapsProtectedSpan(exact, protectedSpans)) {
          throw new ProblemError(
            'PROTECTED_OVERRIDE',
            'Manual override targets a protected span and cannot be blanked.'
          );
        }
        includedIds.add(exact.candidateId);
      } else if (
        protectedSpans.some((span) => rangesOverlap(selector.range, span.range))
      ) {
        throw new ProblemError(
          'PROTECTED_OVERRIDE',
          'Manual override targets a protected span and cannot be blanked.'
        );
      }
      continue;
    }

    const matches = selectorMatches(selector, candidates, profile) ?? [];
    const picked =
      'text' in selector && selector.occurrence !== undefined
        ? matches[selector.occurrence]
        : matches[0];
    if (!picked) {
      if (
        'text' in selector &&
        protectedSpans.some((span) => span.raw.includes(selector.text))
      ) {
        throw new ProblemError(
          'PROTECTED_OVERRIDE',
          'Manual override targets a protected span and cannot be blanked.'
        );
      }
      throw new ProblemError(
        'OVERRIDE_NOT_FOUND',
        `Manual override selector was not found: ${describeSelector(selector)}.`
      );
    }
    if (candidateOverlapsProtectedSpan(picked, protectedSpans)) {
      throw new ProblemError(
        'PROTECTED_OVERRIDE',
        'Manual override targets a protected span and cannot be blanked.'
      );
    }
    includedIds.add(picked.candidateId);
  }

  for (const candidateId of includedIds) {
    if (excludedIds.has(candidateId)) {
      throw new ProblemError(
        'OVERRIDE_CONFLICT',
        'The same candidate is both included and excluded by manual overrides.'
      );
    }
  }
}

function cardsFrom(sourceMarkdown: string, edits: CardEdits | undefined, only?: string[]): StudyCard[] {
  const all = applyCardEdits(extractCards(sourceMarkdown), edits);
  const cards = only ? all.filter((card) => only.includes(card.id)) : all;
  if (cards.length === 0) {
    throw new ProblemError(
      'NO_ELIGIBLE_CANDIDATES',
      only ? 'None of the requested cards are in these notes.' : 'No cards could be made from these notes.'
    );
  }
  return cards;
}

async function assertOverridesResolve(input: GenerationInput): Promise<void> {
  if (!input.overrides?.include?.length && !input.overrides?.exclude?.length) {
    return;
  }
  const analysis = await analyzeCandidates(input);
  validateOverrides(input.overrides, analysis, input.normalization);
}

export async function buildServer(
  options: BuildServerOptions = {}
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: BODY_LIMIT_BYTES
  });

  // Local development only: the Vite client on a localhost port. The API is
  // stateless and uses no credentials, so other local ports still work.
  await app.register(cors, {
    origin: [/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/],
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Accept']
  });

  const clientDist = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../dist'
  );
  const clientIndex = path.join(clientDist, 'index.html');
  const serveClient = fs.existsSync(clientIndex);
  if (serveClient) {
    await app.register(fastifyStatic, {
      root: clientDist,
      index: ['index.html']
    });
  }

  // JSON-only API. Reject non-JSON media types before parsing so form or
  // text bodies are consistently 415 instead of parser-dependent.
  app.addHook('onRequest', async (request) => {
    if (request.method !== 'POST') {
      return;
    }
    if (!isJsonMediaType(request.headers['content-type'])) {
      throw new ProblemError(
        'UNSUPPORTED_MEDIA_TYPE',
        'Content-Type must be application/json.'
      );
    }
  });

  app.setErrorHandler((error, request, reply) => {
    const problem = problemFromUnknown(error);
    if (problem.code === 'INTERNAL_ERROR') {
      request.log.error(error);
    }
    return sendProblem(reply, problem, request);
  });

  app.setNotFoundHandler((request, reply) => {
    if (serveClient && request.method === 'GET' && !request.url.startsWith('/api/')) {
      return reply.sendFile('index.html');
    }
    const problem = new ProblemError(
      'NOT_FOUND',
      `Route ${request.method} ${request.url} was not found.`
    );
    return sendProblem(reply, problem, request);
  });

  app.get('/api/health', async () => ({
    status: 'ok',
    algorithmVersion: ALGORITHM_VERSION
  }));

  app.post('/api/analyze', async (request) => {
    const input = parseAnalyzeRequest(request.body);
    assertNoOverrideConflicts(input.overrides);
    const result = await analyzeCandidates(input);
    validateOverrides(input.overrides, result, input.normalization);
    return publicAnalyzeResponse(result);
  });

  app.post('/api/generate', async (request) => {
    const input = parseGenerationInput(request.body);
    assertNoOverrideConflicts(input.overrides);
    await assertOverridesResolve(input);
    const result = await generateCloze(input);
    if (!result.blanks || result.blanks.length === 0) {
      throw new ProblemError(
        'NO_ELIGIBLE_CANDIDATES',
        'No eligible candidates could be selected for the given source and difficulty.'
      );
    }
    return publicGenerateResponse(result);
  });

  app.post('/api/grade', async (request) => {
    const input = parseGradeRequest(request.body);
    assertNoOverrideConflicts(input.generationInput.overrides);
    await assertOverridesResolve(input.generationInput);
    // Grading replays generation from generationInput server-side. Any
    // client-supplied answer keys are rejected by the strict schemas above
    // and are never consulted here.
    const result = await gradeAnswers(input);
    if (input.exerciseId !== undefined && input.exerciseId !== result.exerciseId) {
      throw new ProblemError(
        'EXERCISE_MISMATCH',
        `exerciseId "${input.exerciseId}" does not match the replayed exercise "${result.exerciseId}".`
      );
    }
    if (!result.results || result.results.length === 0) {
      throw new ProblemError(
        'NO_ELIGIBLE_CANDIDATES',
        'No eligible candidates could be selected for the given source and difficulty.'
      );
    }
    return publicGradeResponse(result);
  });

  // Study modes (SEC-1): cards carry both sides, as flashcards need them.
  // Test papers and learn questions carry no answer key; grading replays.
  app.post('/api/cards', async (request) => {
    const input = parseCardsRequest(request.body);
    return { cards: cardsFrom(input.sourceMarkdown, input.edits) };
  });

  app.post('/api/test', async (request) => {
    const input = parseTestRequest(request.body);
    return buildTest(cardsFrom(input.sourceMarkdown, input.edits, input.cardIds), input.config, input.seed);
  });

  app.post('/api/test/grade', async (request) => {
    const input = parseTestGradeRequest(request.body);
    const result = gradeTest(cardsFrom(input.sourceMarkdown, input.edits, input.cardIds), input.config, input.seed, input.answers);
    if (result.testId !== input.testId) {
      throw new ProblemError(
        'EXERCISE_MISMATCH',
        `testId "${input.testId}" does not match the replayed test "${result.testId}".`
      );
    }
    return result;
  });

  app.post('/api/learn/round', async (request) => {
    const input = parseLearnRoundRequest(request.body);
    return learnRound(cardsFrom(input.sourceMarkdown, input.edits), { mastery: input.mastery }, input.seed);
  });

  app.post('/api/learn/answer', async (request) => {
    const input = parseLearnAnswerRequest(request.body);
    const result = checkLearnAnswer(
      cardsFrom(input.sourceMarkdown, input.edits),
      { mastery: input.mastery },
      input.cardId,
      input.type,
      input.response,
      input.override
    );
    if (!result) {
      throw new ProblemError('NOT_FOUND', `Card "${input.cardId}" is not in these notes.`);
    }
    return result;
  });

  return app;
}
