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
 *
 * The copula-complement pass reads the answer side of a definition whose
 * predicate is `is`/`was`/`became` and whose subject is a card term. The
 * 32-pair surface diff changes ten bins: binary-search d25 adds `average`
 * and `high bounds`; french-revolution d25 adds `representative assembly`,
 * `three estates`, `royal authority` and `revolutionary tribunals`, while
 * d50/d75/d100 add those plus `mass executions` (the longer `symbol of royal
 * authority` is kept); neural-synapse d25 adds `membrane voltage` and every
 * bin adds `rapid change`; thermodynamics d25 adds `total heat content` and
 * `constant pressure`. No blank moved or disappeared. The expected-fact gate
 * stays at answer precision 1.000 with 60/60 answer hits.
 *
 * v41 stops blanking narrative prose and gives every card-evidence term the
 * definition gap object seeds already use. The 32-pair surface diff removes
 * only staging words from the anecdote blocks (`flask`, `endpoint`,
 * `whiteboard`, `editor`, `room temperature`, `clear result`, `sample`,
 * `tutor`, `graph`, `board`, `Paris`, `lecture`, `short timeline`,
 * `portraits`, `discussion`, `arrows`, `parts`, `quiz`, `short story`,
 * `small beaker`, `thermometer`, `readings`, `thirty`) and adds two real
 * terms: `catalyst` (thermodynamics d50 and above) and
 * `electron transport chain` (cell-energy d100, where it had fallen out).
 * No subject-matter blank disappeared: key-fact recall rises 119 -> 123/138.
 * Every hash changed because ALGORITHM_VERSION is part of the hashed
 * response.
 *
 * v42 makes the difficulty ramp bind on small pools: `difficultyKeepCount`
 * floors instead of ceils, the post-ramp object-seed refill is capped at the
 * ramp total plus the seed pool, and the gentle band (<20) caps density at
 * 5 blanks per 100 words. Blank counts at difficulties 25-75 fall where the
 * ramp now trims; key-fact recall at >=50 moves 123 -> 121/138. Every hash
 * changed because ALGORITHM_VERSION is part of the hashed response.
 */
const GOLDEN: Record<string, readonly string[]> = {
  'acid-base': ['77c59828c65ba9f9', 'd519a67560084328', '72eb2556253cee62', '1a723b038e9318ea'],
  'binary-search': ['ff797ab0e906e417', 'bcbe3e99fee8486a', '885492383e03a02f', 'bffbea54131473cf'],
  'cell-energy': ['10556d3c2f05464f', '12791c90e9d084fb', 'c77c1e3d42eb8c49', '4daa1764180919f4'],
  derivatives: ['a2a05672dbe8641d', '814dfa679c1170d5', 'b997dd7b3170d04a', '7fd86b493650a357'],
  'french-revolution': ['f89df86c720a4010', 'd34a335159f6ed18', '009363b0cec90ff3', 'e0ea60fdda66cc83'],
  'neural-synapse': ['eb0405925b80d66c', '74f04163ecdca3e0', '940f1c788f719432', 'cae0b7eded317fa2'],
  'spanish-preterite': ['0be12ac81dcf55ec', 'ceaa2a0ae35ba0dc', '2865482476f1569c', 'bb0fca833cd6f437'],
  thermodynamics: ['c9d2696d938e068d', '1478ba9582478688', 'e66f6db60fa77485', 'cfacbee8f9589072'],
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
