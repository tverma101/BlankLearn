import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractCards } from '../../src/core/facts.js';
import { sha256Hex } from '../../src/core/hash.js';

/**
 * Golden card output captured from pre-split main `00fa2cb`. A change to any
 * of the card-extraction owners must either preserve these exact cards or
 * update this table after reviewing the behavior change.
 *
 * The `examples/cell-biology-notes.md` hash changed when singular `-s` nouns
 * stopped being read as plural heads: its Golgi card is now
 * `Golgi apparatus` / `modifies and packages proteins for secretion` instead
 * of `Golgi` / `apparatus modifies…`. The card count is still 3; only that
 * term's split changed.
 */
const GOLDEN: Record<string, { count: number; hash: string }> = {
  'tests/quality/fixtures/acid-base.md': {
    count: 4,
    hash: '4e6ba1e8187cfc5464d2bc35fb3d5d3714abe96bf15e83779bd6b67d781cf417',
  },
  'tests/quality/fixtures/binary-search.md': {
    count: 4,
    hash: '452df3483c54d4fc51d9db7962ebea9d7a638e9aa18706946833e8fd72ca0d74',
  },
  'tests/quality/fixtures/cell-energy.md': {
    count: 4,
    hash: '1c4b97881b2243f140abd00471d7a075bd05e20e8894a88c698522b7ceb88307',
  },
  'tests/quality/fixtures/derivatives.md': {
    count: 4,
    hash: '7bf18883dcfa6b2731d6904aa34c85d3301ee158caa8a911c0a22ec00648638c',
  },
  'tests/quality/fixtures/french-revolution.md': {
    count: 4,
    hash: 'c55d704f349d4afd9177401057bf51bd5bb66fd459e922a679559eb31ef520f3',
  },
  'tests/quality/fixtures/neural-synapse.md': {
    count: 4,
    hash: '5d37a22bf34f35c477ad898c95b58eaae170b069fcf2ca3d0872ed72459334a2',
  },
  'tests/quality/fixtures/spanish-preterite.md': {
    count: 4,
    hash: '520a5139e873262c2a7bfaa00a49fafe687eb750a4f2d353cb6c5179bcc8fa66',
  },
  'tests/quality/fixtures/thermodynamics.md': {
    count: 4,
    hash: '4ab94522237d73de371d30cf38d7d3b44ded12370b48d261f6d168123aff42c7',
  },
  'examples/cell-biology-notes.md': {
    count: 3,
    hash: 'cf383144e89ce379f14e49fc7cf0f01bcea48313a00e33f408d0adcb5cdadca0',
  },
  'examples/thermodynamics-study-guide.md': {
    count: 4,
    hash: 'c51c1fd5cb9b552f33d807700b5acecbb0481aec8cf66725e5de60d25f50bef5',
  },
};

describe('deterministic card extraction', () => {
  it('pins every fixture and example card set', () => {
    for (const [path, expected] of Object.entries(GOLDEN)) {
      const source = readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
      const cards = extractCards(source);
      expect(cards, `${path} card count`).toHaveLength(expected.count);
      expect(sha256Hex(JSON.stringify(cards)), `${path} card hash`).toBe(expected.hash);
    }
  });
});
