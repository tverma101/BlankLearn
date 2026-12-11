import type { DifficultyLevel, DifficultyResolution, GenerationOptions, HintLevel } from './types.js';

/** Slider band for a named level (ENG-7). Boundaries are the level steps:
 * ordinary phrases unlock at Focused (25), numbers at Demanding (45), math
 * and the no-hint rule at Expert (75). */
export function difficultyLevelFor(slider: number): DifficultyLevel {
  const clamped = Math.min(100, Math.max(0, Math.round(slider)));
  if (clamped < 25) return 'gentle';
  if (clamped < 45) return 'focused';
  if (clamped < 75) return 'demanding';
  return 'expert';
}

/** Per-level density caps (blanks per 100 words). The slider formula below
 * rises smoothly inside a band; the cap makes the level promise hold at the
 * band top too (Gentle never asks for more than 5 per 100 words). The cap
 * is an upper bound only: ranked safe terms are chosen first, and a passage
 * with fewer safe terms simply yields fewer blanks. */
const LEVEL_DENSITY_CAP: Record<DifficultyLevel, number> = {
  gentle: 5,
  focused: 10,
  demanding: 17,
  expert: 22,
};

/**
 * Resolve a 0..100 difficulty slider into deterministic engine parameters.
 * Levels define *what* is tested, not only how much (ENG-7):
 *
 * | slider      | level     | blanks/100w cap | phrase max | numbers | math | hints            | min score |
 * |-------------|-----------|-----------------|------------|---------|------|------------------|-----------|
 * | 0-24        | gentle    | 5               | 1          | off     | off  | first-and-length | 10.0-8.6  |
 * | 25-44       | focused   | 10              | 4          | off     | off  | length           | 8.5-7.4   |
 * | 45-74       | demanding | 17              | 4          | on      | off  | length           | 7.3-5.6   |
 * | 75-100      | expert    | 22              | 4          | on      | on   | none             | 5.5-4.0   |
 *
 * - Gentle blanks only the top key terms, with first-letter hints, and never
 *   asks for more than 5 blanks per 100 words. Ordinary multiword extraction
 *   waits for Focused, but the note's own complete card subjects are key-term
 *   evidence and may fill otherwise empty Gentle exercises.
 * - Focused adds complete multiword key terms and the definition sides of
 *   the note's own card facts (fact/object seeds), still with length hints.
 * - Demanding adds numbers and quantities, and admits the wider multiword
 *   pool as the minimum score falls.
 * - Expert adds math expressions and supporting terms (the full safe pool,
 *   lowest score floor), with no hints.
 *
 * Once phrases are enabled, the maximum phrase length is the same at every
 * higher difficulty: the noun proof, not an arbitrary word budget, decides
 * whether a span is a complete term. A lower level therefore thins the quiz
 * by score, kind gates and pool share (see selection-policy.ts) instead of
 * dropping the important three- and four-word terms that make a guide
 * useful.
 *
 * Explicit options win over the slider: `includeMathExpressions`, a concrete
 * `hintLevel`, and `allowPhrases: false` (forces single words). Non-finite
 * difficulty defaults to 50. This is a transparent heuristic, not a
 * psychometric claim.
 */
export function resolveDifficulty(
  difficulty: number,
  options?: GenerationOptions,
): DifficultyResolution {
  const raw = typeof difficulty === 'number' && Number.isFinite(difficulty) ? difficulty : 50;
  const slider = Math.min(100, Math.max(0, Math.round(raw)));
  const level = difficultyLevelFor(slider);
  const blanksPer100Words = Math.min(
    LEVEL_DENSITY_CAP[level],
    Math.round(4 + slider * 0.18),
  );
  let phraseMaxWords = level === 'gentle' ? 1 : 4;
  if (options?.allowPhrases === false) phraseMaxWords = 1;
  const includeMathExpressions =
    typeof options?.includeMathExpressions === 'boolean'
      ? options.includeMathExpressions
      : level === 'expert';
  const includeNumbers = level === 'demanding' || level === 'expert';
  let hintLevel: HintLevel;
  if (options?.hintLevel && options.hintLevel !== 'auto') {
    hintLevel = options.hintLevel;
  } else {
    hintLevel = level === 'gentle' ? 'first-and-length' : level === 'expert' ? 'none' : 'length';
  }
  const minCandidateScore = Math.round((10 - slider * 0.06) * 10) / 10;
  return {
    slider,
    level,
    blanksPer100Words,
    phraseMaxWords,
    includeMathExpressions,
    includeNumbers,
    hintLevel,
    minCandidateScore,
  };
}
