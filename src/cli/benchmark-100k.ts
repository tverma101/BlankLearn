import { performance } from 'node:perf_hooks';
import { generateCloze } from '../core/index.js';

/**
 * On-demand performance probe at the 100 KiB source limit.
 *
 * Earlier probes filled 100 KiB with one repeated sentence. The engine
 * correctly suppresses the repeated answer, so those probes measured parsing
 * and proof with zero selected blanks. This source instead combines 400
 * distinct adjective/noun compounds with enough ordinary prose to reach the
 * exact byte limit. It still yields blanks, so final selection and replacement
 * are on the measured path. The source is generated deterministically and is
 * not part of the default test run.
 *
 * By default the probe is diagnostic only: it prints timings and exits 0.
 * Setting BLANKLEARN_100K_GATE enforces a budget and exits 1 on failure:
 * `wall` gates the median run time, `ratio` gates the median ratio of run
 * time to a fixed calibration workload that never calls the engine. Shared
 * CI runners vary by ~1.34x in raw speed, which cancels in the ratio while
 * a real engine regression still raises it, so CI uses the ratio gate.
 * The calibration checksum makes dead-code elimination impossible and
 * proves the workload itself is deterministic.
 */
const TARGET_BYTES = 100 * 1024;
const WARMUP_RUNS = 3;
const TIMED_RUNS = 6;
const WALL_BUDGET_MS = 500;
// Re-measured on current main 2026-12-10: best-of-3 attempt ratio medians
// were 1.35-1.58 locally, above the 1.65 an earlier engine calibration used,
// so 1.9 keeps ~20% headroom over the worst observed while still catching a
// sustained regression.
const RATIO_BUDGET = 1.9;
const CALIBRATION_PASSES = 800;

type Gate = 'diagnostic' | 'wall' | 'ratio';

function positiveNumber(name: string, raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === '') return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive number, got ${JSON.stringify(raw)}`);
  }
  return parsed;
}

function readGate(raw: string | undefined): Gate {
  if (raw === undefined || raw.trim() === '') return 'diagnostic';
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

// The calibration workload is the selection-policy token pattern applied to
// the same 100 KiB text, for a fixed number of passes. It never calls the
// engine, so an engine regression cannot hide by slowing both sides.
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

let expectedChecksum: number | null = null;
for (let run = 0; run < WARMUP_RUNS; run += 1) {
  generateCloze({ sourceMarkdown: source, difficulty: 100 });
  const calibration = calibrate();
  expectedChecksum ??= calibration.checksum;
  if (calibration.checksum !== expectedChecksum) {
    throw new Error('calibration workload is not deterministic');
  }
}

// A gated run takes several attempts and keeps the best attempt median, so
// one noisy block cannot fail a correct build. Diagnostic runs stay a single
// attempt of TIMED_RUNS, exactly as before this gate existed.
const attemptCount =
  gate === 'diagnostic'
    ? 1
    : Math.max(
        1,
        Math.floor(positiveNumber('BLANKLEARN_100K_ATTEMPTS', process.env.BLANKLEARN_100K_ATTEMPTS) ?? 3),
      );
const runsPerAttempt = gate === 'diagnostic' ? TIMED_RUNS : 3;

const runs: number[] = [];
const ratios: number[] = [];
const attemptWallMedians: number[] = [];
const attemptRatioMedians: number[] = [];
let blanks = 0;
let candidateCount = 0;
for (let attempt = 0; attempt < attemptCount; attempt += 1) {
  const attemptRuns: number[] = [];
  const attemptRatios: number[] = [];
  for (let run = 0; run < runsPerAttempt; run += 1) {
    const calibration = calibrate();
    if (calibration.checksum !== expectedChecksum) {
      throw new Error('calibration workload is not deterministic');
    }
    const started = performance.now();
    const result = generateCloze({ sourceMarkdown: source, difficulty: 100 });
    const wallMs = performance.now() - started;
    runs.push(wallMs);
    ratios.push(wallMs / calibration.ms);
    attemptRuns.push(wallMs);
    attemptRatios.push(wallMs / calibration.ms);
    blanks = result.blanks.length;
    candidateCount = result.stats.candidateCount;
  }
  attemptWallMedians.push(median(attemptRuns));
  attemptRatioMedians.push(median(attemptRatios));
}

if (blanks === 0) {
  throw new Error('The benchmark source produced no blanks.');
}

const medianWallMs = median(runs);
const medianRatio = median(ratios);
const bestWallMs = Math.min(...attemptWallMedians);
const bestRatio = Math.min(...attemptRatioMedians);
const underBudget =
  gate === 'wall'
    ? bestWallMs < wallBudgetMs
    : gate === 'ratio'
      ? bestRatio < ratioBudget
      : true;

console.log('100 KiB generation timings');
console.log(`source: ${sourceBytes} bytes, ${blanks} blanks, ${candidateCount} candidates`);
console.log(`calibration: ${CALIBRATION_PASSES} passes, checksum ${expectedChecksum}`);
console.log(`runs: ${runs.map((value) => Math.round(value)).join(', ')} ms`);
console.log(`median: ${Math.round(medianWallMs)} ms`);
console.log(`ratios: ${ratios.map((value) => value.toFixed(3)).join(', ')} x`);
console.log(`median ratio: ${medianRatio.toFixed(3)} x (ratio budget: <${ratioBudget.toFixed(2)} x)`);
if (attemptCount > 1) {
  console.log(`attempt wall medians: ${attemptWallMedians.map((value) => Math.round(value)).join(', ')} ms`);
  console.log(`attempt ratio medians: ${attemptRatioMedians.map((value) => value.toFixed(3)).join(', ')} x`);
  console.log(`best attempt wall: ${Math.round(bestWallMs)} ms (wall budget: <${Math.round(wallBudgetMs)} ms)`);
  console.log(`best attempt ratio: ${bestRatio.toFixed(3)} x (ratio budget: <${ratioBudget.toFixed(2)} x)`);
}
console.log(`gate: ${gate}`);
console.log(`${underBudget ? 'PASS' : 'FAIL'}: median ${Math.round(medianWallMs)} ms, median ratio ${medianRatio.toFixed(3)} x`);
if (!underBudget) {
  process.exitCode = 1;
}
