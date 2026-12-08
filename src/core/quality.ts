import { ALGORITHM_VERSION } from './constants.js';
import { extractCards, extractFactTermRanges } from './facts.js';
import { generateCloze } from './generate.js';
import { createAnswerVisibility } from './leaks.js';
import { parseMarkdownDocument } from './markdown.js';
import { normalizeAnswer } from './normalize.js';
import { buildRangeIndex } from './ranges.js';
import { isBareFunctionWordSurface } from './term-proof.js';
import type { SourceRange } from './types.js';

/**
 * ENG-1: a deterministic quality benchmark for automatic cloze selection.
 *
 * This module is deliberately pure: it reads fixtures, calls the same public
 * `generateCloze` entry point learners use, and reports numbers. It never
 * writes files, reads the clock, uses randomness or calls a model. The CLI in
 * `src/cli/quality.ts` owns I/O and baseline persistence.
 *
 * The metrics are product-specific on purpose. A cloze exercise is useful when
 * it hides the fact a tutor would ask about, leaves examples alone, does not
 * over-quiz ordinary prose, and never leaves the answer readable elsewhere.
 * The labels follow established question-generation evaluation vocabulary
 * where it fits: key-fact recall is coverage, duplicate answers are redundancy,
 * and visible answers are answerability/leakage. See
 * `docs/QUALITY_BENCHMARK.md`.
 */

export const QUALITY_DIFFICULTIES = [0, 25, 50, 75, 100] as const;
export type QualityDifficulty = (typeof QUALITY_DIFFICULTIES)[number];

export type QualityFixture = {
  id: string;
  title: string;
  subject: string;
  sourceMarkdown: string;
  /** Facts a tutor would test; each must occur verbatim in the source. */
  keyFacts: readonly string[];
  /** Excerpts that must never contain a blank (examples, code, math). */
  mustNotBlank: readonly string[];
  /** Excerpts that must never yield a study card (examples, code, math, filler). */
  mustNotCard: readonly string[];
  /** Narrative sentences tracked separately; the gate stops new blanks here. */
  ordinaryProse?: readonly string[];
};

export type QualityPoint = {
  difficulty: QualityDifficulty;
  blankCount: number;
  visibleAnswerRate: number;
  duplicateAnswerRate: number;
  headingBlankCount: number;
  phraseBoundaryFailureCount: number;
  keyFactRecall: number;
  fillerRate: number;
  exampleBlankCount: number;
  mustNotBlankViolationCount: number;
  /** Ordinary narrative is allowed to contain content words; keep this from growing. */
  ordinaryProseBlankCount: number;
};

export type QualityFixtureReport = {
  id: string;
  title: string;
  subject: string;
  points: QualityPoint[];
  /** Decreases, or plateaus before the fixture's maximum blank count. */
  monotonicityViolations: number;
  maxBlankCount: number;
  /** Cards the fixture yields, independent of difficulty. */
  cardCount: number;
  /** Cards whose answer span overlaps a sidecar mustNotCard excerpt. */
  mustNotCardViolationCount: number;
  /** Share of cards that do not come from a mustNotCard excerpt. */
  cardPrecision: number;
};

export type QualityReport = {
  algorithmVersion: string;
  fixtures: QualityFixtureReport[];
  totals: {
    fixtureCount: number;
    keyFactCount: number;
    keyFactsBlanked: number;
    keyFactRecall: number;
    zeroTargetViolations: number;
    monotonicFixtures: number;
    cardCount: number;
    mustNotCardViolationCount: number;
    cardPrecision: number;
  };
};

export type QualityBaseline = {
  version: 1;
  algorithmVersion: string;
  fixtures: QualityFixtureReport[];
};

export type QualityGateOptions = {
  /** Allowed absolute drop in key-fact recall at difficulty >= 50. */
  recallTolerance?: number;
  /** Allowed share of a baseline blank count that may disappear. */
  blankCountDropRatio?: number;
};

export type QualityGateIssue = {
  fixtureId: string;
  difficulty: number | null;
  metric: string;
  baseline: number | null;
  actual: number | null;
  message: string;
};

/**
 * Closed, deliberately small list of generic words that are never useful
 * cloze answers on their own, even when a sentence makes them look like the
 * subject of a definition. This mirrors the product's existing "generic
 * filler" rule rather than adding a new heuristic.
 */
const FILLER_TERMS = new Set([
  'mean',
  'means',
  'meant',
  'process',
  'processes',
  'thing',
  'things',
  'stuff',
  'system',
  'systems',
  'release',
  'released',
]);

