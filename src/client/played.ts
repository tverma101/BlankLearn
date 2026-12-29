import { quizSittings, type Quiz } from './quizzes';
import { isScoredGame, matchBestLabel, type StudyModeId } from './modes';
import type { RecentQuiz } from './recent';
import type { AttemptMode, SetProgress } from './studyStore';

/** One thing the learner played or studied, as it last went. */
export type PlayedItem = { at: number; id: string; title: string; mode: StudyModeId | 'quiz'; result: string | null };

/** The mode a graded sitting was in; null for Review, which is not one set's, and for retired games. */
function modeOf(mode: AttemptMode): StudyModeId | null {
  if (mode === 'notes') return 'blanks';
  return mode === 'learn' || mode === 'test' || mode === 'recall' || isScoredGame(mode) ? mode : null;
}

const rightOf = ({ correct, total }: { correct: number; total: number }) => `${correct} of ${total} right`;

/** Every mode played on every saved set, and every quiz taken: once each, as it last went, newest first. */
export function playedBefore(sets: readonly RecentQuiz[], quizzes: readonly Quiz[], progressOf: (setId: string) => SetProgress): PlayedItem[] {
  const items: PlayedItem[] = [];
  for (const { id, title } of sets) {
    const progress = progressOf(id);
    const last = new Map<StudyModeId, PlayedItem>();
    for (const attempt of progress.attempts) {
      const mode = modeOf(attempt.mode);
      if (mode && attempt.at >= (last.get(mode)?.at ?? 0)) last.set(mode, { at: attempt.at, id, title, mode, result: rightOf(attempt) });
    }
    const { flashcards, match } = progress.played ?? {};
    if (flashcards) last.set('flashcards', { at: flashcards, id, title, mode: 'flashcards', result: progress.known.length ? `${progress.known.length} known` : null });
    if (match) last.set('match', { at: match, id, title, mode: 'match', result: matchBestLabel(progress.matchBest, progress.memoryBest) });
    items.push(...last.values());
  }
  for (const quiz of quizzes) {
    const last = quizSittings(quiz).at(-1);
    if (last) items.push({ at: last.at, id: quiz.id, title: quiz.title, mode: 'quiz', result: rightOf(last) });
  }
  return items.sort((a, b) => b.at - a.at);
}
