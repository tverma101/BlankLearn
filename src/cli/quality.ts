import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildQualityReport,
  qualityGateIssues,
  type QualityBaseline,
  type QualityFixture,
  type QualityPoint,
  type QualityReport,
} from '../core/quality.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const FIXTURES_DIR = join(ROOT, 'tests', 'quality', 'fixtures');
const BASELINE_PATH = join(ROOT, 'tests', 'quality', 'baseline.json');

type Sidecar = {
  title: string;
  subject: string;
  keyFacts: string[];
  mustNotBlank: string[];
  mustNotCard: string[];
  ordinaryProse?: string[];
};

function fail(message: string): never {
  throw new Error(message);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function readSidecar(id: string, path: string): Sidecar {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    fail(`quality fixture ${id}: cannot read sidecar ${path}: ${String(error)}`);
  }
  if (typeof parsed !== 'object' || parsed === null) {
    fail(`quality fixture ${id}: sidecar must be an object`);
  }
  const record = parsed as Record<string, unknown>;
  if (typeof record.title !== 'string' || record.title.trim() === '') {
    fail(`quality fixture ${id}: sidecar.title must be a non-empty string`);
  }
  if (typeof record.subject !== 'string' || record.subject.trim() === '') {
    fail(`quality fixture ${id}: sidecar.subject must be a non-empty string`);
  }
  if (!isStringArray(record.keyFacts) || record.keyFacts.length === 0) {
    fail(`quality fixture ${id}: sidecar.keyFacts must be a non-empty string array`);
  }
  if (!isStringArray(record.mustNotBlank)) {
    fail(`quality fixture ${id}: sidecar.mustNotBlank must be a string array`);
  }
  if (!isStringArray(record.mustNotCard) || record.mustNotCard.length === 0) {
    fail(`quality fixture ${id}: sidecar.mustNotCard must be a non-empty string array`);
  }
  if (record.ordinaryProse !== undefined && !isStringArray(record.ordinaryProse)) {
    fail(`quality fixture ${id}: sidecar.ordinaryProse must be a string array`);
  }
  return {
    title: record.title,
    subject: record.subject,
    keyFacts: record.keyFacts,
    mustNotBlank: record.mustNotBlank,
    mustNotCard: record.mustNotCard,
    ordinaryProse: record.ordinaryProse,
  };
}

function loadFixtures(): QualityFixture[] {
  if (!existsSync(FIXTURES_DIR)) {
    fail(`quality fixtures directory not found: ${FIXTURES_DIR}`);
  }
  const markdownFiles = readdirSync(FIXTURES_DIR)
    .filter((name) => name.endsWith('.md'))
    .sort();
  if (markdownFiles.length === 0) {
    fail(`no .md fixtures found in ${FIXTURES_DIR}`);
  }
  return markdownFiles.map((name) => {
    const id = basename(name, '.md');
    const sidecarPath = join(FIXTURES_DIR, `${id}.json`);
    if (!existsSync(sidecarPath)) {
      fail(`quality fixture ${id}: missing sidecar ${sidecarPath}`);
    }
    const sidecar = readSidecar(id, sidecarPath);
    return {
      id,
      title: sidecar.title,
      subject: sidecar.subject,
      sourceMarkdown: readFileSync(join(FIXTURES_DIR, name), 'utf8'),
      keyFacts: sidecar.keyFacts,
      mustNotBlank: sidecar.mustNotBlank,
      mustNotCard: sidecar.mustNotCard,
      ordinaryProse: sidecar.ordinaryProse,
    };
  });
}

