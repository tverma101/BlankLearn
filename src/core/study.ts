/**
 * Study modes over extracted cards: practice tests (ENG-9), typed-answer
 * matching (ENG-10, first slice) and the learn-mode mastery model (ENG-11).
 *
 * Pure and deterministic: the caller passes the seed. Public papers and
 * learn questions never carry an answer key (SEC-1); grading rebuilds the
 * paper from the same cards, config and seed.
 */

import { MAX_CARDS, dedupeCards, type StudyCard } from './facts.js';
import type { CardQuiz } from './card-model.js';
import type { NormalizationProfile } from './types.js';
import { computePrefixedId, sha256Hex } from './hash.js';
import { terminalChargeKey, terminalChargeMatch, isSingleEditOrSwap, normalizeAnswer, normalizeTypedAnswer } from './normalize.js';
import { contradictsDefinition, hasOpposingPrefix, reciprocalDefinition } from './contradiction.js';
import { STOPWORDS } from './candidates.js';
import { asksQuestion, definitionAnswer, literalSpans, recallsDefinition, stripMarkdownImages, termAlternativeParts } from './card-text.js';
import { answerPointsAtChoices, needsChoices, needsOriginalChoices, settleChoiceOrder } from './quiz-cards.js';

export type QuestionType = 'written' | 'choice' | 'true-false' | 'matching';
export type AnswerWith = 'term' | 'definition' | 'both';
export type Side = 'term' | 'definition';
export type TestConfig = { count: number; types: QuestionType[]; answerWith: AnswerWith };

export type PublicQuestion =
  | { id: string; type: 'written'; answerSide: Side; prompt: string }
  | { id: string; type: 'choice'; answerSide: Side; prompt: string; options: string[] }
  | { id: string; type: 'true-false'; answerSide: Side; prompt: string; shown: string }
  | { id: string; type: 'matching'; answerSide: Side; prompts: string[]; options: string[] };

export type TestPaperWarning = {
  code: 'MATCHING_UNAVAILABLE' | 'MATCHING_SHORTFALL';
  message: string;
};
export type TestPaper = {
  testId: string;
  questions: PublicQuestion[];
  warnings: TestPaperWarning[];
};
export type TestAnswer = string | number | boolean | number[] | null;

export type QuestionResult = {
  id: string;
  cardIds: string[];
  correct: boolean;
  /** Per-card outcome. Matching grades each pair separately; other kinds repeat the question outcome. */
  cardResults: { cardId: string; correct: boolean }[];
  /** Accepted with a typo or as a close paraphrase; the UI shows the expected answer. */
  close: boolean;
  expected: string[];
  context: string[];
};
export type TestResult = { testId: string; correct: number; total: number; results: QuestionResult[] };

type Keyed = PublicQuestion & { key: number | boolean | number[] | string; cards: StudyCard[] };

/**
 * A deck holds at most MAX_CARDS cards, so the test limit matches it: every
 * count the practice-test screen offers ("all N" included) stays valid, and
 * the bug cannot return on a bigger deck.
 */
export const MAX_TEST_QUESTIONS = MAX_CARDS;
/**
 * ENG-9 allows up to six cues in a matching question. The client renders
 * option letters from a four-letter set, so four is the widest group that is
 * fully wired today; widen both together later.
 */
export const MAX_MATCHING_CUES = 4;
export const MIN_MATCHING_CUES = 3;
export const LEARN_ROUND_SIZE = 7;
/** Version of the study paper id contract. Bump when paper construction changes. */
export const STUDY_VERSION = 'blanklearn-study-v5';

// ── Seeded randomness ─────────────────────────────────────────────────────────

export function seededRng(seed: string): () => number {
  let a = Number.parseInt(sha256Hex(seed).slice(0, 8), 16) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: readonly T[], rng: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

// ── Sides and distractors ─────────────────────────────────────────────────────

const plain = (s: string) =>
  s
    .replace(/\\_/g, '_')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/\$\\text\{([^}]*)\}\$/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
const norm = (s: string) => normalizeAnswer(plain(s));
const typeablePlain = (s: string) => plain(stripMarkdownImages(s));

/** Cloze cards can only be asked one way: the sentence prompts the hidden term. */
function sideFor(card: StudyCard, answerWith: AnswerWith, rng: () => number): Side {
  if (card.kind === 'cloze') return 'term';
  if (recallsDefinition(card)) return 'definition';
  if (answerWith === 'both') return rng() < 0.5 ? 'term' : 'definition';
  return answerWith;
}

const promptOf = (card: StudyCard, side: Side) => (side === 'term' ? card.definition : card.term);
const answerOf = (card: StudyCard, side: Side) => (side === 'term' ? card.term : definitionAnswer(card));
/** Every text that is right for a card, for telling its answer from another card's. */
const answersOf = (card: StudyCard, side: Side): string[] =>
  side === 'definition' && card.fullDefinition !== undefined ? [answerOf(card, side), card.fullDefinition] : [answerOf(card, side)];
