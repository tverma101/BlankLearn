import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evaluateQualityFixture, type QualityFixture } from '../../src/core/quality.js';

type Sidecar = {
  title: string;
  subject: string;
  keyFacts: string[];
  mustNotBlank: string[];
  mustNotCard: string[];
  ordinaryProse?: string[];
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

function loadFixture(id: (typeof FIXTURES)[number]): QualityFixture {
  const dir = new URL('../quality/fixtures/', import.meta.url);
  const sidecar = JSON.parse(
    readFileSync(new URL(`${id}.json`, dir), 'utf8'),
  ) as Sidecar;
  return {
    id,
    title: sidecar.title,
    subject: sidecar.subject,
    sourceMarkdown: readFileSync(new URL(`${id}.md`, dir), 'utf8'),
    keyFacts: sidecar.keyFacts,
    mustNotBlank: sidecar.mustNotBlank,
    mustNotCard: sidecar.mustNotCard,
    ordinaryProse: sidecar.ordinaryProse,
  };
}

describe('card precision on the ENG-1 fixtures', () => {
  it('measures card precision against every labelled mustNotCard excerpt', () => {
    let cards = 0;
    let violations = 0;
    for (const id of FIXTURES) {
      const report = evaluateQualityFixture(loadFixture(id));
      expect(report.cardCount, `${id} should produce cards`).toBeGreaterThan(0);
      expect(
        report.mustNotCardViolationCount,
        `${id} produced a card from a mustNotCard excerpt`,
      ).toBe(0);
      expect(report.cardPrecision, id).toBe(1);
      cards += report.cardCount;
      violations += report.mustNotCardViolationCount;
    }
    // Hand-checked baseline: every fixture currently yields four definition
    // cards, and none comes from an example, protected span, or narrative line.
    expect(cards).toBe(32);
    expect(violations).toBe(0);
  });

  it('counts a card whose answer sits inside a labelled mustNotCard span', () => {
    const source = 'Glycolysis splits glucose into two pyruvate molecules.';
    const report = evaluateQualityFixture({
      id: 'card-precision-probe',
      title: 'Card precision probe',
      subject: 'test',
      sourceMarkdown: source,
      keyFacts: ['Glycolysis'],
      mustNotBlank: [],
      // Ordinary prose is allowed to be quizzed, so the parser grounds this
      // label; the card still has to be counted as a precision miss.
      mustNotCard: [source],
      ordinaryProse: [source],
    });
    expect(report.cardCount).toBe(1);
    expect(report.mustNotCardViolationCount).toBe(1);
    expect(report.cardPrecision).toBe(0);
  });
});