/**
 * A phrase answer must end on a content head, not on a function word or a
 * bare predicate. This is a conservative closed check: it only rejects a
 * trailing word that is already a function word, or one of a small set of
 * predicate forms that cannot close a noun phrase.
 */
const TRAILING_PREDICATE_WORDS = new Set([
  'become',
  'becomes',
  'call',
  'called',
  'cause',
  'causes',
  'contain',
  'contains',
  'describe',
  'describes',
  'determine',
  'determines',
  'form',
  'forms',
  'give',
  'gives',
  'include',
  'includes',
  'known',
  'make',
  'makes',
  'mean',
  'means',
  'measure',
  'measures',
  'move',
  'moves',
  'produce',
  'produces',
  'pump',
  'pumps',
  'release',
  'released',
  'require',
  'requires',
  'show',
  'shows',
  'split',
  'splits',
  'use',
  'used',
  'uses',
]);

const ZERO_TARGET_METRICS = [
  'visibleAnswerRate',
  'duplicateAnswerRate',
  'headingBlankCount',
  'phraseBoundaryFailureCount',
  'fillerRate',
  'exampleBlankCount',
  'mustNotBlankViolationCount',
] as const;

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function rate(part: number, whole: number): number {
  return whole === 0 ? 0 : round4(part / whole);
}

/** Strip Markdown emphasis wrappers so metrics compare the rendered answer. */
function cleanSurface(source: string, range: SourceRange): string {
  return source
    .slice(range.start, range.end)
    .replace(/^[*_~`]+/u, '')
    .replace(/[*_~`]+$/u, '')
    .trim();
}

function exactOccurrences(
  fixtureId: string,
  source: string,
  phrases: readonly string[],
  field: string,
): SourceRange[] {
  const ranges: SourceRange[] = [];
  for (const raw of phrases) {
    const phrase = raw.trim();
    if (phrase.length === 0) {
      throw new Error(`quality fixture ${fixtureId}: empty ${field} phrase`);
    }
    let from = 0;
    let found = false;
    while (from <= source.length - phrase.length) {
      const start = source.indexOf(phrase, from);
      if (start < 0) break;
      found = true;
      ranges.push({ start, end: start + phrase.length });
      from = start + 1;
    }
    if (!found) {
      throw new Error(
        `quality fixture ${fixtureId}: ${field} phrase not found: ${JSON.stringify(phrase)}`,
      );
    }
  }
  return ranges;
}

function validateKeyFacts(fixtureId: string, source: string, keyFacts: readonly string[]): void {
  if (keyFacts.length === 0) {
    throw new Error(`quality fixture ${fixtureId}: at least one key fact is required`);
  }
  const haystack = source.toLowerCase();
  for (const raw of keyFacts) {
    const fact = raw.trim();
    if (fact.length === 0) {
      throw new Error(`quality fixture ${fixtureId}: empty key fact`);
    }
    if (!haystack.includes(fact.toLowerCase())) {
      throw new Error(
        `quality fixture ${fixtureId}: key fact not found in source: ${JSON.stringify(fact)}`,
      );
    }
  }
}

function isPhraseBoundaryFailure(surface: string): boolean {
  const words = surface.trim().split(/\s+/u).filter(Boolean);
  if (words.length < 2) return false;
  const last = words[words.length - 1] as string;
  if (isBareFunctionWordSurface(last)) return true;
  const normalized = last.toLowerCase().replace(/[^\p{L}]/gu, '');
  return TRAILING_PREDICATE_WORDS.has(normalized);
}

