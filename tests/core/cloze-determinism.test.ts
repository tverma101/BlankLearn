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
 * v42 (ENG-7) gives the slider named levels — Gentle/Focused/Demanding/
 * Expert add numbers at 45 and math/no-hints at 75 — ramps the safe pool by
 * per-level share after every refill pool (coverage-first trim), excludes
 * narrative terms before the ramp, and warns TARGET_CLAMPED when an Expert
 * pool is exhausted. At d50 the Demanding share now trims
 * spanish-preterite's `habitual past actions` (its paired cue
 * `imperfect tense` still covers the fact, so expected-fact recall at d50
 * stays 1.000) and french-revolution's `symbol of royal authority`
 * (returns at d75); neural-synapse gains a key fact at d50, so aggregate
 * key-fact recall at difficulty >= 50 stays 123/138. Every hash changed because
 * ALGORITHM_VERSION and the new `level`/`includeNumbers` resolution fields
 * are part of the hashed response. See docs/QUALITY_BENCHMARK.md.
 */
const GOLDEN: Record<string, string[]> = {
  "acid-base": [
    "31babc33107c5c04",
    "5e8cce561b76a97c",
    "0dcb989578ba5b96",
    "4e4df533bda3ddf2"
  ],
  "binary-search": [
    "d63c0ce198d7afa0",
    "8d7678abdef6889a",
    "9bc7f4b7819073ac",
    "0e6ec8005af17cc4"
  ],
  "cell-energy": [
    "5ea55ccd364b8449",
    "3a79b56f5c1b1d59",
    "7bae45ae14fe21a4",
    "e291042bdf693cbb"
  ],
  "derivatives": [
    "58c134bbe4222681",
    "3ba85124447d467a",
    "79391ecd99710503",
    "c5011efeb2c5b69f"
  ],
  "french-revolution": [
    "e1e55ce134b825bd",
    "d9521c7721cb8476",
    "75f25dc763a2ee36",
    "b4f77c5d086b48d9"
  ],
  "neural-synapse": [
    "1eb4beaf6af1181b",
    "b19d232edf09ad53",
    "20de5884d5fe2960",
    "5681b2829bd2676c"
  ],
  "spanish-preterite": [
    "cb63c36972b4b4e6",
    "ef548bcb8f631585",
    "9b807f7f0dfbf77c",
    "898b119687fad24b"
  ],
  "thermodynamics": [
    "0015354b5438a8a9",
    "d10c87c0499b2c64",
    "51d13645a5c862a7",
    "9ffb751b494234da"
  ]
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
