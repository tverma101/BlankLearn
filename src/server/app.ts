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
import {
  validateOverrides,
  type OverrideRefusal
} from '../core/override-validation.js';
import type { GenerateResponse } from '../core/types.js';
import { applyCardEdits, extractCards, type CardEdits, type StudyCard } from '../core/facts.js';
import { buildTest, checkLearnAnswer, gradeTest, learnRound } from '../core/study.js';
import { ProblemError, problemFromUnknown, type ProblemCode } from './errors.js';
import {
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

function throwFirstOverrideRefusal(refusals: OverrideRefusal[]): void {
  const refusal = refusals[0];
  if (refusal) {
    throw new ProblemError(refusal.code as ProblemCode, refusal.detail);
  }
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
    const result = await analyzeCandidates(input);
    const validation = validateOverrides({
      source: input.sourceMarkdown,
      overrides: input.overrides,
      candidates: result.candidates,
      protectedSpans: result.protectedSpans,
      normalization: input.normalization
    });
    throwFirstOverrideRefusal(validation.refusals);
    return result;
  });

  app.post('/api/generate', async (request) => {
    const input = parseGenerationInput(request.body);
    // Include safety is enforced by the engine (single owner); its coded
    // refusal is mapped to the documented problem response below.
    const result = await generateCloze(input);
    if (!result.blanks || result.blanks.length === 0) {
      const explanation =
        result.warnings.find(
          (warning) =>
            warning.code === 'ANSWER_VISIBLE' || warning.code === 'MANUAL_OVERRIDE_REJECTED',
        )?.message ??
        result.warnings.find((warning) => warning.code === 'NO_USABLE_BLANKS')?.message ??
        'No eligible candidates could be selected for the given source and difficulty.';
      throw new ProblemError('NO_ELIGIBLE_CANDIDATES', explanation, undefined, result.warnings);
    }
    return publicGenerateResponse(result);
  });

  app.post('/api/grade', async (request) => {
    const input = parseGradeRequest(request.body);
    // Grading replays generation from generationInput server-side; the engine
    // re-validates overrides during replay, so unsafe selectors refuse here. Any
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
    return result;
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
