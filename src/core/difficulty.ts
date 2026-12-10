import type { DifficultyResolution, GenerationOptions, HintLevel } from './types.js';

/**
 * Resolve a 0..100 difficulty slider into deterministic engine parameters:
 *
 * | slider      | blanks/100w | phrase max | math      | hints           | min score |
 * |-------------|-------------|------------|-----------|-----------------|-----------|
 * | 0           | 4           | 1          | off       | first-and-length| 10.0      |
 * | 25          | 9           | 4          | off       | first-and-length|  8.5      |
 * | 45          | 12          | 4          | off       | length          |  7.3      |
 * | 66          | 16          | 4          | on        | length          |  6.0      |
 * | 100         | 22          | 4          | on        | none            |  4.0      |
 *
 * Once phrases are enabled, the maximum phrase length is the same at every
 * difficulty: the noun proof, not an arbitrary word budget, decides whether
 * a span is a complete term. A lower difficulty therefore thins the quiz by
 * score and count (see the pool share in selection-policy.ts) instead of
 * dropping the important three- and four-word terms that make a guide useful.
 *
 * Higher difficulty = more blanks, math included, fewer hints, and a *lower*
 * minimum candidate score (weaker terms are blanked). Explicit options win
 * over the slider: `includeMathExpressions`, a concrete `hintLevel`, and
 * `allowPhrases: false` (forces single words). Non-finite difficulty defaults
 * to 50. This is a transparent heuristic, not a psychometric claim.
 */
export function resolveDifficulty(
  difficulty: number,
  options?: GenerationOptions,
): DifficultyResolution {
  const raw = typeof difficulty === 'number' && Number.isFinite(difficulty) ? difficulty : 50;
  const slider = Math.min(100, Math.max(0, Math.round(raw)));
  // The gentle band (<20) is capped at 5 blanks per 100 words by
  // construction; score and phrase gates may still keep actuals below it.
  const blanksPer100Words =
    slider < 20 ? Math.min(5, Math.round(4 + slider * 0.18)) : Math.round(4 + slider * 0.18);
  let phraseMaxWords = slider < 25 ? 1 : 4;
  if (options?.allowPhrases === false) phraseMaxWords = 1;
  const includeMathExpressions =
    typeof options?.includeMathExpressions === 'boolean'
      ? options.includeMathExpressions
      : slider >= 60;
  let hintLevel: HintLevel;
  if (options?.hintLevel && options.hintLevel !== 'auto') {
    hintLevel = options.hintLevel;
  } else {
    hintLevel = slider <= 33 ? 'first-and-length' : slider <= 66 ? 'length' : 'none';
  }
  const minCandidateScore = Math.round((10 - slider * 0.06) * 10) / 10;
  return {
    slider,
    blanksPer100Words,
    phraseMaxWords,
    includeMathExpressions,
    hintLevel,
    minCandidateScore,
  };
}
