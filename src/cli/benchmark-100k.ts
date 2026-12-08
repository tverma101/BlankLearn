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
 */
const TARGET_BYTES = 100 * 1024;
const BUDGET_MS = 500;
const WARMUP_RUNS = 3;
const LOCAL_RUNS = 6;
const ATTEMPT_RUNS = 3;

function positiveNumber(name: string, raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === '') return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive number, got ${JSON.stringify(raw)}`);
  }
  return parsed;
}

/**
 * Two gates share this probe:
 *
 * - The local acceptance gate is wall-clock time on a quiet host (500 ms),
 *   measured once with six runs.
 * - CI shares a runner pool whose observed wall medians range from ~505 ms to
 *   ~847 ms for this same probe. CI therefore takes the best of three attempts,
 *   each a median of three runs, against a 1000 ms ceiling. Best-of-attempts
 *   absorbs a single noisy block; the ceiling absorbs the slower runner class.
 *
 * This is a coarse backstop, not the acceptance test. Local 500 ms still
 * catches ordinary regressions; CI catches a sustained regression that makes
 * the probe twice the local budget (>=1000 ms) even on the fastest runner.
 */
const budgetMs = positiveNumber('BLANKLEARN_100K_BUDGET_MS', process.env.BLANKLEARN_100K_BUDGET_MS) ?? BUDGET_MS;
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

let blanks = 0;
let candidateCount = 0;
for (let run = 0; run < WARMUP_RUNS; run += 1) {
  const result = generateCloze({ sourceMarkdown: source, difficulty: 100 });
  blanks = result.blanks.length;
  candidateCount = result.stats.candidateCount;
}

const attemptRuns: number[][] = [];
for (let attempt = 0; attempt < attemptCount; attempt += 1) {
  const runs: number[] = [];
  for (let run = 0; run < runsPerAttempt; run += 1) {
    const started = performance.now();
    const result = generateCloze({ sourceMarkdown: source, difficulty: 100 });
    runs.push(performance.now() - started);
    blanks = result.blanks.length;
    candidateCount = result.stats.candidateCount;
  }
  attemptRuns.push(runs);
}

const attemptMedians = attemptRuns.map((runs) => median(runs));
const bestMedian = Math.min(...attemptMedians);
const underBudget = bestMedian < budgetMs;
const producedBlanks = blanks > 0;

console.log('100 KiB generation budget');
console.log(`source: ${sourceBytes} bytes, ${blanks} blanks, ${candidateCount} candidates`);
if (attemptCount > 1) {
  console.log(`attempt medians: ${attemptMedians.map((value) => Math.round(value)).join(', ')} ms`);
  console.log(`best attempt: ${Math.round(bestMedian)} ms (budget: <${Math.round(budgetMs)} ms)`);
} else {
  const runs = attemptRuns[0] as number[];
  console.log(`runs: ${runs.map((value) => Math.round(value)).join(', ')} ms`);
  console.log(`median: ${Math.round(bestMedian)} ms (budget: <${Math.round(budgetMs)} ms)`);
}
console.log(
  `${underBudget && producedBlanks ? 'PASS' : 'FAIL'}: ${
    producedBlanks ? 'blank-producing source' : 'source produced no blanks'
  }`,
);

if (!underBudget || !producedBlanks) {
  process.exitCode = 1;
}
