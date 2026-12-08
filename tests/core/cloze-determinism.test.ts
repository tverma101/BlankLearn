import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { generateCloze } from '../../src/core/generate.js';
import { sha256Hex } from '../../src/core/hash.js';

const DIFFICULTIES = [25, 50, 75, 100] as const;

/**
 * Golden hashes captured from main `96d0155`, before the explicit-card
 * ownership pass. The pass must not change seeded cloze output. Update these
 * only after reviewing an intentional generation change.
 *
 * v39 removes bare infinitives from selection and bumps ALGORITHM_VERSION,
 * which is part of the hashed response. The bin-by-bin blank surfaces were
 * compared before and after on all 32 fixture/difficulty pairs and are
 * identical; only the version and derived exercise id changed.
 *
 * The object-seed spacing pass changes five bins: cell-energy d50,
 * spanish-preterite d50/d75/d100 and thermodynamics d25 each add the direct
 * object of a definition whose subject term was already blank (`protons`,
 * `completed actions`, `activation energy`). A word-level diff of all 32
 * pairs shows only those additions; no blank moved or disappeared.
 *
 * v40 lets compound and hyphenated card terms outrank sub-threshold refill
 * prose, and accepts a card term whose exact span the extractor already
 * proved instead of re-proving its predicate. The 32-pair surface diff adds
 * `Estates-General` (french d50), `sorted array` (binary-search every bin),
 * `stationary point` (derivatives d25/d50), `Regular -ar verbs` (spanish d50
 * and above), `equivalence point` (acid-base d25) and one more
 * `electron transport chain` (cell-energy d75). Several equally weak refill
 * blanks are replaced rather than kept alongside them (`current bounds` by
 * `sorted array`+`elements` at binary d50, `outer derivative` by
 * `stationary point` at derivatives d50, `Stem-changing verbs` by
 * `preterite tense`/`imperfect tense` at spanish d25). The expected-fact gate
 * confirms every labelled definition still has an answer at d50. Every hash
 * changed because ALGORITHM_VERSION is part of the hashed response.
 */
const GOLDEN: Record<string, readonly string[]> = {
  'acid-base': ['a5285d24851cf460', 'c520441fa39765ff', '4e31559a6afabe46', '5aef3b81a277a0f2'],
  'binary-search': ['a467c9c0ed745cb5', '17c6ec980e8cf77c', '6811ca52d5ffe38d', '2ea0cf9892f4bda9'],
  'cell-energy': ['3f49974b8d3f4b8e', '4ff35f3649cea462', '3e0a057745a26e4f', 'c401e8fed974501f'],
  derivatives: ['70e9a42eedaa5896', 'bc73f47e55191943', '63b3615c513c50d6', 'b67ee6447e5dcb21'],
  'french-revolution': ['1d88f03049193aca', '3de6be59b8cc7e79', '32d7913d7bdf18a2', '988d6daa880675db'],
  'neural-synapse': ['0d7d1daac6a1c943', 'ee7ea546a7c2cb62', '078d92640f0742f5', '8bf651eacb44b113'],
  'spanish-preterite': ['aa938127dc272e67', '3941cd582d786024', '7f24a08c683e7648', '2a14fa18523bcab2'],
  thermodynamics: ['2fc77474eb547e8b', 'd8897c62d1de33c3', '791e0ef58ff2d2f8', '0159fc8ec5fc5426'],
};

describe('deterministic cloze output', () => {
  it('keeps every quality fixture byte-identical at each difficulty', () => {
    for (const [id, hashes] of Object.entries(GOLDEN)) {
      const source = readFileSync(
        new URL(`../quality/fixtures/${id}.md`, import.meta.url),
        'utf8',
      );
      expect(hashes).toHaveLength(DIFFICULTIES.length);
      DIFFICULTIES.forEach((difficulty, index) => {
        const result = generateCloze({ sourceMarkdown: source, difficulty });
        expect(
          sha256Hex(JSON.stringify(result)).slice(0, 16),
          `${id} at difficulty ${difficulty}`,
        ).toBe(hashes[index]);
      });
    }
  });
});
