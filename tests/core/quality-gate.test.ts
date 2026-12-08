import { describe, expect, it } from 'vitest';
import {
  qualityGateIssues,
  type QualityBaseline,
  type QualityFixtureReport,
  type QualityPoint,
  type QualityReport,
} from '../../src/core/quality.js';

function point(overrides: Partial<QualityPoint> = {}): QualityPoint {
  return {
    difficulty: 50,
    blankCount: 5,
    visibleAnswerRate: 0,
    duplicateAnswerRate: 0,
    headingBlankCount: 0,
    phraseBoundaryFailureCount: 0,
    keyFactRecall: 0.8,
    fillerRate: 0,
    exampleBlankCount: 0,
    mustNotBlankViolationCount: 0,
    ordinaryProseBlankCount: 0,
    ...overrides,
  };
}

function fixtureReport(points: QualityPoint[]): QualityFixtureReport {
  return {
    id: 'fixture',
    title: 'Fixture',
    subject: 'test',
    points,
    monotonicityViolations: 0,
    maxBlankCount: Math.max(...points.map((entry) => entry.blankCount)),
    cardCount: 4,
    mustNotCardViolationCount: 0,
    cardPrecision: 1,
  };
}

function report(points: QualityPoint[]): QualityReport {
  return {
    algorithmVersion: 'test-version',
    fixtures: [fixtureReport(points)],
    totals: {
      fixtureCount: 1,
      keyFactCount: 1,
      keyFactsBlanked: 1,
      keyFactRecall: 1,
      zeroTargetViolations: 0,
      monotonicFixtures: 1,
      cardCount: 4,
      mustNotCardViolationCount: 0,
      cardPrecision: 1,
    },
  };
}

function baseline(points: QualityPoint[]): QualityBaseline {
  return {
    version: 1,
    algorithmVersion: 'test-version',
    fixtures: [fixtureReport(points)],
  };
}

describe('ENG-1 quality gate', () => {
  it('passes when the report matches the baseline', () => {
    expect(qualityGateIssues(report([point()]), baseline([point()]))).toEqual([]);
  });

  it('fails when a blank leaves its answer visible', () => {
    const issues = qualityGateIssues(
      report([point({ visibleAnswerRate: 0.2 })]),
      baseline([point()]),
    );
    expect(issues.map((issue) => issue.metric)).toContain('visibleAnswerRate');
  });

  it('fails when key-fact recall drops beyond tolerance', () => {
    const issues = qualityGateIssues(
      report([point({ keyFactRecall: 0.7 })]),
      baseline([point({ keyFactRecall: 0.8 })]),
    );
    expect(issues.map((issue) => issue.metric)).toContain('keyFactRecall');
    expect(issues[0]?.message).toMatch(/key-fact recall/);
  });

  it('fails when ordinary prose gains a blank', () => {
    const issues = qualityGateIssues(
      report([point({ ordinaryProseBlankCount: 1 })]),
      baseline([point({ ordinaryProseBlankCount: 0 })]),
    );
    expect(issues.map((issue) => issue.metric)).toContain('ordinaryProseBlankCount');
  });

  it('fails when the blank count collapses below the floor', () => {
    const issues = qualityGateIssues(
      report([point({ blankCount: 2 })]),
      baseline([point({ blankCount: 5 })]),
    );
    expect(issues.map((issue) => issue.metric)).toContain('blankCount');
  });

  it('fails when the baseline was recorded for another engine version', () => {
    const stale = { ...baseline([point()]), algorithmVersion: 'older-engine' };
    const issues = qualityGateIssues(report([point()]), stale);
    expect(issues.map((issue) => issue.metric)).toContain('algorithmVersion');
  });

  it('fails when a fixture loses monotonicity', () => {
    const changed = fixtureReport([point()]);
    changed.monotonicityViolations = 1;
    const issues = qualityGateIssues(
      { ...report([point()]), fixtures: [changed] },
      baseline([point()]),
    );
    expect(issues.map((issue) => issue.metric)).toContain('monotonicityViolations');
  });

  it('fails when a labelled must-not-card span yields a card', () => {
    const live = report([point()]);
    const changed = live.fixtures[0] as QualityFixtureReport;
    changed.mustNotCardViolationCount = 1;
    changed.cardPrecision = 0.75;
    const issues = qualityGateIssues(live, baseline([point()]));
    expect(issues.map((issue) => issue.metric)).toContain('mustNotCardViolationCount');
    expect(issues[0]?.message).toMatch(/mustNotCard excerpt/);
  });
});
