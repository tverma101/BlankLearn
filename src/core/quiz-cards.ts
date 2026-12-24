/**
 * Cards made from a quiz question. A set keeps such a card as one line of
 * notes ("**question**: answer why"), which loses where the answer ends and
 * what the other choices were. The learner's own quiz still knows, so a study
 * request may carry its questions and this module puts them back on the cards.
 */

import { plain } from './card-text.js';
import type { CardQuiz, StudyCard } from './card-model.js';
import { MAX_CARDS } from './card-model.js';

/** A quiz question as a study request carries it. */
export type QuizSource = CardQuiz & { prompt: string };

/** The most quiz questions one study request carries: a card uses at most one. */
export const MAX_QUIZ_SOURCES = MAX_CARDS;

/** Card text as notes keep it: no bold marks, all on one line. */
const flat = (s: string): string => s.replace(/\*\*|__/g, '').replace(/\s+/g, ' ').trim();

/** Flat card text without its closing full stop or colon, which reading notes may drop. */
export const quizTextKey = (s: string): string => flat(s).replace(/\s*[.:]$/, '');

/** Exact text quizToCards writes into notes, with the answer and its why. */
const quizDefinitionKey = (question: QuizSource): string => quizTextKey([question.choices[question.answer] ?? '', question.why].join(' '));

/** Identical copies are safe; distinct choices for the same stored text are ambiguous. */
const quizMetadataKey = ({ choices, answer, why }: QuizSource): string => JSON.stringify([choices, answer, why]);

/**
 * Give each card made from one of these questions its answer, its choices and
 * its why. The card's own text and id stay, and a card the learner edited to
 * answer something else is left as theirs.
 */
export function withQuizAnswers(cards: readonly StudyCard[], questions: readonly QuizSource[] | undefined): StudyCard[] {
  if (!questions?.length) return [...cards];
  const byPrompt = new Map<string, QuizSource[]>();
  for (const question of questions) {
    const key = quizTextKey(question.prompt);
    byPrompt.set(key, [...(byPrompt.get(key) ?? []), question]);
  }
  return cards.map((card) => {
    if (card.kind !== 'definition') return card;
    const matches = byPrompt.get(quizTextKey(card.term))?.filter((q) => quizDefinitionKey(q) === quizTextKey(card.definition)) ?? [];
    const from = matches[0];
    if (from && matches.some((q) => quizMetadataKey(q) !== quizMetadataKey(from))) return card;
    return from ? { ...card, quiz: { choices: [...from.choices], answer: from.answer, why: from.why } } : card;
  });
}

/** "All of the above" belongs last, and "Both A and B" only makes sense unshuffled. */
const LAST = /^(?:all|none|both|neither|some|any) of (?:the|these|those)(?: \w+)?(?: above| choices| options| answers)?\W*$|^(?:all|none|both|neither) (?:of )?(?:the )?above\W*$/i;
const BY_LETTER = /^(?:(?:both|only|either|neither) )?\(?[a-f]\)?(?:, \(?[a-f]\)?)*,? (?:and|or|nor|&) \(?[a-f]\)?(?: only)?\W*$/i;

/** A shuffled order of choice indexes, put right for choices that point at the others. */
export function settleChoiceOrder(choices: readonly string[], order: readonly number[]): number[] {
  if (choices.some((c) => BY_LETTER.test(c.trim()))) return [...choices.keys()];
  const last = (i: number) => LAST.test((choices[i] as string).trim());
  return [...order.filter((i) => !last(i)), ...order.filter(last)];
}

/** Whether the right answer only means something beside the other choices ("All of the above", "Both A and B"). */
export const answerPointsAtChoices = (card: Pick<StudyCard, 'quiz'>): boolean => {
  const right = card.quiz?.choices[card.quiz.answer]?.trim() ?? '';
  return LAST.test(right) || BY_LETTER.test(right);
};

/** Longest answer, in words, a learner is asked to type from memory. */
const TYPEABLE_WORDS = 6;

/** Whether the question or answer only makes sense beside the original choices. */
export function needsOriginalChoices(card: Pick<StudyCard, 'term' | 'quiz'>): boolean {
  return !!card.quiz && (answerPointsAtChoices(card) || /\b(?:following|which of|which (?:statement|option|choice|one)s?|these (?:statement|option|choice)s)\b/i.test(plain(card.term)));
}

/** Whether a quiz card must be answered by picking, rather than typing. */
export function needsChoices(card: StudyCard): boolean {
  return !!card.quiz && (needsOriginalChoices(card) || plain(card.quiz.choices[card.quiz.answer] ?? '').trim().split(/\s+/).length > TYPEABLE_WORDS);
}
