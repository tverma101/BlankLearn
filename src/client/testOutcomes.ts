import type { ReviewOutcome } from '../core/review';
import type { TestResult } from '../core/study';

/**
 * Per card: missed if any graded answer about it was wrong. Matching grades
 * each pair, so a correctly matched card in a partly wrong group still counts
 * as right. A response without `cardResults` falls back to the question's
 * outcome for every card it covers.
 */
export function testOutcomes(result: TestResult): { outcomes: Array<[string, ReviewOutcome]>; missed: string[] } {
  const state = new Map<string, boolean>();
  for (const r of result.results) {
    const perCard = r.cardResults ?? r.cardIds.map((cardId) => ({ cardId, correct: r.correct }));
    for (const { cardId, correct } of perCard) state.set(cardId, (state.get(cardId) ?? true) && correct);
  }
  const outcomes = [...state.entries()].map(([id, ok]) => [id, ok ? 'correct' : 'missed'] as [string, ReviewOutcome]);
  return { outcomes, missed: outcomes.filter(([, o]) => o === 'missed').map(([id]) => id) };
}
