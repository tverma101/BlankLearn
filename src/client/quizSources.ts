/** Finds the learner's quiz questions behind a set's cards, to send with its study requests. */

import type { CardEdits } from '../core/facts';
import { MAX_QUIZ_SOURCES, quizTextKey, type QuizSource } from '../core/quiz-cards';
import type { Quiz } from './quizzes';

/** Room left for the notes in the 1 MB a study request may hold, in UTF-8 bytes. */
const MAX_BYTES = 300_000;

const utf8 = new TextEncoder();

/**
 * Every saved question whose prompt is in these notes or card edits; undefined when none is.
 * A card's notes keep its prompt, right answer and why, so two saved questions
 * with the same three are the same card: the copy in the most recently made
 * quiz is sent (an edited copy keeps its choices), and repeats take no room.
 */
export function quizSourcesFor(quizzes: readonly Quiz[], sourceMarkdown: string, edits?: CardEdits): QuizSource[] | undefined {
  if (!quizzes.length) return undefined;
  const own = [...(edits?.added ?? []), ...Object.values(edits?.changed ?? {})].map((card) => card.term);
  const text = quizTextKey([sourceMarkdown, ...own].join('\n'));
  const found: QuizSource[] = [];
  const seen = new Set<string>();
  let left = MAX_BYTES;
  // By creation, not by update: a new score must not reorder them and reload the cards.
  const newestFirst = [...quizzes].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0) || a.id.localeCompare(b.id));
  for (const quiz of newestFirst)
    for (const { prompt, choices, answer, why } of quiz.questions) {
      const key = quizTextKey(prompt);
      if (!key || !text.includes(key)) continue;
      const card = JSON.stringify([key, quizTextKey([choices[answer] ?? '', why].join(' '))]);
      if (seen.has(card)) continue;
      const source = { prompt, choices, answer, why };
      const size = utf8.encode(JSON.stringify(source)).length;
      // One long question does not keep the shorter ones out.
      if (size > left) continue;
      seen.add(card);
      left -= size;
      found.push(source);
      if (found.length >= MAX_QUIZ_SOURCES) return found;
    }
  return found.length ? found : undefined;
}
