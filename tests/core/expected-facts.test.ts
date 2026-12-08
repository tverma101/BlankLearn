import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildQualityReport,
  evaluateQualityFixture,
  qualityGateIssues,
  type QualityBaseline,
  type QualityFixture,
} from '../../src/core/quality.js';
import { extractCardFacts, extractCards, extractFactTermRanges } from '../../src/core/facts.js';
import { parseMarkdownDocument } from '../../src/core/markdown.js';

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

type Sidecar = {
  title: string;
  subject: string;
  keyFacts: string[];
  expectedFacts: QualityFixture['expectedFacts'];
  mustNotBlank: string[];
  mustNotCard: string[];
  ordinaryProse?: string[];
};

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
    expectedFacts: sidecar.expectedFacts,
    mustNotBlank: sidecar.mustNotBlank,
    mustNotCard: sidecar.mustNotCard,
    ordinaryProse: sidecar.ordinaryProse,
  };
}

function baselineFor(report: ReturnType<typeof buildQualityReport>): QualityBaseline {
  return {
    version: 1,
    algorithmVersion: report.algorithmVersion,
    fixtures: report.fixtures,
  };
}

describe('expected-fact gate', () => {
  it('covers every fixture and pins the measured baseline metrics', () => {
    const fixtures = FIXTURES.map(loadFixture);
    const report = buildQualityReport(fixtures);
    const expected = report.totals.expectedFacts;

    expect(expected).toBeDefined();
    expect(expected).toMatchObject({
      labeledFixtureCount: 8,
      factCount: 32,
      cardCount: 32,
      cueMatchedCount: 32,
      cueMatchedCardCount: 32,
      cueFalsePositiveCount: 0,
      cuePrecision: 1,
      cueRecall: 1,
      defaultDifficulty: 50,
      defaultBlankCount: 54,
      defaultAnswerHits: 52,
      defaultAnswerFalsePositiveCount: 2,
      defaultAnswerPrecision: 0.963,
      defaultAnswerRecall: 0.875,
      defaultFactRecall: 0.875,
    });

    for (const fixture of report.fixtures) {
      const facts = fixture.expectedFacts;
      expect(facts, fixture.id).toBeDefined();
      expect(facts?.factCount, fixture.id).toBe(4);
      expect(facts?.cueMatchedCount, fixture.id).toBe(4);
      expect(facts?.cuePrecision, fixture.id).toBe(1);
      expect(facts?.cueRecall, fixture.id).toBe(1);
      expect(facts?.cueFalsePositiveCount, fixture.id).toBe(0);
      expect(facts?.points, fixture.id).toHaveLength(5);
    }

    expect(qualityGateIssues(report, baselineFor(report))).toEqual([]);
  });

  it('fails the gate when an expected cue/answer pair is broken', () => {
    const fixtures = FIXTURES.map(loadFixture);
    const good = buildQualityReport(fixtures);
    const baseline = baselineFor(good);
    const broken = fixtures.map((fixture, fixtureIndex) => {
      if (fixtureIndex !== 0) return fixture;
      const facts = fixture.expectedFacts ?? [];
      return {
        ...fixture,
        expectedFacts: facts.map((fact, factIndex) =>
          factIndex === 0 ? { ...fact, answer: 'proton' } : fact,
        ),
      };
    });

    const issues = qualityGateIssues(buildQualityReport(broken), baseline);
    expect(issues.map((issue) => issue.metric)).toContain('expectedCueRecall');
    expect(issues.map((issue) => issue.metric)).toContain('expectedCuePrecision');
  });

  it('fails the gate when expected-answer precision drops', () => {
    const report = buildQualityReport(FIXTURES.map(loadFixture));
    const changed = structuredClone(report);
    const first = changed.fixtures[0];
    const point = first?.expectedFacts?.points.find((entry) => entry.difficulty === 50);
    expect(point).toBeDefined();
    if (point) point.answerPrecision = 0.1;
    const issues = qualityGateIssues(changed, baselineFor(report));
    expect(issues.map((issue) => issue.metric)).toContain('expectedAnswerPrecision');
  });

  it('fails when a non-fact blank appears where the baseline had none', () => {
    const report = buildQualityReport(FIXTURES.map(loadFixture));
    const changed = structuredClone(report);
    const first = changed.fixtures[0];
    const point = first?.expectedFacts?.points.find((entry) => entry.difficulty === 0);
    expect(point).toBeDefined();
    if (point) point.answerFalsePositiveCount += 1;
    const issues = qualityGateIssues(changed, baselineFor(report));
    expect(issues.map((issue) => issue.metric)).toContain('expectedAnswerFalsePositiveCount');
  });

  it('rejects an expected fact whose sentence cannot anchor its cue and answer', () => {
    const fixture = loadFixture('acid-base');
    const facts = fixture.expectedFacts ?? [];
    expect(() =>
      evaluateQualityFixture({
        ...fixture,
        expectedFacts: [{ ...(facts[0] as NonNullable<typeof facts[0]>), sentence: 'Not in the source.' }],
      }),
    ).toThrow(/expectedFacts\.sentence/);
  });

  it('repeats the measured report byte-identically', () => {
    const fixtures = FIXTURES.map(loadFixture);
    expect(JSON.stringify(buildQualityReport(fixtures))).toBe(
      JSON.stringify(buildQualityReport(fixtures)),
    );
  });

  it('one extraction pass returns the same cards and ranges as the public helpers', () => {
    const fixture = loadFixture('cell-energy');
    const parsed = parseMarkdownDocument(fixture.sourceMarkdown);
    const together = extractCardFacts(fixture.sourceMarkdown, parsed);
    expect(together.cards).toEqual(extractCards(fixture.sourceMarkdown));
    expect(together.termRanges).toEqual(extractFactTermRanges(parsed));
  });
});
