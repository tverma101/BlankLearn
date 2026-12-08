/**
 * Study modes over extracted cards: practice tests (ENG-9), typed-answer
 * matching (ENG-10, first slice) and the learn-mode mastery model (ENG-11).
 *
 * Pure and deterministic: the caller passes the seed. Public papers and
 * learn questions never carry an answer key (SEC-1); grading rebuilds the
 * paper from the same cards, config and seed.
 */

import { dedupeCards, type StudyCard } from './facts.js';
import { computePrefixedId, sha256Hex } from './hash.js';
import { editDistance, normalizeAnswer } from './normalize.js';
import { STOPWORDS } from './candidates.js';

export type QuestionType = 'written' | 'choice' | 'true-false' | 'matching';
export type AnswerWith = 'term' | 'definition' | 'both';
export type Side = 'term' | 'definition';
export type TestConfig = { count: number; types: QuestionType[]; answerWith: AnswerWith };

export type PublicQuestion =
  | { id: string; type: 'written'; answerSide: Side; prompt: string }
  | { id: string; type: 'choice'; answerSide: Side; prompt: string; options: string[] }
  | { id: string; type: 'true-false'; answerSide: Side; prompt: string; shown: string }
  | { id: string; type: 'matching'; answerSide: Side; prompts: string[]; options: string[] };

export type TestPaper = { testId: string; questions: PublicQuestion[] };
export type TestAnswer = string | number | boolean | number[] | null;

export type QuestionResult = {
  id: string;
  cardIds: string[];
  correct: boolean;
  /** Accepted with a typo or as a close paraphrase; the UI shows the expected answer. */
  close: boolean;
  expected: string[];
  context: string[];
};
export type TestResult = { testId: string; correct: number; total: number; results: QuestionResult[] };

type Keyed = PublicQuestion & { key: number | boolean | number[] | string; cards: StudyCard[] };

export const MAX_TEST_QUESTIONS = 50;
/**
 * ENG-9 allows up to six cues in a matching question. The client renders
 * option letters from a four-letter set, so four is the widest group that is
 * fully wired today; widen both together later.
 */
export const MAX_MATCHING_CUES = 4;
export const MIN_MATCHING_CUES = 3;
export const LEARN_ROUND_SIZE = 7;
/** Version of the study paper id contract. Bump when paper construction changes. */
export const STUDY_VERSION = 'blanklearn-study-v3';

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

/** Cloze cards can only be asked one way: the sentence prompts the hidden term. */
function sideFor(card: StudyCard, answerWith: AnswerWith, rng: () => number): Side {
  if (card.kind === 'cloze') return 'term';
  if (answerWith === 'both') return rng() < 0.5 ? 'term' : 'definition';
  return answerWith;
}

const promptOf = (card: StudyCard, side: Side) => (side === 'term' ? card.definition : card.term);
const answerOf = (card: StudyCard, side: Side) => (side === 'term' ? card.term : card.definition);
const isNumeric = (s: string) => /^[\d.,–-]/.test(plain(s));

