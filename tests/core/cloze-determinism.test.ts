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
 *
 * v43 keeps Gentle from collapsing to an empty exercise on phrase-heavy
 * notes: fact seeds apply the structural noun proof directly rather than
 * depending on extractor phrase rows Gentle never emits, and fill-only
 * fact-card subjects may use that proof as the one multiword exception at
 * Gentle. The d25-d100 blank surfaces are unchanged; every hash changed
 * because ALGORITHM_VERSION is part of the hashed response.
 *
 * v44 makes definition cards from plain `Term: definition` lines. No quality
 * fixture has such lines: with the version held at v43 all 32 hashes match, so
 * every hash changed only because ALGORITHM_VERSION is part of the response.
 *
 * v45 stops a phrase blank at a line break, so consecutive
 * `Term: definition` lines no longer give `oxygen⏎Chlorophyll`. The 32-pair
 * surface diff is empty: no fixture blank crossed a line. Every hash
 * changed because ALGORITHM_VERSION is part of the hashed response.
 *
 * v46 lets a capitalised subject with no determiner ("Kidney filters blood
 * plasma") become a blank. The 32-pair surface diff is empty: no fixture
 * has such a sentence, and v45 with only its version string changed gives
 * these same hashes.
 *
 * v47 reserves placeholder-shaped literals in object seeds, keeps corrupt
 * inferred cards out of placeholder-shaped text, and narrows sentence-card
 * predicate splits around prepositions and coordinated compounds. The 32-pair
 * surface diff is empty; every hash changed because ALGORITHM_VERSION is part
 * of the hashed response.
 */
const GOLDEN: Record<string, string[]> = {
  "acid-base": [
    "f56c3411d5e945d2",
    "d9fac42daba1246e",
    "37afeed8bc115e46",
    "84367d6d48bc304a"
  ],
  "binary-search": [
    "d8786dc86a5d818b",
    "710733ef1a4c65ea",
    "14dbe29827d37916",
    "f7d15b6e8b678349"
  ],
  "cell-energy": [
    "8d4b1eaa5e5b0a98",
    "426857db9dc90adf",
    "d0bf30a9616e0d44",
    "ba6dc2b4d5fc36c1"
  ],
  "derivatives": [
    "8ac56e453b49f331",
    "9dd3f7a53b82109c",
    "0c59b3ccb25aca68",
    "b9a463b0330c1085"
  ],
  "french-revolution": [
    "8b25a8d89e060150",
    "d2a5e7992ca86bb8",
    "f1687d9657f32c47",
    "08af5a4108d29b39"
  ],
  "neural-synapse": [
    "5882c5f8ff96b151",
    "0273eef52e74ff05",
    "82d5c1ac58a1edb1",
    "03c424a4b2a1befc"
  ],
  "spanish-preterite": [
    "930aa8428cc29c25",
    "a76f53e61df96e0f",
    "e61cec712e36ed24",
    "f9b349e5ea99059c"
  ],
  "thermodynamics": [
    "c728aa18e0746692",
    "d3191b8ba0cb2270",
    "c155c5e47ba362d1",
    "096a68a253cef700"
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