function evaluatePoint(args: {
  fixture: QualityFixture;
  difficulty: QualityDifficulty;
  headingIndex: ReturnType<typeof buildRangeIndex>;
  illustrativeIndex: ReturnType<typeof buildRangeIndex>;
  mustNotBlankIndex: ReturnType<typeof buildRangeIndex>;
  ordinaryProseIndex: ReturnType<typeof buildRangeIndex>;
  keyFactKeys: readonly string[];
}): QualityPoint {
  const { fixture, difficulty } = args;
  const source = fixture.sourceMarkdown;
  const response = generateCloze({ sourceMarkdown: source, difficulty });
  const surfaces = response.blanks.map((blank) => cleanSurface(source, blank.range));
  const keys = surfaces.map((surface) => normalizeAnswer(surface));
  const visibility = createAnswerVisibility(source);
  const leaked = visibility.leakedKeys(
    response.blanks.map((blank, index) => ({
      key: keys[index] as string,
      surface: surfaces[index] as string,
      range: blank.range,
    })),
  );

  let visibleAnswers = 0;
  let headingBlanks = 0;
  let phraseBoundaryFailures = 0;
  let fillerBlanks = 0;
  let exampleBlanks = 0;
  let mustNotBlankViolations = 0;
  let ordinaryProseBlanks = 0;

  for (let index = 0; index < response.blanks.length; index += 1) {
    const blank = response.blanks[index];
    const surface = surfaces[index] as string;
    const key = keys[index] as string;
    if (blank === undefined) continue;
    if (leaked.has(key)) visibleAnswers += 1;
    if (args.headingIndex.overlaps(blank.range.start, blank.range.end)) headingBlanks += 1;
    if (isPhraseBoundaryFailure(surface)) phraseBoundaryFailures += 1;
    if (FILLER_TERMS.has(key)) fillerBlanks += 1;
    if (args.illustrativeIndex.overlaps(blank.range.start, blank.range.end)) exampleBlanks += 1;
    if (args.mustNotBlankIndex.overlaps(blank.range.start, blank.range.end)) {
      mustNotBlankViolations += 1;
    }
    if (args.ordinaryProseIndex.overlaps(blank.range.start, blank.range.end)) {
      ordinaryProseBlanks += 1;
    }
  }

  const uniqueKeys = new Set(keys);
  const keyFactsBlanked = args.keyFactKeys.filter((key) => uniqueKeys.has(key)).length;
  const total = response.blanks.length;

  return {
    difficulty,
    blankCount: total,
    visibleAnswerRate: rate(visibleAnswers, total),
    duplicateAnswerRate: rate(total - uniqueKeys.size, total),
    headingBlankCount: headingBlanks,
    phraseBoundaryFailureCount: phraseBoundaryFailures,
    keyFactRecall: rate(keyFactsBlanked, args.keyFactKeys.length),
    fillerRate: rate(fillerBlanks, total),
    exampleBlankCount: exampleBlanks,
    mustNotBlankViolationCount: mustNotBlankViolations,
    ordinaryProseBlankCount: ordinaryProseBlanks,
  };
}

function evaluateCards(args: {
  fixture: QualityFixture;
  parsed: ReturnType<typeof parseMarkdownDocument>;
  ordinaryProseIndex: ReturnType<typeof buildRangeIndex>;
}): Pick<
  QualityFixtureReport,
  'cardCount' | 'mustNotCardViolationCount' | 'cardPrecision'
> {
  const source = args.fixture.sourceMarkdown;
  const labels = exactOccurrences(
    args.fixture.id,
    source,
    args.fixture.mustNotCard,
    'mustNotCard',
  );
  const labelIndex = buildRangeIndex(labels);
  const illustrativeIndex = buildRangeIndex(
    args.parsed.illustrativeSpans.map((span) => span.range),
  );
  const protectedIndex = buildRangeIndex(
    args.parsed.protectedSpans.map((span) => span.range),
  );

  // A mustNotCard label must name content the parser already classifies as an
  // example, protected markup, or ordinary prose. This keeps the label set
  // grounded in the engine's own span model rather than a second, drifting
  // notion of what counts as an example.
  for (const range of labels) {
    const grounded =
      illustrativeIndex.overlaps(range.start, range.end) ||
      protectedIndex.overlaps(range.start, range.end) ||
      args.ordinaryProseIndex.overlaps(range.start, range.end);
    if (!grounded) {
      throw new Error(
        `quality fixture ${args.fixture.id}: mustNotCard excerpt is not an illustrative, ` +
          `protected, or ordinaryProse span: ${JSON.stringify(
            source.slice(range.start, range.end),
          )}`,
      );
    }
  }

  const cards = extractCards(source);
  const termRanges = extractFactTermRanges(args.parsed);
  if (cards.length !== termRanges.length) {
    throw new Error(
      `quality fixture ${args.fixture.id}: ${cards.length} cards but ` +
        `${termRanges.length} term ranges`,
    );
  }

  let violations = 0;
  for (const range of termRanges) {
    if (labelIndex.overlaps(range.start, range.end)) violations += 1;
  }

  return {
    cardCount: cards.length,
    mustNotCardViolationCount: violations,
    cardPrecision: rate(cards.length - violations, cards.length),
  };
}

