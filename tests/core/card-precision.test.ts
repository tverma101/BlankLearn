import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractCards } from '../../src/core/facts.js';
import {
  buildQualityReport,
  evaluateQualityFixture,
  qualityGateIssues,
  type QualityBaseline,
  type QualityFixture,
} from '../../src/core/quality.js';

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

function loadFixtureFrom(dir: URL, id: string): QualityFixture {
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

function loadFixture(id: (typeof FIXTURES)[number]): QualityFixture {
  return loadFixtureFrom(new URL('../quality/fixtures/', import.meta.url), id);
}

const ADVERSARIAL_FIXTURES = ['worked-examples'] as const;

function loadAdversarialFixture(
  id: (typeof ADVERSARIAL_FIXTURES)[number],
): QualityFixture {
  return loadFixtureFrom(new URL('../quality/adversarial/', import.meta.url), id);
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

describe('adversarial card precision', () => {
  it('keeps card-shaped example, table, caption, code and footnote content out of cards', () => {
    let cards = 0;
    for (const id of ADVERSARIAL_FIXTURES) {
      const fixture = loadAdversarialFixture(id);
      const report = evaluateQualityFixture(fixture);
      expect(extractCards(fixture.sourceMarkdown).map((card) => card.term), id).toEqual([
        'Glycolysis',
        'ATP synthase',
        'Fermentation',
        'Golgi apparatus',
      ]);
      expect(report.cardCount, id).toBe(4);
      expect(report.mustNotCardViolationCount, id).toBe(0);
      expect(report.cardPrecision, id).toBe(1);
      for (const point of report.points) {
        expect(point.exampleBlankCount, `${id}@${point.difficulty}`).toBe(0);
        expect(point.mustNotBlankViolationCount, `${id}@${point.difficulty}`).toBe(0);
      }
      cards += report.cardCount;
    }
    // Eight baseline fixtures (32 cards) plus the adversarial guide (4 cards).
    expect(cards + 32).toBe(36);
  });

  it('fails the gate when the worked example is treated as ordinary prose', () => {
    const fixture = loadAdversarialFixture('worked-examples');
    const naive = fixture.sourceMarkdown.replace(
      '## Worked example: card-shaped content',
      '## Notes',
    );
    // Removing the boundaries really does expose card-shaped content: the
    // bold term becomes a cloze card, and the Example table column becomes a
    // two-column definition table. These are the spans the labels defend.
    const boldWithoutExampleMarker = naive.replace('For example, the enzyme', 'The enzyme');
    expect(extractCards(boldWithoutExampleMarker).map((card) => card.term)).toEqual(
      expect.arrayContaining(['hexokinase', 'Phosphofructokinase']),
    );
    const tableWithoutExampleColumn = fixture.sourceMarkdown.replace(
      '| Step | Example |',
      '| Step | Note |',
    );
    expect(extractCards(tableWithoutExampleColumn).map((card) => card.term)).toEqual(
      expect.arrayContaining(['Hexokinase', 'Phosphofructokinase']),
    );
    // Ground the labels as ordinary prose to simulate an extractor that no
    // longer recognizes the example boundary. The real gate must then fail.
    const naiveFixture: QualityFixture = {
      ...fixture,
      id: 'worked-examples-naive',
      sourceMarkdown: naive,
      ordinaryProse: fixture.mustNotCard,
    };
    const report = buildQualityReport([naiveFixture]);
    const live = report.fixtures[0];
    expect(live?.mustNotCardViolationCount).toBeGreaterThan(0);
    const baseline: QualityBaseline = {
      version: 1,
      algorithmVersion: report.algorithmVersion,
      fixtures: report.fixtures,
    };
    expect(qualityGateIssues(report, baseline).map((issue) => issue.metric)).toContain(
      'mustNotCardViolationCount',
    );
  });
});
