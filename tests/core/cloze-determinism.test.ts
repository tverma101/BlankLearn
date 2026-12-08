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
 */
const GOLDEN: Record<string, readonly string[]> = {
  'acid-base': ['ff6a0dafead102b0', '7adc0267d8af141b', 'ce440cca19d9a789', 'd663abda975e952a'],
  'binary-search': ['3e2179695b814f79', '01bea38ecba82791', 'e53bef96b0c12f02', '80b0dcbc172e8010'],
  'cell-energy': ['3d39daf32d175d5a', 'e1287454ff8588b2', '9c420a7a20425804', '62b617ff73aae111'],
  derivatives: ['c1662cc1b96802a9', 'e87c7080860ff04b', '7d640fb9580fbd3e', '3cf55607da6e8fd8'],
  'french-revolution': ['0674b1aa19ab6844', 'f2c83d02c8decafd', '82125d82e6338037', '28b96f397ebec2a8'],
  'neural-synapse': ['4804f9d1e773e65d', '7bcca64dc2365d08', '37bb06edf9b1e6d9', '99ceac5eff5786d8'],
  'spanish-preterite': ['3dbdb1899000566a', '5f5f1bd9f7c30a4a', '629820aa7f2ef114', '3fe31bd801115fdb'],
  thermodynamics: ['17c80d1a5d93cfa5', '9d395630566885ab', 'ed0e2959313446e2', '41a0d1254b852711'],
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