/** The matching key side: a definition answer only when every cue is a definition. */
function matchingSideFor(cards: readonly StudyCard[], answerWith: AnswerWith): Side {
  return answerWith === 'definition' && cards.every((card) => card.kind === 'definition')
    ? 'definition'
    : 'term';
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

/** Up to `n` wrong options of the same kind (numbers with numbers, similar length). */
export function distractorsFor(card: StudyCard, side: Side, pool: readonly StudyCard[], rng: () => number, n = 3): string[] {
  const correct = answerOf(card, side);
  const seen = new Set([norm(correct)]);
  const numeric = isNumeric(correct);
  const length = plain(correct).length;
  const candidates = pool
    .filter((c) => c.id !== card.id && (side === 'term' || c.kind === 'definition'))
    .map((c) => answerOf(c, side))
    .filter((text) => {
      const key = norm(text);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((text, index) => ({
      text,
      score: (isNumeric(text) === numeric ? 0 : 1000) + Math.abs(plain(text).length - length) + index / 1000
    }))
    .sort((a, b) => a.score - b.score)
    .slice(0, Math.max(n * 2, n))
    .map((c) => c.text);
  return shuffle(candidates, rng).slice(0, n);
}

// ── Practice tests ────────────────────────────────────────────────────────────

function buildKeyed(cards: readonly StudyCard[], config: TestConfig, seed: string): { testId: string; questions: Keyed[] } {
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
    cards: uniqueCards.map(({ kind, term, definition }) => ({ kind, term, definition })),
  });
  const rng = seededRng(testId);
  const types: QuestionType[] = config.types.length ? [...new Set(config.types)] : ['written'];
  // `count` is the target number of questions. A mixed paper draws the extra
  // cards its one matching group needs so matching does not starve the single
  // types; a matching-only paper builds disjoint groups until it reaches
  // `count` or runs out of distinct cues.
  const target = Math.max(1, Math.min(config.count, uniqueCards.length, MAX_TEST_QUESTIONS));
  const singleTypes = types.filter((type) => type !== 'matching');
  const deck = shuffle(uniqueCards, rng);
  // Written last when it was not chosen: it only holds fallbacks.
  const byType = new Map<QuestionType, Keyed[]>([...types, 'written' as const].map((t) => [t, []]));
  const push = (q: Keyed) => byType.get(q.type)?.push(q);

  // A matching question needs three distinct answer cues. Below three cards
  // the other requested types win.
  const matchingUsable =
    types.includes('matching') &&
    uniqueCards.length >= MIN_MATCHING_CUES &&
    (singleTypes.length === 0 || (uniqueCards.length > MIN_MATCHING_CUES && target >= 2)) &&
    // A matching question consumes at least three cards but counts as one
    // question. If the deck cannot also supply target - 1 singles, keep the
    // requested question count and let the single types carry the paper.
    (singleTypes.length === 0 ||
      uniqueCards.length >= target - 1 + MIN_MATCHING_CUES);

  const matchingGroups: Array<{ cards: StudyCard[]; side: Side }> = [];
  let singleCards: StudyCard[] = [];
  if (matchingUsable) {
    if (singleTypes.length === 0) {
      // A matching-only paper spends cards on matching questions, so it must
      // build as many disjoint groups as `count` asks for. Each group needs
      // 3-4 distinct answer surfaces; cards not used by a full group are left
      // out rather than reused. If fewer than three distinct cues remain, the
      // paper returns the justified shortfall instead of an ambiguous match.
      const side = matchingSideFor(deck, config.answerWith);
      const matchingPool = uniqueAnswers(deck, side);
      if (matchingPool.length < MIN_MATCHING_CUES) {
        singleCards = deck.slice(0, target);
      } else {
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
            side
          });
          offset += size;
        }
      }
    } else {
      // Mixed papers keep one matching group (ENG-9) and fill the remaining
      // target with single questions. Shorten the group when the deck is
      // nearly exhausted so those single questions still reach the target.
      const singleSlots = Math.min(target - 1, uniqueCards.length - 1);
      let cueCount = Math.min(MAX_MATCHING_CUES, uniqueCards.length);
      if (uniqueCards.length - cueCount < singleSlots) {
        cueCount = Math.max(MIN_MATCHING_CUES, uniqueCards.length - singleSlots);
      }
      cueCount = Math.min(cueCount, uniqueCards.length);
      const matchingCards = deck.slice(0, cueCount);
      singleCards = deck.slice(cueCount, cueCount + singleSlots);

      // Duplicate answer surfaces would make a matching option ambiguous.
      // When fewer than three unique cues remain, ask those cards one at a
      // time rather than emitting a match with two identical answers.
      const matchingSide = matchingSideFor(matchingCards, config.answerWith);
      const matchingGroup = uniqueAnswers(matchingCards, matchingSide);
      if (matchingGroup.length < MIN_MATCHING_CUES) {
        singleCards = [...matchingCards, ...singleCards].slice(0, target);
      } else {
        matchingGroups.push({ cards: matchingGroup, side: matchingSide });
      }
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

  // Each remaining card is asked exactly once, across the chosen single types.
  const singleQuestionTypes: QuestionType[] = singleTypes.length ? singleTypes : ['written'];
  singleCards.forEach((card, index) => {
    let type = singleQuestionTypes[index % singleQuestionTypes.length] as QuestionType;
    const side = sideFor(card, config.answerWith, rng);
    const prompt = promptOf(card, side);
    const correct = answerOf(card, side);
    if (type === 'choice' || type === 'true-false') {
      const wrong = distractorsFor(card, side, uniqueCards, rng, type === 'choice' ? 3 : 1);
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
  return { testId, questions };
}

/** A practice test paper. No answer key: options are unlabelled and shuffled. */
export function buildTest(cards: readonly StudyCard[], config: TestConfig, seed: string): TestPaper {
  const { testId, questions } = buildKeyed(cards, config, seed);
  return {
    testId,
    questions: questions.map(({ key: _key, cards: _cards, ...pub }) => pub as PublicQuestion)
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
  const results = questions.map((q): QuestionResult => {
    const given = answers[q.id] ?? null;
    const context = q.cards.map((c) => c.context);
    const cardIds = q.cards.map((c) => c.id);
    if (q.type === 'matching') {
      const key = q.key as number[];
      const correct = Array.isArray(given) && given.length === key.length && key.every((k, i) => given[i] === k);
      return { id: q.id, cardIds, correct, close: false, expected: key.map((k) => q.options[k] as string), context };
    }
    if (q.type === 'choice') {
      return { id: q.id, cardIds, correct: given === q.key, close: false, expected: [q.options[q.key as number] as string], context };
    }
    if (q.type === 'true-false') {
      const card = q.cards[0] as StudyCard;
      return { id: q.id, cardIds, correct: given === q.key, close: false, expected: [answerOf(card, q.answerSide)], context };
    }
    const match = typeof given === 'string' ? matchTypedAnswer(q.key as string, given, q.answerSide) : { correct: false, close: false };
    return { id: q.id, cardIds, correct: match.correct, close: match.close, expected: [q.key as string], context };
  });
  return { testId, correct: results.filter((r) => r.correct).length, total: results.length, results };
}

// ── Typed answers (ENG-10, first slice) ───────────────────────────────────────

const ARTICLE = /^(the|a|an)\s+/;

function variantsOf(expected: string): string[] {
  const base = plain(expected);
  const parts = base.split(/\s*(?:\/|;|\bor\b)\s*/).filter(Boolean);
  const all = parts.length > 1 ? [base, ...parts] : [base];
  // "(aerobic) respiration" also accepts "respiration".
  return [...new Set(all.flatMap((v) => [v, v.replace(/\s*\([^)]*\)\s*/g, ' ').trim()]))].map((v) =>
    normalizeAnswer(v).replace(ARTICLE, '')
  );
}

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
    return editDistance(token, other) <= (length >= 9 ? 2 : 1);
  });
}