function readBaseline(): QualityBaseline {
  if (!existsSync(BASELINE_PATH)) {
    fail(`quality baseline not found at ${BASELINE_PATH}; run npm run quality:update`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
  } catch (error) {
    fail(`cannot read quality baseline: ${String(error)}`);
  }
  if (typeof parsed !== 'object' || parsed === null) {
    fail('quality baseline must be an object');
  }
  const record = parsed as Partial<QualityBaseline>;
  if (record.version !== 1 || typeof record.algorithmVersion !== 'string') {
    fail('quality baseline has an unsupported version or missing algorithmVersion');
  }
  if (!Array.isArray(record.fixtures)) {
    fail('quality baseline is missing fixtures');
  }
  return record as QualityBaseline;
}

function formatRate(value: number): string {
  return value.toFixed(3);
}

function formatPoint(point: QualityPoint): string {
  return [
    String(point.difficulty).padStart(3),
    String(point.blankCount).padStart(6),
    formatRate(point.visibleAnswerRate).padStart(7),
    formatRate(point.duplicateAnswerRate).padStart(5),
    String(point.headingBlankCount).padStart(4),
    String(point.phraseBoundaryFailureCount).padStart(8),
    formatRate(point.keyFactRecall).padStart(6),
    formatRate(point.fillerRate).padStart(6),
    String(point.exampleBlankCount).padStart(7),
    String(point.mustNotBlankViolationCount).padStart(9),
    String(point.ordinaryProseBlankCount).padStart(12),
  ].join(' ');
}

function printReport(report: QualityReport): void {
  console.log(`ENG-1 quality benchmark (${report.algorithmVersion})`);
  console.log(
    [
      'fixture'.padEnd(20),
      '  d',
      'blanks',
      'visible',
      ' dup',
      'head',
      'boundary',
      'recall',
      'filler',
      'example',
      'mustNot',
      '    prose',
    ].join(' '),
  );
  for (const fixture of report.fixtures) {
    console.log(
      `${fixture.id.padEnd(20)} ${fixture.subject} — ${fixture.title}`,
    );
    for (const point of fixture.points) {
      console.log(`${''.padEnd(20)} ${formatPoint(point)}`);
    }
    console.log(
      `${''.padEnd(20)} monotonicity violations: ${fixture.monotonicityViolations}; ` +
        `max blanks: ${fixture.maxBlankCount}`,
    );
    console.log(
      `${''.padEnd(20)} card precision: ${formatRate(fixture.cardPrecision)} ` +
        `(${fixture.cardCount - fixture.mustNotCardViolationCount}/${fixture.cardCount} cards); ` +
        `must-not-card violations: ${fixture.mustNotCardViolationCount}`,
    );
  }
  const totals = report.totals;
  console.log('');
  console.log(
    `Key-fact recall at difficulty >= 50: ${totals.keyFactsBlanked}/${totals.keyFactCount} ` +
      `(${formatRate(totals.keyFactRecall)})`,
  );
  console.log(
    `Card precision: ${totals.cardCount - totals.mustNotCardViolationCount}/` +
      `${totals.cardCount} (${formatRate(totals.cardPrecision)}); ` +
      `must-not-card violations: ${totals.mustNotCardViolationCount}`,
  );
  console.log(
    `Zero-target metric violations: ${totals.zeroTargetViolations}; ` +
      `monotonic fixtures: ${totals.monotonicFixtures}/${totals.fixtureCount}`,
  );
}

function main(): void {
  const update = process.argv.includes('--update');
  const json = process.argv.includes('--json');
  const started = performance.now();
  const fixtures = loadFixtures();
  const report = buildQualityReport(fixtures);

  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printReport(report);
  }

  if (update) {
    const baseline: QualityBaseline = {
      version: 1,
      algorithmVersion: report.algorithmVersion,
      fixtures: report.fixtures,
    };
    writeFileSync(BASELINE_PATH, `${JSON.stringify(baseline, null, 2)}\n`, 'utf8');
    console.log(`\nWrote ${BASELINE_PATH}`);
  } else {
    const baseline = readBaseline();
    const issues = qualityGateIssues(report, baseline);
    if (issues.length > 0) {
      console.error('\nQUALITY GATE: FAIL');
      for (const issue of issues) {
        const where =
          issue.difficulty === null ? issue.fixtureId : `${issue.fixtureId}@${issue.difficulty}`;
        console.error(`- ${where} ${issue.metric}: ${issue.message}`);
      }
      process.exitCode = 1;
    } else {
      console.log('\nQUALITY GATE: PASS');
    }
  }

  console.log(`Runtime: ${Math.round(performance.now() - started)} ms`);
}

try {
  main();
} catch (error) {
  console.error(`quality benchmark failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