export function evaluateQualityFixture(fixture: QualityFixture): QualityFixtureReport {
  validateKeyFacts(fixture.id, fixture.sourceMarkdown, fixture.keyFacts);
  const parsed = parseMarkdownDocument(fixture.sourceMarkdown);
  const headingIndex = buildRangeIndex(
    parsed.blocks.filter((block) => block.type === 'heading').map((block) => block.range),
  );
  const illustrativeIndex = buildRangeIndex(
    parsed.illustrativeSpans.map((span) => span.range),
  );
  const mustNotBlankIndex = buildRangeIndex(
    exactOccurrences(fixture.id, fixture.sourceMarkdown, fixture.mustNotBlank, 'mustNotBlank'),
  );
  const ordinaryProseIndex = buildRangeIndex(
    exactOccurrences(
      fixture.id,
      fixture.sourceMarkdown,
      fixture.ordinaryProse ?? [],
      'ordinaryProse',
    ),
  );
  const cardReport = evaluateCards({ fixture, parsed, ordinaryProseIndex });
  const keyFactKeys = fixture.keyFacts.map((fact) => normalizeAnswer(fact.trim()));

  const points = QUALITY_DIFFICULTIES.map((difficulty) =>
    evaluatePoint({
      fixture,
      difficulty,
      headingIndex,
      illustrativeIndex,
      mustNotBlankIndex,
      ordinaryProseIndex,
      keyFactKeys,
    }),
  );

  const counts = points.map((point) => point.blankCount);
  const maxBlankCount = Math.max(...counts);
  let monotonicityViolations = 0;
  let sawBlank = false;
  for (let index = 1; index < counts.length; index += 1) {
    const previous = counts[index - 1] as number;
    const current = counts[index] as number;
    if (previous > 0) sawBlank = true;
    // A zero blank count at the easiest settings means no candidate cleared
    // the score floor yet; that is not a curve regression. Once blanks start,
    // they must keep rising until the fixture's safe pool is exhausted.
    if (current < previous || (sawBlank && current === previous && current < maxBlankCount)) {
      monotonicityViolations += 1;
    }
  }

  return {
    id: fixture.id,
    title: fixture.title,
    subject: fixture.subject,
    points,
    monotonicityViolations,
    maxBlankCount,
    ...cardReport,
  };
}

export function buildQualityReport(fixtures: readonly QualityFixture[]): QualityReport {
  if (fixtures.length === 0) {
    throw new Error('quality benchmark requires at least one fixture');
  }
  const reports = fixtures.map(evaluateQualityFixture);
  let keyFactCount = 0;
  let keyFactsBlanked = 0;
  let zeroTargetViolations = 0;
  let monotonicFixtures = 0;
  let cardCount = 0;
  let mustNotCardViolationCount = 0;

  for (const report of reports) {
    if (report.monotonicityViolations === 0) monotonicFixtures += 1;
    cardCount += report.cardCount;
    mustNotCardViolationCount += report.mustNotCardViolationCount;
    for (const point of report.points) {
      for (const metric of ZERO_TARGET_METRICS) {
        if (point[metric] !== 0) zeroTargetViolations += 1;
      }
      if (point.difficulty >= 50) {
        const factCount = fixtures.find((fixture) => fixture.id === report.id)?.keyFacts.length ?? 0;
        keyFactCount += factCount;
        keyFactsBlanked += Math.round(point.keyFactRecall * factCount);
      }
    }
  }

  return {
    algorithmVersion: ALGORITHM_VERSION,
    fixtures: reports,
    totals: {
      fixtureCount: reports.length,
      keyFactCount,
      keyFactsBlanked,
      keyFactRecall: rate(keyFactsBlanked, keyFactCount),
      zeroTargetViolations,
      monotonicFixtures,
      cardCount,
      mustNotCardViolationCount,
      cardPrecision: rate(cardCount - mustNotCardViolationCount, cardCount),
    },
  };
}

function baselineFixtureMap(baseline: QualityBaseline): Map<string, QualityFixtureReport> {
  return new Map(baseline.fixtures.map((fixture) => [fixture.id, fixture]));
}

function blankCountFloor(baseline: number, ratio: number): number {
  if (baseline === 0) return 0;
  return Math.max(1, Math.floor(baseline * (1 - ratio)));
}