const contentWords = (s: string) => s.split(' ').filter((w) => w.length > 2 && !STOPWORDS.has(w));

/**
 * Typed answer check. Terms: exact after normalisation, listed alternatives,
 * parentheticals optional, small typos on letter-only words of 5+ letters.
 * Definitions: also accept answers that keep at least 80% of the content words.
 */
export function matchTypedAnswer(expected: string, submitted: string, side: Side = 'term'): { correct: boolean; close: boolean } {
  const given = normalizeAnswer(submitted).replace(ARTICLE, '');
  if (!given) return { correct: false, close: false };
  const variants = variantsOf(expected);
  if (variants.includes(given)) return { correct: true, close: false };
  if (variants.some((v) => typoMatch(v, given))) return { correct: true, close: true };
  if (side === 'definition') {
    const want = contentWords(variants[0] as string);
    const have = new Set(contentWords(given));
    if (want.length >= 2 && want.filter((w) => have.has(w)).length / want.length >= 0.8) return { correct: true, close: true };
  }
  return { correct: false, close: false };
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
  const questions = shuffle(chosen, rng).map((card): LearnQuestion => {
    const prompt = card.definition;
    if (levelOf(state, card.id) === 0) {
      const wrong = distractorsFor(card, 'term', uniqueCards, rng, 3);
      if (wrong.length >= 2) return { cardId: card.id, type: 'choice', prompt, options: shuffle([card.term, ...wrong], rng) };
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
  const match = override
    ? { correct: true, close: false }
    : type === 'choice'
      ? { correct: norm(response) !== '' && norm(response) === norm(card.term), close: false }
      : matchTypedAnswer(card.term, response, 'term');
  const level = levelOf(state, cardId);
  let next: Mastery = level;
  if (match.correct) {
    // Choice only proves recognition; written recall is needed to go further.
    next = type === 'choice' ? (Math.max(level, 1) as Mastery) : (Math.min(3, Math.max(level, 1) + 1) as Mastery);
  } else if (level > 0) {
    next = Math.max(1, level - 1) as Mastery;
  }
  return {
    ...match,
    expected: card.term,
    context: card.context,
    state: { mastery: { ...state.mastery, [cardId]: next } }
  };
}
