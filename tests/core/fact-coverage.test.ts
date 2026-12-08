import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractCards } from '../../src/core/facts.js';

type Sidecar = {
  keyFacts: string[];
  mustNotBlank: string[];
  ordinaryProse: string[];
};

const FIXTURES = [
  'acid-base',
  'binary-search',
  'cell-energy',
  'derivatives',
  'french-revolution',
  'neural-synapse',
  'spanish-preterite',
  'thermodynamics',
] as const;

function fixture(id: (typeof FIXTURES)[number]): { source: string; sidecar: Sidecar } {
  const dir = new URL('../quality/fixtures/', import.meta.url);
  return {
    source: readFileSync(new URL(`${id}.md`, dir), 'utf8'),
    sidecar: JSON.parse(readFileSync(new URL(`${id}.json`, dir), 'utf8')) as Sidecar,
  };
}

describe('card coverage on the ENG-1 fixtures', () => {
  it('builds cards from every fixture and covers at least 90% of their key facts', () => {
    let total = 0;
    let covered = 0;
    for (const id of FIXTURES) {
      const { source, sidecar } = fixture(id);
      const cards = extractCards(source);
      expect(cards.length, `${id} should produce at least one card`).toBeGreaterThan(0);
      const haystack = cards.map((card) => `${card.term}\n${card.definition}`).join('\n').toLowerCase();
      for (const fact of sidecar.keyFacts) {
        total += 1;
        if (haystack.includes(fact.toLowerCase())) covered += 1;
      }
    }
    expect(covered / total).toBeGreaterThanOrEqual(0.9);
  });

  it('never builds a card from an example or ordinary-prose span', () => {
    for (const id of FIXTURES) {
      const { source, sidecar } = fixture(id);
      const forbidden = [...sidecar.mustNotBlank, ...sidecar.ordinaryProse];
      for (const card of extractCards(source)) {
        expect(forbidden.some((text) => text.includes(card.context)), `${id}: ${card.context}`).toBe(
          false,
        );
      }
    }
  });
});
