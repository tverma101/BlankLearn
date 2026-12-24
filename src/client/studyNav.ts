/**
 * Shared study navigation helpers: turning a presentation into flashcards,
 * and picking a default item to study. A quiz stays a quiz: nothing turns one
 * into cards any more, and quizToCards only recognises the sets that used to
 * be saved from quizzes.
 */

import { notesFromCards, type CardPair } from './cardNotes';
import type { Deck } from './decks';
import { matchBestLabel, type StudyModeId } from './modes';
import { titleFromMarkdown, type RecentQuiz } from './recent';
import type { Quiz } from './quizzes';
import type { SetProgress } from './studyStore';
import { SCORED_GAMES, isScoredGame } from './modes';

/** The cards older versions saved from a quiz: each question's prompt, then the right answer with its why. */
export function quizToCards(quiz: Quiz): CardPair[] {
  const seen = new Set<string>();
  const cards: CardPair[] = [];
  for (const question of quiz.questions) {
    const term = question.prompt.trim();
    const correct = (question.choices[question.answer] ?? '').trim();
    const why = question.why.trim();
    const definition = why ? `${correct}\n\n${why}` : correct;
    if (!term || !definition) continue;
    const key = JSON.stringify([term, definition]);
    if (seen.has(key)) continue;
    seen.add(key);
    cards.push({ term, definition });
  }
  return cards;
}

/**
 * A presentation as flashcards: each slide asks its title; its points (or body) reply.
 * Slides without both a title and some text make no card and are skipped.
 */
export function deckToCards(deck: Deck): CardPair[] {
  const seen = new Set<string>();
  const cards: CardPair[] = [];
  for (const slide of deck.slides) {
    const term = slide.title.trim();
    const points = slide.points.map((point) => point.trim()).filter(Boolean);
    const definition = (points.length ? points.join('; ') : slide.body.trim()).trim();
    if (!term || !definition) continue;
    const key = JSON.stringify([term, definition]);
    if (seen.has(key)) continue;
    seen.add(key);
    cards.push({ term, definition });
  }
  return cards;
}

/** The markdown a set made from these cards would carry; identical conversions share one set. */
export function cardsMarkdown(title: string, cards: CardPair[]): string {
  return notesFromCards(title, cards);
}

/** An existing set already made from exactly these cards, if there is one. */
export function findSetForCards(
  sets: readonly RecentQuiz[],
  title: string,
  cards: readonly CardPair[]
): string | null {
  if (!cards.length) return null;
  const markdown = notesFromCards(title, cards);
  return sets.find((set) => set.sourceMarkdown === markdown)?.id ?? null;
}

/** Whether this set is the flashcard copy an older version saved from a quiz that is still here. */
export const isQuizCopy = (set: RecentQuiz, quizzes: readonly Quiz[]): boolean =>
  quizzes.some((quiz) =>
    // Saved sets derive their display title from the Markdown heading (including markup removal and clipping).
    (quiz.title === set.title || titleFromMarkdown(notesFromCards(quiz.title, [])) === set.title) &&
    findSetForCards([set], quiz.title, quizToCards(quiz)) !== null
  );

/** When a set was last studied (its newest attempt), or 0 when never. */
export function lastStudiedAt(progress: SetProgress): number {
  let latest = 0;
  for (const attempt of progress.attempts) latest = Math.max(latest, attempt.at);
  return latest;
}

/**
 * The set the Study hub opens on: the one being studied now, else the most
 * recently studied, else the most recently made. `progressOf` and `dueOf`
 * are passed in so this stays pure enough to test.
 */
export function pickDefaultSetId(
  sets: readonly RecentQuiz[],
  openSetId: string | null,
  progressOf: (setId: string) => SetProgress,
  dueOf: (setId: string) => number
): string | null {
  if (!sets.length) return null;
  if (openSetId && sets.some((set) => set.id === openSetId)) return openSetId;
  let best: RecentQuiz | null = null;
  let bestKey: readonly number[] = [];
  for (const set of sets) {
    const key = [lastStudiedAt(progressOf(set.id)), dueOf(set.id), set.updatedAt];
    if (!best || keyGreater(key, bestKey)) {
      best = set;
      bestKey = key;
    }
  }
  return best?.id ?? null;
}

function keyGreater(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}

/**
 * The learner's best score or time in one game, across every set, as the
 * learner reads it ("best 120", "best 4.2s"); null when never played.
 */
export function bestGameLabel(mode: StudyModeId, progresses: readonly SetProgress[]): string | null {
  if (mode === 'match') {
    const fastest = (times: Array<number | null | undefined>) => {
      const played = times.filter((tenths): tenths is number => tenths != null);
      return played.length ? Math.min(...played) : null;
    };
    return matchBestLabel(fastest(progresses.map((p) => p.matchBest)), fastest(progresses.map((p) => p.memoryBest)));
  }
  if (isScoredGame(mode)) {
    const game = mode as (typeof SCORED_GAMES)[number];
    const scores = progresses.map((progress) => progress.gameBest?.[game]).filter((n): n is number => n !== null && n !== undefined);
    return scores.length ? `best ${Math.max(...scores)}` : null;
  }
  return null;
}
