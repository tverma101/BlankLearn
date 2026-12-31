/**
 * The JSON API as a framework-free table. The Fastify server (Node) and the
 * Worker entry (Freebuff Sites / Cloudflare Workers) both serve these routes,
 * so validation and answer-key rules have one owner.
 */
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
import { applyCardEditsWithCounts, extractCardFacts, MAX_CARDS, type CardEdits, type StudyCard } from '../core/facts.js';
import { withQuizAnswers, type QuizSource } from '../core/quiz-cards.js';
import { buildTest, checkLearnAnswer, gradeTest, learnRound } from '../core/study.js';
import { ProblemError, type ProblemCode } from './errors.js';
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

/** HTTP body cap. The stricter 100 KiB source limit is enforced per-field. */
export const BODY_LIMIT_BYTES = 1024 * 1024;

export type ApiRoute = {
  method: 'GET' | 'POST';
  path: string;
  /** Takes the parsed JSON body (undefined for GET) and returns the JSON reply, or throws a ProblemError. */
  handle: (body: unknown) => unknown;
};

/** JSON media types: application/json or a vendor application/<token>+json, with optional parameters. */
export const JSON_CONTENT_TYPE_PATTERN = /^application\/(?:json|[!#$%&'*+.^_`|~0-9a-z-]+\+json)(?:\s*;.*)?$/i;

export function isJsonMediaType(contentType: string | null | undefined): boolean {
  return typeof contentType === 'string' && JSON_CONTENT_TYPE_PATTERN.test(contentType.trim());
}

/**
 * Validate a JSON request's media type and declared encoding. JSON is UTF-8
 * by default; an explicit charset must be UTF-8 or the body would be decoded
 * as something it is not. Returns a problem detail, or null when acceptable.
 */
export function jsonContentTypeProblem(
  contentType: string | null | undefined
): string | null {
  if (typeof contentType !== 'string' || !isJsonMediaType(contentType)) {
    return 'Content-Type must be application/json.';
  }

  const [, ...rawParams] = contentType.split(';');
  const charsets: string[] = [];
  for (const rawParam of rawParams) {
    const param = rawParam.trim();
    if (!param) continue;
    const equals = param.indexOf('=');
    if (equals < 0) {
      if (param.toLowerCase() === 'charset') {
        return 'Content-Type must declare a UTF-8 charset.';
      }
      continue;
    }
    const name = param.slice(0, equals).trim().toLowerCase();
    if (name !== 'charset') continue;
    let value = param.slice(equals + 1).trim().toLowerCase();
    if (value.startsWith('"')) {
      if (!value.endsWith('"') || value.length < 2) {
        return 'Content-Type must declare a UTF-8 charset.';
      }
      value = value.slice(1, -1);
    }
    if (value === '' || value.includes('"')) {
      return 'Content-Type must declare a UTF-8 charset.';
    }
    charsets.push(value);
  }

  if (charsets.length > 1) {
    return 'Content-Type must declare a single UTF-8 charset.';
  }
  const charset = charsets[0];
  if (charset !== undefined && charset !== 'utf-8' && charset !== 'utf8') {
    return `JSON request bodies must be UTF-8; received charset "${charset}".`;
  }
  return null;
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

function cardsAndDroppedEdits(
  sourceMarkdown: string,
  edits: CardEdits | undefined,
  only?: string[]
): { cards: StudyCard[]; droppedEdits: { changed: number; added: number }; totalCards: number } {
  // One extraction serves the card list, the dropped-edit counts and the
  // total past the cap; extracting twice re-parses the whole note.
  const written = [...Object.values(edits?.changed ?? {}), ...(edits?.added ?? [])].map((card) => card.definition);
  const facts = extractCardFacts(sourceMarkdown, undefined, written);
  const { cards: all, droppedEdits } = applyCardEditsWithCounts(facts.cards, edits);
  const cards = only ? all.filter((card) => only.includes(card.id)) : all;
  if (cards.length === 0) {
    throw new ProblemError(
      'NO_ELIGIBLE_CANDIDATES',
      only ? 'None of the requested cards are in these notes.' : 'No cards could be made from these notes.'
    );
  }
  return { cards, droppedEdits, totalCards: facts.totalCards };
}

function cardsFrom({ sourceMarkdown, edits, quiz, cardIds }: { sourceMarkdown: string; edits?: CardEdits; quiz?: QuizSource[]; cardIds?: string[] }): StudyCard[] {
  return withQuizAnswers(cardsAndDroppedEdits(sourceMarkdown, edits, cardIds).cards, quiz);
}

function throwFirstOverrideRefusal(refusals: OverrideRefusal[]): void {
  const refusal = refusals[0];
  if (refusal) {
    throw new ProblemError(refusal.code as ProblemCode, refusal.detail);
  }
}

export const API_ROUTES: readonly ApiRoute[] = [
  {
    method: 'GET',
    path: '/api/health',
    handle: () => ({ status: 'ok', algorithmVersion: ALGORITHM_VERSION })
  },
  {
    method: 'POST',
    path: '/api/analyze',
    handle: async (body) => {
      const input = parseAnalyzeRequest(body);
      const result = await analyzeCandidates(input);
      const validation = validateOverrides({
        source: input.sourceMarkdown,
        overrides: input.overrides,
        candidates: result.candidates,
        protectedSpans: result.protectedSpans,
        normalization: input.normalization,
        failFast: true
      });
      throwFirstOverrideRefusal(validation.refusals);
      return result;
    }
  },
  {
    method: 'POST',
    path: '/api/generate',
    handle: async (body) => {
      const input = parseGenerationInput(body);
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
    }
  },
  {
    method: 'POST',
    path: '/api/grade',
    handle: async (body) => {
      const input = parseGradeRequest(body);
      // Grading replays generation from generationInput server-side; the engine
      // re-validates overrides during replay, so unsafe selectors refuse here. Any
      // client-supplied answer keys are rejected by the strict schemas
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
    }
  },
  // Study modes (SEC-1): cards carry both sides, as flashcards need them.
  // Test papers and learn questions carry no answer key; grading replays.
  {
    method: 'POST',
    path: '/api/cards',
    handle: (body) => {
      const input = parseCardsRequest(body);
      // Saved edits the notes no longer allow (duplicate, answer leak, over the
      // cap) are reported so the client can tell the learner, not drop them silently.
      const { cards, droppedEdits, totalCards } = cardsAndDroppedEdits(input.sourceMarkdown, input.edits);
      // Notes past the card cap say how many cards they hold, in the same way.
      const truncated = totalCards > MAX_CARDS && totalCards > cards.length;
      return {
        cards: withQuizAnswers(cards, input.quiz),
        ...(droppedEdits.changed || droppedEdits.added ? { droppedEdits } : {}),
        ...(truncated ? { totalCards, truncated: true as const } : {})
      };
    }
  },
  {
    method: 'POST',
    path: '/api/test',
    handle: (body) => {
      const input = parseTestRequest(body);
      return buildTest(cardsFrom(input), input.config, input.seed);
    }
  },
  {
    method: 'POST',
    path: '/api/test/grade',
    handle: (body) => {
      const input = parseTestGradeRequest(body);
      const result = gradeTest(cardsFrom(input), input.config, input.seed, input.answers);
      if (result.testId !== input.testId) {
        throw new ProblemError(
          'EXERCISE_MISMATCH',
          `testId "${input.testId}" does not match the replayed test "${result.testId}".`
        );
      }
      return result;
    }
  },
  {
    method: 'POST',
    path: '/api/learn/round',
    handle: (body) => {
      const input = parseLearnRoundRequest(body);
      return learnRound(cardsFrom(input), { mastery: input.mastery }, input.seed);
    }
  },
  {
    method: 'POST',
    path: '/api/learn/answer',
    handle: (body) => {
      const input = parseLearnAnswerRequest(body);
      const result = checkLearnAnswer(
        cardsFrom(input),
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
    }
  }
];
