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
 *
 * v48 treats `CO2`, `CO₂` and `$CO_2$` as one answer when it looks for a
 * visible duplicate (#639). With the version held at v47 all 32 hashes match,
 * so every hash changed only because ALGORITHM_VERSION is part of the response.
 */
const GOLDEN: Record<string, string[]> = {
  "acid-base": [
    "e119f3165d5f4a37",
    "646265db7a8782f7",
    "380f6873dbf099a7",
    "0e8090ad53bdd499"
  ],
  "binary-search": [
    "a8e728de6878e255",
    "f09b008bc66a9c63",
    "b855a8fae1183bab",
    "eb0a06f9fd7cb058"
  ],
  "cell-energy": [
    "819c41652035de34",
    "a7617160149a6c94",
    "f00f653694975b09",
    "9dde59d5203f2ec9"
  ],
  "derivatives": [
    "61d6a03d20cd0246",
    "cf3e4e0dc0e0e9b4",
    "321a4076702bf0cf",
    "d505d84d4415d470"
  ],
  "french-revolution": [
    "6220965e3cf9029f",
    "d50eb193dea46a22",
    "366c4d8e02f8bcdc",
    "3528c2f93c70164a"
  ],
  "neural-synapse": [
    "c11e107fcd6d1144",
    "6eec91af793f35c7",
    "beba8af798dc1e95",
    "5d2724cf759d2822"
  ],
  "spanish-preterite": [
    "97f9f6ec9b75dd4f",
    "fdafd304da9aee94",
    "d96238055ab17a68",
    "fc07d5e93583f406"
  ],
  "thermodynamics": [
    "54aeecd61d77dc5c",
    "5b478b022aa1f957",
    "2789771d09a2ec87",
    "4271905bf2582448"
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
