/** Finds the learner's quiz questions behind a set's cards, to send with its study requests. */

import type { CardEdits } from '../core/facts';
import { MAX_QUIZ_SOURCES, quizTextKey, type QuizSource } from '../core/quiz-cards';
import type { Quiz } from './quizzes';

/** Room left for the notes in the 1 MB a study request may hold. */
const MAX_CHARS = 300_000;

/** Every saved question whose prompt is in these notes or card edits; undefined when none is. */
export function quizSourcesFor(quizzes: readonly Quiz[], sourceMarkdown: string, edits?: CardEdits): QuizSource[] | undefined {
  if (!quizzes.length) return undefined;
  const own = [...(edits?.added ?? []), ...Object.values(edits?.changed ?? {})].map((card) => card.term);
  const text = quizTextKey([sourceMarkdown, ...own].join('\n'));
  const found: QuizSource[] = [];
  let left = MAX_CHARS;
  for (const quiz of quizzes)
    for (const { prompt, choices, answer, why } of quiz.questions) {
      const key = quizTextKey(prompt);
      if (!key || !text.includes(key)) continue;
      left -= prompt.length + choices.join('').length + why.length;
      if (left < 0 || found.length >= MAX_QUIZ_SOURCES) return found;
      found.push({ prompt, choices, answer, why });
    }
  return found.length ? found : undefined;
}
