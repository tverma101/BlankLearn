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
 */
const GOLDEN: Record<string, readonly string[]> = {
  'acid-base': ['2305a6a2c0afdbdf', '937e36b65ad16987', '87e0b6d53fb27508', '8135328b6c18229e'],
  'binary-search': ['c49d540e457c9324', 'f16382a36d8885c9', '8d8ef76566ccd180', 'd56d2c1e2ea0ec08'],
  'cell-energy': ['feb75bd306d0b852', '55506e8ae8d8eaa9', '88bd76784000cd3c', 'dbf5c8242ad2ad93'],
  derivatives: ['dd65fe15112f5072', '2839dbae6dbcc443', '709e81d96ccb49d6', 'eef80004da156efa'],
  'french-revolution': ['7ead52d0d4a0ec3f', '22fd73c492577028', 'caac97a9aa102add', '5179c13b7694edea'],
  'neural-synapse': ['d78fc8fcb82363e8', '08ef6d85e652663a', 'a00e0f7faa78c1c6', 'e91e6711710f36c9'],
  'spanish-preterite': ['1020935601deef54', '359022138955a50c', '3e5ddac36500ced9', 'a1ea679ef4687f36'],
  thermodynamics: ['8934312d24363116', '0fa621040fe82188', 'ec7cf382cd1245ca', 'd2e41139fe2007d3'],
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
