import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { generateCloze } from '../../src/core/generate.js';
import { sha256Hex } from '../../src/core/hash.js';

const DIFFICULTIES = [25, 50, 75, 100] as const;

/**
 * Golden hashes captured from main `96d0155`, before the explicit-card
 * ownership pass. The pass must not change seeded cloze output. Update these
 * only after reviewing an intentional generation change.
 */
const GOLDEN: Record<string, readonly string[]> = {
  'acid-base': ['02570b7cc1bd68cb', 'a0097fec8cfec883', '015f88afd8951b44', '0436665eb1cad8d7'],
  'binary-search': ['fd00a1e33ddfdd52', 'bc59bd022393446d', '14a9083328f31ce3', 'dc9edd88a856e01c'],
  'cell-energy': ['325a886551248dd1', '3d0b294adff5dd86', 'f8a7d930d3fc1ef1', '8478e2f04ba02d4a'],
  derivatives: ['df099da7178afa53', 'b3d0653d84634b60', 'a59c83c7db014857', '561dfc453bee34f4'],
  'french-revolution': ['073924bb72a80447', '094c3abaa72e0305', '856f2c6118452472', 'f2f8a8ae304009b0'],
  'neural-synapse': ['987e793f0b80b042', 'c8efca53be0d6d80', 'c6ad21a8d9f3681b', '0a120af3d2d9bf42'],
  'spanish-preterite': ['5d82ecb18eed3ad2', 'fe695f7040e24b4c', '9f893b6ecc7cf5fb', '2868dbc5bbe0eebf'],
  thermodynamics: ['fea26f8b04b4b5d0', '399444721eafb8f3', '412157e6e31affd3', '74bb0df9208ebf11'],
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
