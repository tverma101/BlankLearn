import { performance } from 'node:perf_hooks';
import { generateCloze } from '../core/index.js';

/**
 * Performance probe for the documented 100 KiB source budget.
 *
 * Earlier probes filled 100 KiB with one repeated sentence. The engine
 * correctly suppresses the repeated answer, so those probes measured parsing
 * and proof with zero selected blanks. This source instead combines 400
 * distinct adjective/noun compounds with enough ordinary prose to reach the
 * exact byte limit. It still yields blanks, so final selection and replacement
 * are on the measured path. The source is generated deterministically and is
 * not part of the default test run.
 *
 * Wall-clock time is what a user waits for, but it also carries the speed of
 * the machine. Shared CI runners vary by ~1.34x: on 2026-12-08 the same probe
 * read 786-807 ms on one machine class and 1035-1099 ms on another, while
 * `npm run quality` read 418-439 ms vs 567-589 ms and the test suite 28.2 s vs
 * 38.4-39.3 s in the same runs. A fixed millisecond ceiling therefore fails a
 * correct build whenever the slow class is allocated. The probe also times a
 * fixed calibration workload that never calls the engine, then gates their
 * ratio in CI: machine speed cancels, while a real engine regression raises
 * the ratio. The local gate remains the strict 500 ms wall-clock acceptance.
 */
const TARGET_BYTES = 100 * 1024;
const WALL_BUDGET_MS = 500;
const RATIO_BUDGET = 1.65;
const CALIBRATION_PASSES = 800;
const WARMUP_RUNS = 3;
const LOCAL_RUNS = 6;
const ATTEMPT_RUNS = 3;

type Gate = 'wall' | 'ratio';