export function qualityGateIssues(
  report: QualityReport,
  baseline: QualityBaseline,
  options: QualityGateOptions = {},
): QualityGateIssue[] {
  const recallTolerance = options.recallTolerance ?? 0.05;
  const blankCountDropRatio = options.blankCountDropRatio ?? 0.2;
  const issues: QualityGateIssue[] = [];

  if (baseline.version !== 1) {
    issues.push({
      fixtureId: '*',
      difficulty: null,
      metric: 'version',
      baseline: baseline.version,
      actual: 1,
      message: `unsupported quality baseline version ${String(baseline.version)}`,
    });
  }
  if (baseline.algorithmVersion !== report.algorithmVersion) {
    issues.push({
      fixtureId: '*',
      difficulty: null,
      metric: 'algorithmVersion',
      baseline: null,
      actual: null,
      message:
        `baseline was recorded for ${baseline.algorithmVersion}; current engine is ` +
        `${report.algorithmVersion}. Re-run npm run quality:update only after reviewing the deltas.`,
    });
  }

  const baselineById = baselineFixtureMap(baseline);
  const reportedIds = new Set<string>();
  for (const fixture of report.fixtures) {
    reportedIds.add(fixture.id);
    const expected = baselineById.get(fixture.id);
    if (!expected) {
      issues.push({
        fixtureId: fixture.id,
        difficulty: null,
        metric: 'fixture',
        baseline: null,
        actual: null,
        message: `fixture ${fixture.id} is missing from the baseline; run npm run quality:update`,
      });
      continue;
    }
    if (fixture.monotonicityViolations > expected.monotonicityViolations) {
      issues.push({
        fixtureId: fixture.id,
        difficulty: null,
        metric: 'monotonicityViolations',
        baseline: expected.monotonicityViolations,
        actual: fixture.monotonicityViolations,
        message:
          `blank counts are less monotonic than the baseline ` +
          `(${expected.monotonicityViolations} -> ${fixture.monotonicityViolations})`,
      });
    }
    if (fixture.mustNotCardViolationCount > 0) {
      issues.push({
        fixtureId: fixture.id,
        difficulty: null,
        metric: 'mustNotCardViolationCount',
        baseline: 0,
        actual: fixture.mustNotCardViolationCount,
        message:
          `${fixture.mustNotCardViolationCount} card(s) came from a mustNotCard excerpt ` +
          `(precision ${fixture.cardPrecision})`,
      });
    }
    const expectedByDifficulty = new Map(
      expected.points.map((point) => [point.difficulty, point]),
    );
    for (const point of fixture.points) {
      const expectedPoint = expectedByDifficulty.get(point.difficulty);
      if (!expectedPoint) {
        issues.push({
          fixtureId: fixture.id,
          difficulty: point.difficulty,
          metric: 'point',
          baseline: null,
          actual: null,
          message: `difficulty ${point.difficulty} is missing from the baseline`,
        });
        continue;
      }
      for (const metric of ZERO_TARGET_METRICS) {
        if (point[metric] !== 0) {
          issues.push({
            fixtureId: fixture.id,
            difficulty: point.difficulty,
            metric,
            baseline: 0,
            actual: point[metric],
            message: `${metric} must be zero at difficulty ${point.difficulty}`,
          });
        }
      }
      const floor = blankCountFloor(expectedPoint.blankCount, blankCountDropRatio);
      if (point.blankCount < floor) {
        issues.push({
          fixtureId: fixture.id,
          difficulty: point.difficulty,
          metric: 'blankCount',
          baseline: expectedPoint.blankCount,
          actual: point.blankCount,
          message:
            `blank count fell below the ${floor}-blank floor ` +
            `(baseline ${expectedPoint.blankCount}, actual ${point.blankCount})`,
        });
      }
      if (point.difficulty >= 50) {
        const recallFloor = round4(expectedPoint.keyFactRecall - recallTolerance);
        if (point.keyFactRecall < recallFloor) {
          issues.push({
            fixtureId: fixture.id,
            difficulty: point.difficulty,
            metric: 'keyFactRecall',
            baseline: expectedPoint.keyFactRecall,
            actual: point.keyFactRecall,
            message:
              `key-fact recall fell from ${expectedPoint.keyFactRecall} to ` +
              `${point.keyFactRecall} (tolerance ${recallTolerance})`,
          });
        }
      }
      if (point.ordinaryProseBlankCount > expectedPoint.ordinaryProseBlankCount) {
        issues.push({
          fixtureId: fixture.id,
          difficulty: point.difficulty,
          metric: 'ordinaryProseBlankCount',
          baseline: expectedPoint.ordinaryProseBlankCount,
          actual: point.ordinaryProseBlankCount,
          message:
            `ordinary prose gained a blank ` +
            `(baseline ${expectedPoint.ordinaryProseBlankCount}, actual ` +
            `${point.ordinaryProseBlankCount})`,
        });
      }
    }
  }

  for (const fixture of baseline.fixtures) {
    if (!reportedIds.has(fixture.id)) {
      issues.push({
        fixtureId: fixture.id,
        difficulty: null,
        metric: 'fixture',
        baseline: null,
        actual: null,
        message: `baseline fixture ${fixture.id} is no longer present`,
      });
    }
  }

  return issues;
}