/** What the notes, or the quiz, say about a card once it is answered. */
const contextOf = (card: StudyCard) => card.quiz?.why ?? card.context;
const isNumeric = (s: string) => /^[\d.,–-]/.test(plain(s));

/**
 * The matching key side: a definition answer only when every cue is a definition.
 * Questions are matched to their answers, but a few question cards do not turn
 * the learner's ordinary term cards around: those keep "Answer with: term" and
 * the questions sit out, unless the deck has too few other cards to match.
 */
function matchingSideFor(cards: readonly StudyCard[], answerWith: AnswerWith): Side {
  if (!cards.every((card) => card.kind === 'definition')) return 'term';
  if (answerWith === 'definition') return 'definition';
  if (!cards.some(asksQuestion)) return 'term';
  return uniqueAnswers(cards.filter((card) => !asksQuestion(card)), 'term').length >= MIN_MATCHING_CUES ? 'term' : 'definition';
}

/** One card per normalized answer surface, first in deck order. */
function uniqueAnswers(cards: readonly StudyCard[], side: Side): StudyCard[] {
  const seen = new Set<string>();
  return cards.filter((card) => {
    const key = norm(answerOf(card, side));
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** A quiz question's own choices, dealt the way a quiz sitting deals them. */
function quizOptions({ choices }: CardQuiz, rng: () => number): string[] {
  return settleChoiceOrder(choices, shuffle([...choices.keys()], rng)).map((i) => choices[i] as string);
}

/** Whether a decoy would in fact be right: the answer itself or another of its names. */
const isRightAnswer = (card: StudyCard, side: Side, text: string): boolean => {
  const { correct, close } = matchCardAnswer(card, side, text, []);
  return correct && !close;
};

/** One pool answer with its normalized and scored fields, computed once per side. */
type DistractorEntry = {
  id: string;
  text: string;
  key: string;
  numeric: boolean;
  length: number;
  asks: boolean;
};

type DistractorPool = { entries: readonly DistractorEntry[] };

/** The cached pool for `side`, built on first use. */
function poolFor(pools: Map<Side, DistractorPool>, cards: readonly StudyCard[], side: Side): DistractorPool {
  let pool = pools.get(side);
  if (!pool) {
    pool = buildDistractorPool(cards, side);
    pools.set(side, pool);
  }
  return pool;
}

/** Every pool answer that can be a distractor on `side`, in deck order. */
function buildDistractorPool(cards: readonly StudyCard[], side: Side): DistractorPool {
  const entries: DistractorEntry[] = [];
  for (const card of cards) {
    // A whole question is never an answer, and "All of the above" is one only beside its own choices.
    if (side === 'term' ? asksQuestion(card) : card.kind !== 'definition' || answerPointsAtChoices(card)) continue;
    const text = answerOf(card, side);
    const key = norm(text);
    if (!key) continue;
    entries.push({
      id: card.id,
      text,
      key,
      numeric: isNumeric(text),
      length: plain(text).length,
      asks: asksQuestion(card)
    });
  }
  return { entries };
}

function distractorsFromPool(card: StudyCard, side: Side, pool: DistractorPool, rng: () => number, n: number): string[] {
  // A quiz question brings its own wrong choices, except those that only point at the others.
  if (card.quiz && side === 'definition') {
    const { choices, answer } = card.quiz;
    const wrong = choices.filter((_choice, i) => i !== answer && !answerPointsAtChoices({ ...card, quiz: { choices, answer: i, why: '' } }));
    return shuffle(wrong, rng).slice(0, n);
  }
  const correct = answerOf(card, side);
  // Decoys written for this card come first; the other cards fill what is left.
  const own =
    card.decoys && side === (recallsDefinition(card) ? 'definition' : 'term')
      ? shuffle(card.decoys.filter((text) => !isRightAnswer(card, side, text)), rng).slice(0, n)
      : [];
  const seen = new Set([correct, ...own].map(norm));
  const numeric = isNumeric(correct);
  const length = plain(correct).length;
  const asksCard = asksQuestion(card);
  const scored: Array<{ text: string; score: number }> = [];
  let index = 0;
  for (const entry of pool.entries) {
    if (entry.id === card.id || seen.has(entry.key)) continue;
    seen.add(entry.key);
    // Answers to questions stand beside each other, not beside definitions, while there are enough.
    const alike = entry.asks === asksCard;
    scored.push({
      text: entry.text,
      score: (alike ? 0 : 2000) + (entry.numeric === numeric ? 0 : 1000) + Math.abs(entry.length - length) + index / 1000
    });
    index += 1;
  }
  scored.sort((a, b) => a.score - b.score);
  const candidates = scored.slice(0, Math.max(n * 2, n)).map((c) => c.text);
  return [...own, ...shuffle(candidates, rng)].slice(0, n);
}

/** Up to `n` wrong options: the card's own decoys, then others of the same kind (numbers with numbers, similar length). */
export function distractorsFor(card: StudyCard, side: Side, pool: readonly StudyCard[], rng: () => number, n = 3): string[] {
  return distractorsFromPool(card, side, buildDistractorPool(pool, side), rng, n);
}

// ── Practice tests ────────────────────────────────────────────────────────────

function buildKeyed(
  cards: readonly StudyCard[],
  config: TestConfig,
  seed: string,
): { testId: string; questions: Keyed[]; warnings: TestPaperWarning[] } {
  // The same guard applies to extracted cards, edited cards and direct core
  // callers: one card per term and one per prompt. Duplicate prompts can only
  // produce choice questions where two options are right for one prompt.
  const uniqueCards = dedupeCards(cards);
  // Card ids deliberately survive edits so progress stays attached; the id
  // must therefore cover the graded content itself, not just those ids. The
  // cards array stays ordered because the paper is built from that order.
  const testId = computePrefixedId('test', {
    studyVersion: STUDY_VERSION,
    seed,
    config,
    cards: uniqueCards.map(({ kind, term, definition, quiz, decoys }) => ({ kind, term, definition, ...(quiz ? { quiz } : {}), ...(decoys ? { decoys } : {}) })),
  });
  const rng = seededRng(testId);
  const types: QuestionType[] = config.types.length ? [...new Set(config.types)] : ['written'];
  // `count` is the target number of questions. A mixed paper keeps one
  // matching group whenever three distinct answer cues exist, then fills the
  // remaining target with the other requested types. A matching-only paper
  // builds disjoint groups until it reaches `count` or runs out of cues.
  const target = Math.max(1, Math.min(config.count, uniqueCards.length, MAX_TEST_QUESTIONS));
  const singleTypes = types.filter((type) => type !== 'matching');
  const deck = shuffle(uniqueCards, rng);
  // Written last when it was not chosen: it only holds fallbacks.
  // Choice is there too, for a quiz question that means nothing without its choices.
  const byType = new Map<QuestionType, Keyed[]>([...types, 'written' as const, 'choice' as const].map((t) => [t, []]));
  const push = (q: Keyed) => byType.get(q.type)?.push(q);
  const warnings: TestPaperWarning[] = [];

  const matchingGroups: Array<{ cards: StudyCard[]; side: Side }> = [];
  let singleCards: StudyCard[] = [];
  if (types.includes('matching')) {
    // Matching always needs three distinct answer surfaces. Duplicate answers
    // would make the options ambiguous, so a paper without that many unique
    // cues omits matching rather than emitting a broken group.
    const matchingSide = matchingSideFor(deck, config.answerWith);
    const matchingPool = uniqueAnswers(
      deck.filter((card) => (matchingSide === 'term' ? !asksQuestion(card) : !needsOriginalChoices(card))),
      matchingSide
    );
    const canMatch = matchingPool.length >= MIN_MATCHING_CUES;

    if (singleTypes.length === 0) {
      if (canMatch) {
        // A matching-only paper spends cards on matching questions, so it must
        // build as many disjoint groups as `count` asks for. Each group needs
        // 3-4 distinct answer surfaces; cards not used by a full group are left
        // out rather than reused. If fewer than three distinct cues remain, the
        // paper returns the justified shortfall instead of an ambiguous match.
        const groupCount = Math.min(
          target,
          Math.floor(matchingPool.length / MIN_MATCHING_CUES),
        );
        const usedCards = Math.min(matchingPool.length, groupCount * MAX_MATCHING_CUES);
        const baseSize = Math.floor(usedCards / groupCount);
        const extra = usedCards % groupCount;
        let offset = 0;
        for (let index = 0; index < groupCount; index += 1) {
          const size = baseSize + (index < extra ? 1 : 0);
          matchingGroups.push({
            cards: matchingPool.slice(offset, offset + size),
            side: matchingSide
          });
          offset += size;
        }
        if (matchingGroups.length < target) {
          warnings.push({
            code: 'MATCHING_SHORTFALL',
            message: `Matching-only paper requested ${target} questions but can build only ${matchingGroups.length} disjoint groups from ${matchingPool.length} distinct cues.`
          });
        }
      } else {
        singleCards = deck.slice(0, target);
      }
    } else if (canMatch) {
      // Mixed papers keep one disjoint matching group (ENG-9). Use four cues
      // when the deck can spare distinct cards for the target's single
      // questions, otherwise three. The card budget is the requested question
      // count, not the deck length: when the deck is tight, matching cards are
      // reused as singles so the count is exact without dropping the type.
      const cueCount =
        uniqueCards.length >= target - 1 + MAX_MATCHING_CUES
          ? MAX_MATCHING_CUES
          : MIN_MATCHING_CUES;
      const matchingCards = matchingPool.slice(0, cueCount);
      const matchingIds = new Set(matchingCards.map((card) => card.id));
      const untouched = deck.filter((card) => !matchingIds.has(card.id));
      singleCards = [...untouched, ...matchingCards].slice(0, target - 1);
      matchingGroups.push({ cards: matchingCards, side: matchingSide });
    } else {
      // Three distinct answers cannot be formed. Keep the requested question
      // count with the other types and make the dropped type explicit.
      singleCards = deck.slice(0, target);
    }

    if (!matchingGroups.length) {
      warnings.push({
        code: 'MATCHING_UNAVAILABLE',
        message: 'Matching was requested, but the deck cannot form a group with three distinct answer cues; matching is omitted from this paper.'
      });
    }
  } else {
    singleCards = deck.slice(0, target);
  }

  for (const group of matchingGroups) {
    const order = shuffle(
      group.cards.map((_card, index) => index),
      rng,
    );
    push({
      id: '',
      type: 'matching',
      answerSide: group.side,
      prompts: group.cards.map((card) => promptOf(card, group.side)),
      options: order.map((index) => answerOf(group.cards[index] as StudyCard, group.side)),
      key: group.cards.map((_card, index) => order.indexOf(index)),
      cards: group.cards
    });
  }

  // Single questions cover `singleCards` once. A mixed paper may include a
  // matching card here only when the deck cannot otherwise reach `count`;
  // each matching group itself still uses disjoint cues.
  const singleQuestionTypes: QuestionType[] = singleTypes.length ? singleTypes : ['written'];
  // Build each side's distractor pool once per paper instead of re-normalizing
  // the whole deck for every choice or true/false question.
  const distractorPools = new Map<Side, DistractorPool>();
  const drawDistractors = (card: StudyCard, side: Side, n: number): string[] =>
    distractorsFromPool(card, side, poolFor(distractorPools, uniqueCards, side), rng, n);
  singleCards.forEach((card, index) => {
    let type = singleQuestionTypes[index % singleQuestionTypes.length] as QuestionType;
    const side = sideFor(card, config.answerWith, rng);
    const prompt = promptOf(card, side);
    const correct = answerOf(card, side);
    if (needsOriginalChoices(card) || (type === 'written' && needsChoices(card))) type = 'choice';
    if (card.quiz && type === 'choice') {
      const options = quizOptions(card.quiz, rng);
      push({ id: '', type, answerSide: side, prompt, options, key: options.indexOf(correct), cards: [card] });
      return;
    }
    if (type === 'choice' || type === 'true-false') {
      const wrong = drawDistractors(card, side, type === 'choice' ? 3 : 1);
      if (type === 'choice' && wrong.length >= 2) {
        const options = shuffle([correct, ...wrong], rng);
        push({ id: '', type, answerSide: side, prompt, options, key: options.indexOf(correct), cards: [card] });
        return;
      }
      if (type === 'true-false' && wrong.length === 1) {
        const truth = rng() < 0.5;
        push({ id: '', type, answerSide: side, prompt, shown: truth ? correct : (wrong[0] as string), key: truth, cards: [card] });
        return;
      }
      type = 'written';
    }
    push({ id: '', type: 'written', answerSide: side, prompt, key: correct, cards: [card] });
  });

  // Sections in the order the types were chosen; numbering runs across the paper.
  const questions = [...byType.values()].flat().map((q, index) => ({ ...q, id: `q${index + 1}` }));
  return { testId, questions, warnings };
}

/** A practice test paper. No answer key: options are unlabelled and shuffled. */
export function buildTest(cards: readonly StudyCard[], config: TestConfig, seed: string): TestPaper {
  const { testId, questions, warnings } = buildKeyed(cards, config, seed);
  return {
    testId,
    questions: questions.map(({ key: _key, cards: _cards, ...pub }) => pub as PublicQuestion),
    warnings
  };
}

/** Grade by rebuilding the same paper from the same inputs. */
export function gradeTest(
  cards: readonly StudyCard[],
  config: TestConfig,
  seed: string,
  answers: Record<string, TestAnswer>
): TestResult {
  const { testId, questions } = buildKeyed(cards, config, seed);
  const uniqueCards = dedupeCards(cards);
  const conflictIndexes = new Map<string, (excludeId: string) => AnswerConflictMatcher>();
  const conflictForCard = (side: Side, card: StudyCard): AnswerConflictMatcher => {
    const alternatives = side === 'term' || isLabel(card);
    const key = `${side}:${alternatives}`;
    let index = conflictIndexes.get(key);
    if (!index) {
      index = buildAnswerConflictIndex(
        uniqueCards.map((other) => ({ id: other.id, answers: answersOf(other, side) })),
        undefined,
        alternatives,
      );
      conflictIndexes.set(key, index);
    }
    return index(card.id);
  };
  const results = questions.map((q): QuestionResult => {
    const given = answers[q.id] ?? null;
    const context = q.cards.map(contextOf);
    const cardIds = q.cards.map((c) => c.id);
    const forAllCards = (correct: boolean) => cardIds.map((cardId) => ({ cardId, correct }));
    if (q.type === 'matching') {
      const key = q.key as number[];
      const cardResults = q.cards.map((card, i) => ({
        cardId: card.id,
        correct: Array.isArray(given) && given[i] === key[i],
      }));
      const correct =
        Array.isArray(given) && given.length === key.length && cardResults.every((r) => r.correct);
      return { id: q.id, cardIds, cardResults, correct, close: false, expected: key.map((k) => q.options[k] as string), context };
    }
    if (q.type === 'choice') {
      const correct = given === q.key;
      return { id: q.id, cardIds, cardResults: forAllCards(correct), correct, close: false, expected: [q.options[q.key as number] as string], context };
    }
    if (q.type === 'true-false') {
      const card = q.cards[0] as StudyCard;
      const correct = given === q.key;
      return { id: q.id, cardIds, cardResults: forAllCards(correct), correct, close: false, expected: [answerOf(card, q.answerSide)], context };
    }
    const card = q.cards[0] as StudyCard;
    const match = typeof given === 'string'
      ? matchCardAnswer(card, q.answerSide, given, conflictForCard(q.answerSide, card))
      : { correct: false, close: false };
    return { id: q.id, cardIds, cardResults: forAllCards(match.correct), correct: match.correct, close: match.close, expected: [q.key as string], context };
  });
  return { testId, correct: results.filter((r) => r.correct).length, total: results.length, results };
}

// ── Typed answers (ENG-10, first slice) ───────────────────────────────────────

const ARTICLE = /^(the|a|an)\s+/;

type TypedAnswerNormalization = Pick<NormalizationProfile, 'stripDiacritics'>;
type IdPair = [string] | [string, string];

export type AnswerConflictMatcher = (given: string, submitted: string) => boolean;

function addConflictId(map: Map<string, IdPair>, key: string, id: string): void {
  const existing = map.get(key);
  if (!existing) {
    map.set(key, [id]);
  } else if (existing.length === 1 && existing[0] !== id) {
    existing.push(id);
  }
}

function hasOtherConflictId(map: Map<string, IdPair>, key: string, excludeId: string): boolean {
  const pair = map.get(key);
  if (!pair) return false;
  return pair[0] !== excludeId || (pair.length > 1 && pair[1] !== excludeId);
}

function rawVariantsOf(expected: string, alternatives = true): string[] {
  const base = typeablePlain(expected);
  // A term may list alternative names, but one side of a definition's
  // "or" is not the definition, so definitions never split into parts.
  const parts = alternatives ? termAlternativeParts(base) : [];
  const all = parts.length > 1 ? [base, ...parts] : [base];
  // "(aerobic) respiration" also accepts "respiration".
  return [...new Set(all.flatMap((v) => [v, v.replace(/\s*\([^)]*\)\s*/g, ' ').trim()]))];
}

/**
 * Precomputed O(1) conflict index over a set of keyed answers (blanks or cards),
 * so grading a large exercise with many close/typo submissions — including
 * hyphenated aliases and charged chemistry formulas — checks conflicts in O(1)
 * per item instead of rebuilding every other item's variants O(B^2).
 */
export function buildAnswerConflictIndex(
  entries: ReadonlyArray<{ id: string; answers: readonly string[] }>,
  normalization?: TypedAnswerNormalization,
  /** Terms may list alternatives (`a or b`, `a; b`); definitions must not split. */
  alternatives = true,
): (excludeId: string) => AnswerConflictMatcher {
  // Each bucket keeps at most two distinct ids: enough to know whether any id
  // other than `excludeId` matches, without unbounded arrays on duplicate terms.
  const alwaysByVariant = new Map<string, IdPair>();
  const neutralByVariant = new Map<string, IdPair>();
  const chargedByCanon = new Map<string, IdPair>();
  const unmarkedSignByCanon = new Map<string, IdPair>();

  for (const entry of entries) {
    for (const raw of entry.answers) {
      if (typeof raw !== 'string' || raw === '') continue;
      for (const v of rawVariantsOf(raw, alternatives)) {
        if (!v) continue;
        const charge = terminalChargeKey(v, normalization);
        if (charge.hasSpace) {
          const variant = normalizeTypedAnswer(v, normalization).replace(ARTICLE, '');
          if (variant) addConflictId(alwaysByVariant, variant, entry.id);
        } else if (charge.targetCharged && charge.canonicalSign) {
          addConflictId(chargedByCanon, charge.canonicalSign, entry.id);
        } else {
          const variant = normalizeTypedAnswer(v, normalization).replace(ARTICLE, '');
          if (variant) addConflictId(neutralByVariant, variant, entry.id);
          if (charge.canonicalSign) {
            addConflictId(unmarkedSignByCanon, charge.canonicalSign, entry.id);
          }
        }
      }
    }
  }

  return (excludeId: string): AnswerConflictMatcher =>
    (given: string, submitted: string): boolean => {
      if (hasOtherConflictId(alwaysByVariant, given, excludeId)) return true;
      const subCharge = terminalChargeKey(submitted, normalization);
      if (subCharge.responseCharged) {
        return (
          subCharge.canonicalSign !== null &&
          (hasOtherConflictId(chargedByCanon, subCharge.canonicalSign, excludeId) ||
            hasOtherConflictId(unmarkedSignByCanon, subCharge.canonicalSign, excludeId))
        );
      }
      if (hasOtherConflictId(neutralByVariant, given, excludeId)) return true;
      return (
        subCharge.canonicalSign !== null &&
        hasOtherConflictId(chargedByCanon, subCharge.canonicalSign, excludeId)
      );
    };
}

function variantsOf(
  expected: string,
  alternatives = true,
  submitted?: string,
  normalization?: TypedAnswerNormalization,
): string[] {
  return rawVariantsOf(expected, alternatives).flatMap((v) => {
    const charge = submitted !== undefined ? terminalChargeMatch(v, submitted, normalization) : null;
    if (charge === false) return [];
    return [normalizeTypedAnswer(charge === true && submitted !== undefined ? submitted : v, normalization).replace(ARTICLE, '')];
  });
}

const withoutAccents = (s: string) => s.normalize('NFD').replace(/\p{Mn}/gu, '').normalize('NFC');

/** Contractions that spell a different word without their apostrophe. */
const APOSTROPHE_MATTERS = new Set(["she'll", "she'd", "can't", "won't", "let's"]);

/**
 * `ohm's law` as `ohms law`, `graves' disease` as `graves disease`. Beside
 * shorter words an apostrophe stays: it may be a prime (`f'g`), or the whole
 * difference between two words (`it's`, `its`).
 */
const withoutApostrophes = (s: string) =>
  s.replace(/[\p{L}']+/gu, (word) =>
    APOSTROPHE_MATTERS.has(word) ? word : word.replace(/(\p{L}{3})'(?=\p{L})|(\p{L})'(?=\p{L}{3})|(\p{L}{3}s)'$/gu, '$1$2$3')
  );

const spelling = (s: string) => withoutApostrophes(withoutAccents(s));

function typoMatch(expected: string, submitted: string): boolean {
  const e = expected.split(' ');
  const s = submitted.split(' ');
  if (e.length !== s.length) return false;
  return e.every((token, i) => {
    const other = s[i] as string;
    if (token === other) return true;
    if (!/^\p{L}+$/u.test(token) || !/^\p{L}+$/u.test(other)) return false;
    const length = [...token].length;
    if (length < 5 || token[0] !== other[0]) return false;
    // Two independent edits often make a different term (`hyperglycemia` vs
    // `hypoglycemia`); an adjacent transposition remains a typo on long words (#370).
    // One letter can also be the whole difference (`intracellular`, `intercellular`).
    return isSingleEditOrSwap(token, other, length >= 9) && !hasOpposingPrefix(token, other);
  });
}

const contentWords = (s: string) => s.split(' ').filter((w) => w.length > 2 && !STOPWORDS.has(w));

/**
 * Typed answer check. Terms: exact after normalisation, listed alternatives,
 * parentheticals optional, small typos on letter-only words of 5+ letters.
 * Definitions: also accept answers that keep at least 80% of the content words
 * and contradict none of them.
 */
export function matchTypedAnswer(
  expected: string,
  submitted: string,
  side: Side = 'term',
  /** Other cards' real answers on the same side (or a precomputed conflict matcher); a typo of one of those is ambiguous. */
  otherAnswers: readonly string[] | AnswerConflictMatcher = [],
  /** Cloze may explicitly fold accents before comparing typos and conflicts. */
  normalization?: TypedAnswerNormalization,
): { correct: boolean; close: boolean } {
  const given = normalizeTypedAnswer(submitted, normalization).replace(ARTICLE, '');
  if (!given) return { correct: false, close: false };
  // The exact expected surface always wins, even if another card lists the same
  // text as an alternative; the card being asked is the unambiguous key.
  // Keep this shortcut strict even when cloze requests accent folding:
  // a match created by folding is close credit, subject to conflicts below.
  const strictGiven = normalization?.stripDiacritics
    ? normalizeTypedAnswer(submitted).replace(ARTICLE, '') : given;
  const charge = terminalChargeMatch(typeablePlain(expected), submitted);
  if (charge ?? (strictGiven === normalizeTypedAnswer(typeablePlain(expected)).replace(ARTICLE, ''))) {
    return { correct: true, close: false };
  }
  // Check the expected answer's own variants before the other cards' answers:
  // when nothing matches, the answer is wrong regardless of the conflict set.
  // Building conflicts for every miss made grading a large deck quadratic
  // (400 blanks x 400 other answers per wrong response).
  const variants = variantsOf(expected, side === 'term', submitted, normalization);
  if (!variants.length) return { correct: false, close: false };
  const exact = variants.includes(given) && (!normalization?.stripDiacritics ||
    variantsOf(expected, side === 'term', submitted).includes(strictGiven));
  // A missing or wrong accent or apostrophe (`cafe` for `café`, `ohms law` for
  // `ohm's law`) is a spelling slip like a typo, however short the word;
  // typoMatch alone needs five letters.
  const closeMatch = !exact && variants.some((v) => spelling(v) === spelling(given) || typoMatch(v, given));
  let reciprocal: boolean | undefined;
  let paraphrase = false;
  if (!exact && !closeMatch && side === 'definition') {
    reciprocal = reciprocalDefinition(typeablePlain(expected), submitted);
    // A mismatched reciprocal definition is a definite miss; do not build
    // the conflict set or test a paraphrase for it.
    if (reciprocal === false) return { correct: false, close: false };
    if (reciprocal === undefined) {
      const want = contentWords(variants[0] as string);
      const have = new Set(contentWords(given));
      paraphrase =
        want.length >= 2 &&
        want.filter((w) => have.has(w)).length / want.length >= 0.8 &&
        !contradictsDefinition(typeablePlain(expected), submitted);
    }
  }
  if (!exact && !closeMatch && reciprocal === undefined && !paraphrase) {
    return { correct: false, close: false };
  }
  // Typo tolerance and definition paraphrasing must not accept another card's
  // real answer. Otherwise `Alpha` accepting `Alphb` silently marks the wrong
  // card correct, and a learner can answer a different card by mistake.
  const hasConflict =
    typeof otherAnswers === 'function'
      ? otherAnswers(given, submitted)
      : new Set(otherAnswers.flatMap((answer) => variantsOf(answer, side === 'term', submitted, normalization)).filter(Boolean)).has(given);
  if (hasConflict) return { correct: false, close: false };
  if (exact) return { correct: true, close: false };
  if (closeMatch) return { correct: true, close: true };
  if (reciprocal !== undefined) return { correct: reciprocal, close: reciprocal };
  return { correct: true, close: true };
}

/** Text as typed, for telling symbols and quiz choices apart: `//` is not `/*`, though both normalize to a slash. */
const asTyped = (s: string) => typeablePlain(s).replace(/`/g, '').replace(/\s+/g, ' ').trim();

/** A whole inline-code answer has explicit syntax, not prose. Keep case,
 * punctuation and even underscores that Markdown emphasis folding would lose. */
function inlineCodeAnswer(value: string): string | null {
  const text = value.trim();
  const marks = /^`+/.exec(text)?.[0];
  if (!marks || text.includes('\n') || !text.endsWith(marks) || text.length <= marks.length * 2) return null;
  const spans = literalSpans(text);
  if (spans.length !== 1 || spans[0]?.[0] !== 0 || spans[0]?.[1] !== text.length) return null;
  return text.slice(marks.length, -marks.length).trim();
}

/** A diagram label names one exact structure, so it is graded strictly like a term. */
const isLabel = (card: StudyCard): boolean => recallsDefinition(card) && !asksQuestion(card);

/** Check a typed answer to one card, asked on `side`. */
function matchCardAnswer(
  card: StudyCard,
  side: Side,
  response: string,
  otherAnswers: readonly string[] | AnswerConflictMatcher,
): { correct: boolean; close: boolean } {
  const expected = answerOf(card, side);
  if (card.quiz) {
    const code = inlineCodeAnswer(expected);
    // A code span can itself contain literal backticks. Compare the typed
    // characters before treating optional outer Markdown delimiters as markup.
    if (code !== null) return { correct: code !== '' && (response.trim() === code || inlineCodeAnswer(response) === code), close: false };
    const given = asTyped(response);
    const right = asTyped(expected);
    if (given === right) return { correct: given !== '', close: false };
    // A wrong choice typed out is wrong, however near it is; so is any other symbol.
    const wrong = card.quiz.choices.filter((_choice, i) => i !== card.quiz?.answer);
    if (!/[\p{L}\p{N}]/u.test(right) || wrong.some((choice) => asTyped(choice) === given)) return { correct: false, close: false };
    const conflictMatcher: AnswerConflictMatcher = (g, submitted) =>
      (typeof otherAnswers === 'function'
        ? otherAnswers(g, submitted)
        : otherAnswers.some((answer) => variantsOf(answer, false, submitted).includes(g))) ||
      wrong.some((choice) => variantsOf(choice, true, submitted).includes(g));
    return matchTypedAnswer(expected.replace(/`/g, ''), response, 'definition', conflictMatcher);
  }
  const match = matchTypedAnswer(expected, response, isLabel(card) ? 'term' : side, otherAnswers);
  // The whole text of a shortened card is what the notes say, so it stays right.
  if (match.correct || side !== 'definition' || card.fullDefinition === undefined) return match;
  return matchTypedAnswer(card.fullDefinition, response, side, otherAnswers);
}

// ── Learn mode (ENG-11) ───────────────────────────────────────────────────────

export type Mastery = 0 | 1 | 2 | 3;
export type LearnState = { mastery: Record<string, Mastery> };
export type LearnQuestion =
  | { cardId: string; type: 'choice'; prompt: string; options: string[] }
  | { cardId: string; type: 'written'; prompt: string };
export type LearnRound = { questions: LearnQuestion[]; counts: [number, number, number, number]; done: boolean };

const levelOf = (state: LearnState, id: string): Mastery => state.mastery[id] ?? 0;

export function learnCounts(cards: readonly StudyCard[], state: LearnState): [number, number, number, number] {
  const counts: [number, number, number, number] = [0, 0, 0, 0];
  for (const card of cards) counts[levelOf(state, card.id)] += 1;
  return counts;
}

/** Learn asks for the term, except on question cards and on image occlusion cards, which have only a picture there. */
const learnSide = (card: StudyCard): Side => (recallsDefinition(card) ? 'definition' : 'term');

/** Next round: cards in progress first, then up to the round size with new cards (at least two when available). */
export function learnRound(cards: readonly StudyCard[], state: LearnState, seed: string): LearnRound {
  const uniqueCards = dedupeCards(cards);
  const rng = seededRng(`learn\u0000${seed}\u0000${uniqueCards.map((c) => c.id).join(',')}`);
  const counts = learnCounts(uniqueCards, state);
  const open = uniqueCards.filter((c) => levelOf(state, c.id) < 3);
  if (open.length === 0) return { questions: [], counts, done: true };
  const started = shuffle(open.filter((c) => levelOf(state, c.id) > 0), rng);
  const fresh = open.filter((c) => levelOf(state, c.id) === 0);
  const newSlots = Math.min(fresh.length, Math.max(2, LEARN_ROUND_SIZE - started.length));
  const chosen = [...started.slice(0, LEARN_ROUND_SIZE - newSlots), ...fresh.slice(0, newSlots)].slice(0, LEARN_ROUND_SIZE);
  const distractorPools = new Map<Side, DistractorPool>();
  const questions = shuffle(chosen, rng).map((card): LearnQuestion => {
    const side = learnSide(card);
    const prompt = promptOf(card, side);
    if (card.quiz && (levelOf(state, card.id) === 0 || needsChoices(card)))
      return { cardId: card.id, type: 'choice', prompt, options: quizOptions(card.quiz, rng) };
    if (levelOf(state, card.id) === 0) {
      const wrong = distractorsFromPool(card, side, poolFor(distractorPools, uniqueCards, side), rng, 3);
      if (wrong.length >= 2) return { cardId: card.id, type: 'choice', prompt, options: shuffle([answerOf(card, side), ...wrong], rng) };
    }
    return { cardId: card.id, type: 'written', prompt };
  });
  return { questions, counts, done: false };
}

export type LearnCheck = { correct: boolean; close: boolean; expected: string; context: string; state: LearnState };

/** Check one learn answer and move the card's mastery up (or down one level, never below recognised). */
export function checkLearnAnswer(
  cards: readonly StudyCard[],
  state: LearnState,
  cardId: string,
  type: 'choice' | 'written',
  response: string,
  /** "I was right": the learner overrides a written miss. */
  override = false
): LearnCheck | null {
  const card = cards.find((c) => c.id === cardId);
  if (!card) return null;
  const side = learnSide(card);
  const expected = answerOf(card, side);
  const otherAnswers = dedupeCards(cards)
    .filter((entry) => entry.id !== cardId)
    .flatMap((entry) => answersOf(entry, side));
  const match = override
    ? { correct: true, close: false }
    : type === 'choice'
      ? { correct: card.quiz ? response.trim() === expected.trim() : norm(response) !== '' && norm(response) === norm(expected), close: false }
      : matchCardAnswer(card, side, response, otherAnswers);
  const level = levelOf(state, cardId);
  let next: Mastery = level;
  if (match.correct) {
    // Choice only proves recognition; written recall is needed to go further, unless the question can only be picked.
    next = type === 'choice' && !(level > 0 && needsChoices(card)) ? (Math.max(level, 1) as Mastery) : (Math.min(3, Math.max(level, 1) + 1) as Mastery);
  } else if (level > 0) {
    next = Math.max(1, level - 1) as Mastery;
  }
  return {
    ...match,
    expected,
    context: contextOf(card),
    state: { mastery: { ...state.mastery, [cardId]: next } }
  };
}