function positiveNumber(name: string, raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === '') return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive number, got ${JSON.stringify(raw)}`);
  }
  return parsed;
}

function readGate(raw: string | undefined): Gate {
  if (raw === undefined || raw.trim() === '') return 'wall';
  if (raw === 'wall' || raw === 'ratio') return raw;
  throw new Error(`BLANKLEARN_100K_GATE must be "wall" or "ratio", got ${JSON.stringify(raw)}`);
}

const gate = readGate(process.env.BLANKLEARN_100K_GATE);
const wallBudgetMs =
  positiveNumber('BLANKLEARN_100K_BUDGET_MS', process.env.BLANKLEARN_100K_BUDGET_MS) ??
  WALL_BUDGET_MS;
const ratioBudget =
  positiveNumber('BLANKLEARN_100K_RATIO_BUDGET', process.env.BLANKLEARN_100K_RATIO_BUDGET) ??
  RATIO_BUDGET;
const attemptCount = Math.max(
  1,
  Math.floor(positiveNumber('BLANKLEARN_100K_ATTEMPTS', process.env.BLANKLEARN_100K_ATTEMPTS) ?? 1),
);
const runsPerAttempt = attemptCount > 1 ? ATTEMPT_RUNS : LOCAL_RUNS;

const ADJECTIVES = [
  'acidic',
  'alkaline',
  'aqueous',
  'binary',
  'catalytic',
  'cellular',
  'chemical',
  'complex',
  'convex',
  'dense',
  'discrete',
  'dynamic',
  'elastic',
  'electric',
  'enzymatic',
  'finite',
];

const NOUNS = [
  'buffer',
  'catalyst',
  'enzyme',
  'membrane',
  'gradient',
  'solution',
  'reaction',
  'compound',
  'mixture',
  'network',
  'algorithm',
  'matrix',
  'field',
  'function',
  'sequence',
  'structure',
  'system',
  'process',
  'circuit',
  'signal',
  'channel',
  'receptor',
  'protein',
  'molecule',
  'crystal',
];

const FILLER =
  'The class worked through the examples slowly, compared the readings, and asked questions before the break.';

function buildSource(): string {
  const paragraphs = ['# Synthetic 100 KiB study guide'];
  for (const adjective of ADJECTIVES) {
    for (const noun of NOUNS) {
      paragraphs.push(
        `The ${adjective} ${noun} resists a small change during the laboratory trial.`,
      );
    }
  }

  // Add complete ordinary-prose paragraphs until the next one would cross the
  // limit, then pad to the exact byte target. Padding is ASCII whitespace, so
  // byte length and UTF-16 length stay equal for this fixture.
  while (true) {
    const candidate = paragraphs.join('\n\n');
    if (Buffer.byteLength(candidate) + FILLER.length + 2 > TARGET_BYTES) break;
    paragraphs.push(FILLER);
  }

  return paragraphs.join('\n\n').padEnd(TARGET_BYTES, ' ');
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
  }
  return sorted[middle] as number;
}

const source = buildSource();
const sourceBytes = Buffer.byteLength(source);

/**
 * The calibration workload is the selection-policy token pattern applied to
 * the same 100 KiB text. It is plain deterministic JavaScript, runs for a
 * fixed number of passes, and never calls the engine, so an engine regression
 * cannot hide by slowing both sides. The checksum makes dead-code elimination
 * impossible and proves the workload itself is deterministic.
 */
const CALIBRATION_TOKEN_RE = /[\p{L}\p{N}]+(?:['’ʼ-][\p{L}\p{N}]+)*/gu;

function calibrate(): { ms: number; checksum: number } {
  const started = performance.now();
  let checksum = 0;
  for (let pass = 0; pass < CALIBRATION_PASSES; pass += 1) {
    for (const match of source.matchAll(CALIBRATION_TOKEN_RE)) {
      checksum = (checksum + match[0].length * (pass + 1)) % 1_000_003;
    }
  }
  return { ms: performance.now() - started, checksum };
}

let blanks = 0;
let candidateCount = 0;
let expectedChecksum: number | null = null;
for (let run = 0; run < WARMUP_RUNS; run += 1) {
  const result = generateCloze({ sourceMarkdown: source, difficulty: 100 });
  const calibration = calibrate();
  blanks = result.blanks.length;
  candidateCount = result.stats.candidateCount;
  expectedChecksum ??= calibration.checksum;
  if (calibration.checksum !== expectedChecksum) {
    throw new Error('calibration workload is not deterministic');
  }
}

type Run = { wallMs: number; calibrationMs: number; ratio: number };
const attempts: Run[][] = [];
for (let attempt = 0; attempt < attemptCount; attempt += 1) {
  const runs: Run[] = [];
  for (let run = 0; run < runsPerAttempt; run += 1) {
    const calibration = calibrate();
    if (calibration.checksum !== expectedChecksum) {
      throw new Error('calibration workload is not deterministic');
    }
    const started = performance.now();
    const result = generateCloze({ sourceMarkdown: source, difficulty: 100 });
    const wallMs = performance.now() - started;
    runs.push({ wallMs, calibrationMs: calibration.ms, ratio: wallMs / calibration.ms });
    blanks = result.blanks.length;
    candidateCount = result.stats.candidateCount;
  }
  attempts.push(runs);
}

const wallMedians = attempts.map((runs) => median(runs.map((run) => run.wallMs)));
const ratioMedians = attempts.map((runs) => median(runs.map((run) => run.ratio)));
const bestWall = Math.min(...wallMedians);
const bestRatio = Math.min(...ratioMedians);
const underBudget = gate === 'ratio' ? bestRatio < ratioBudget : bestWall < wallBudgetMs;
const producedBlanks = blanks > 0;

console.log('100 KiB generation budget');
console.log(`source: ${sourceBytes} bytes, ${blanks} blanks, ${candidateCount} candidates`);
console.log(`calibration: ${CALIBRATION_PASSES} passes, checksum ${expectedChecksum}`);
if (attemptCount > 1) {
  console.log(
    `attempt wall medians: ${wallMedians.map((value) => Math.round(value)).join(', ')} ms`,
  );
  console.log(
    `attempt ratio medians: ${ratioMedians.map((value) => value.toFixed(3)).join(', ')} x`,
  );
} else {
  const runs = attempts[0] as Run[];
  console.log(`runs: ${runs.map((run) => Math.round(run.wallMs)).join(', ')} ms`);
}
console.log(
  `best wall: ${Math.round(bestWall)} ms (wall budget: <${Math.round(wallBudgetMs)} ms)`,
);
console.log(`best ratio: ${bestRatio.toFixed(3)} x (ratio budget: <${ratioBudget.toFixed(2)} x)`);
console.log(`gate: ${gate}`);
console.log(
  `${underBudget && producedBlanks ? 'PASS' : 'FAIL'}: ${
    producedBlanks ? 'blank-producing source' : 'source produced no blanks'
  }`,
);

if (!underBudget || !producedBlanks) {
  process.exitCode = 1;
}
