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
const WARMUP_RUNS = 2;
const TIMED_RUNS = 6;

/**
 * CI runners are slower and noisier than a developer machine. The local
 * acceptance budget stays at 500 ms; CI sets this environment variable to a
 * ceiling with deliberate headroom over the measured median. A regression
 * still fails because the gate is an absolute ceiling, not a comparison to the
 * runner's own first run.
 */
function resolveBudget(): number {
  const raw = process.env.BLANKLEARN_100K_BUDGET_MS;
  if (raw === undefined || raw.trim() === '') return BUDGET_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`BLANKLEARN_100K_BUDGET_MS must be a positive number, got ${JSON.stringify(raw)}`);
  }
  return parsed;
}

const budgetMs = resolveBudget();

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

const runs: number[] = [];
for (let run = 0; run < TIMED_RUNS; run += 1) {
  const started = performance.now();
  const result = generateCloze({ sourceMarkdown: source, difficulty: 100 });
  runs.push(performance.now() - started);
  blanks = result.blanks.length;
  candidateCount = result.stats.candidateCount;
}

const medianMs = median(runs);
const underBudget = medianMs < budgetMs;
const producedBlanks = blanks > 0;

console.log('100 KiB generation budget');
console.log(`source: ${sourceBytes} bytes, ${blanks} blanks, ${candidateCount} candidates`);
console.log(`runs: ${runs.map((value) => Math.round(value)).join(', ')} ms`);
console.log(`median: ${Math.round(medianMs)} ms (budget: <${Math.round(budgetMs)} ms)`);
console.log(
  `${underBudget && producedBlanks ? 'PASS' : 'FAIL'}: ${
    producedBlanks ? 'blank-producing source' : 'source produced no blanks'
  }`,
);

if (!underBudget || !producedBlanks) {
  process.exitCode = 1;
}
