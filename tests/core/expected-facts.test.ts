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

const FIXTURES_DIR = new URL('../quality/fixtures/', import.meta.url);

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
  const sidecar = JSON.parse(
    readFileSync(new URL(`${id}.json`, FIXTURES_DIR), 'utf8'),
  ) as Sidecar;
  return {
    id,
    title: sidecar.title,
    subject: sidecar.subject,
    sourceMarkdown: readFileSync(new URL(`${id}.md`, FIXTURES_DIR), 'utf8'),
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
      defaultBlankCount: 60,
      defaultAnswerHits: 60,
      defaultAnswerFalsePositiveCount: 0,
      defaultAnswerPrecision: 1,
      defaultAnswerRecall: 1,
      defaultFactRecall: 1,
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

  it('pins live key-fact recall at 123/138 and keeps the baseline there', () => {
    const report = buildQualityReport(FIXTURES.map(loadFixture));
    expect({
      blanked: report.totals.keyFactsBlanked,
      total: report.totals.keyFactCount,
    }).toEqual({ blanked: 123, total: 138 });

    const baseline = JSON.parse(
      readFileSync(new URL('../quality/baseline.json', import.meta.url), 'utf8'),
    ) as {
      fixtures: Array<{
        id: string;
        points: Array<{ difficulty: number; keyFactRecall: number }>;
      }>;
    };
    let blanked = 0;
    let total = 0;
    for (const fixture of baseline.fixtures) {
      const sidecar = JSON.parse(
        readFileSync(new URL(`${fixture.id}.json`, FIXTURES_DIR), 'utf8'),
      ) as Sidecar;
      for (const point of fixture.points) {
        if (point.difficulty < 50) continue;
        total += sidecar.keyFacts.length;
        blanked += Math.round(point.keyFactRecall * sidecar.keyFacts.length);
      }
    }
    expect({ blanked, total }).toEqual({
      blanked: report.totals.keyFactsBlanked,
      total: report.totals.keyFactCount,
    });
  });

  it('excludes labelled ordinary prose from expected-answer false positives', () => {
    const report = evaluateQualityFixture(loadFixture('french-revolution'));
    const point = report.points.find((entry) => entry.difficulty === 50);
    const expected = report.expectedFacts?.points.find((entry) => entry.difficulty === 50);
    // Narrative eligibility removes the anecdote blanks (`Paris`,
    // `short timeline` at d75/d100, `lecture`, `portraits`, `discussion`),
    // so the labelled ordinary-prose count is zero and every definition
    // still has an answer.
    expect(point?.ordinaryProseBlankCount).toBe(0);
    // All four definitions and the `Estates-General` cue now have answers,
    // as do the copula complements `representative assembly`, `three
    // estates`, `revolutionary tribunals` and `mass executions`.
    // `symbol of royal authority` is trimmed at Demanding by the ENG-7
    // level share and returns at Expert; fact recall stays complete via
    // the Storming cue in the same answer.
    expect(expected?.answerHits).toBe(9);
    expect(expected?.answerFalsePositiveCount).toBe(0);
    expect(expected?.answerPrecision).toBe(1);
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
