import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { analyzeCandidates, generateCloze } from '../../src/core/index.js';
import { parseMarkdownDocument } from '../../src/core/markdown.js';
import { extractCards, type StudyCard } from '../../src/core/facts.js';
import { buildTest, learnRound, type TestConfig } from '../../src/core/study.js';
import { buildServer } from '../../src/server/app.js';
import type { GenerateResponse } from '../../src/core/types.js';

/**
 * Deterministic corpus coverage for the whole study engine.
 *
 * The documents are generated from fixed seeds, but every document mixes the
 * same adversarial structures: front matter, every heading level, malformed
 * and nested lists, example and definition tables, code, math, links, images,
 * HTML, entities, astral characters, long/repeated prose, duplicate
 * definitions, generic filler, worked examples and sample problems.
 *
 * The harness is deliberately table-driven: seven documents, two clock-free
 * runs each. It is a regression net, not a benchmark.
 */

type Concept = { term: string; predicate: string };
type CorpusDoc = {
  id: string;
  source: string;
  exampleOnly: boolean;
  importantLines: string[];
  exampleTerms: string[];
  ordinaryLine: string;
};

const CONCEPTS: Concept[] = [
  { term: 'Activation energy', predicate: 'is the minimum energy needed to start a reaction' },
  { term: 'Catalyst', predicate: 'speeds up a reaction without being consumed' },
  { term: 'Osmosis', predicate: 'is the diffusion of water across a membrane' },
  { term: 'Entropy', predicate: 'measures the number of accessible microstates' },
  { term: 'Enthalpy', predicate: 'is the total heat content at constant pressure' },
  { term: 'Photosynthesis', predicate: 'converts light energy into chemical energy' },
  { term: 'Diffusion', predicate: 'is the net movement of particles from high to low concentration' },
  { term: 'Mitosis', predicate: 'divides one cell into two identical cells' },
  { term: 'Oxidation', predicate: 'is the loss of electrons from a substance' },
  { term: 'Reduction', predicate: 'is the gain of electrons by a substance' },
  { term: 'Glycolysis', predicate: 'splits glucose into two pyruvate molecules' },
  { term: 'Equilibrium', predicate: 'is the state where forward and reverse rates are equal' },
];

const EXAMPLES = [
  'vanadium pentoxide',
  'a swinging pendulum',
  'a buffer solution',
  'the titration curve',
  'a calorimeter reading',
  'the enzyme assay',
  'a control group',
  'the spectroscope',
  'a saturated solution',
  'the reaction vessel',
];

const TOPICS = ['Thermodynamics', 'Cell transport', 'Organic chemistry', 'Ecology', 'Genetics'];
const EMOJI = ['😀', '🧪', '🔬', '📚', '⚗️'];
const CODE_LANGS = ['ts', 'python', 'bash'];
const SEEDS = ['corpus-alpha', 'corpus-beta', 'corpus-gamma', 'corpus-delta', 'corpus-epsilon', 'examples-only-1', 'examples-only-2'];

function hashSeed(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function seededRng(seed: string): () => number {
  let value = hashSeed(seed);
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(items: readonly T[], rng: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

function pick<T>(items: readonly T[], rng: () => number): T {
  return items[Math.floor(rng() * items.length)] as T;
}

function slugOf(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function lineAt(source: string, index: number): number {
  return source.slice(0, index).split('\n').length;
}

function lineOf(source: string, text: string): number {
  const index = source.indexOf(text);
  expect(index, `missing generator line ${JSON.stringify(text)}`).toBeGreaterThanOrEqual(0);
  return lineAt(source, index);
}

function buildDoc(seed: string, exampleOnly: boolean): CorpusDoc {
  const rng = seededRng(seed);
  const topic = pick(TOPICS, rng);
  const emoji = pick(EMOJI, rng);
  const lang = pick(CODE_LANGS, rng);
  const concepts = shuffled(CONCEPTS, rng);
  const important = concepts.slice(0, 3) as [Concept, Concept, Concept];
  const tableConcepts = concepts.slice(3, 5) as [Concept, Concept];
  // Keep the important terms in their definition lines only. Repeating a term
  // in ordinary prose correctly makes it unblankable under the answer-visible
  // rule, so the repeated/long prose uses a separate term.
  const repeatedConcept = concepts[5] as Concept;
  const examples = shuffled(EXAMPLES, rng).slice(0, 6);
  const [e0, e1, e2, e3, e4, e5] = examples as [string, string, string, string, string, string];
  const repeats = 8 + Math.floor(rng() * 5);
  const longSentence = `${repeatedConcept.term} is central to ${topic.toLowerCase()}. `;
  const ordinaryLine = 'And so on, and so forth.';
  const importantLines = important.map((concept) => `- **${concept.term}** ${concept.predicate}.`);
  const duplicateLines = [
    '- **Molar mass** is the mass of one mole.',
    '- **Molecular weight** is the mass of one mole.',
  ];

  const lines: string[] = [];
  if (!exampleOnly) {
    lines.push(
      '---',
      `title: ${topic} corpus ${seed}`,
      'tags: [corpus, generated, study]',
      '---',
      '',
      `# ${topic} study guide ${emoji}`,
      '',
      `This guide explains ${topic.toLowerCase()} with definitions, examples and code.`,
      '',
      '## Key definitions',
      '',
      ...importantLines,
      ...duplicateLines,
      '',
      '### Nested notes',
      '',
      `1. The first step connects to **${repeatedConcept.term}**.`,
      `   - a nested detail about ${repeatedConcept.term}.`,
      `  - a misindented nested item about ${repeatedConcept.term}.`,
      `* another item with **${repeatedConcept.term}** in it.`,
      '2) a malformed number delimiter after the list.',
      '',
      '## Worked example: ' + e0,
      '',
      `The worked example uses **${e0}** and ${e1} to show the method.`,
      `For example, **${e2}** appears in a sample calculation.`,
      '',
      '## Sample problem',
      '',
      `A sample problem asks about ${e3} in a ${topic.toLowerCase()} context.`,
      '',
      '### Sample problem table',
      '',
      '| Example | Meaning |',
      '| --- | --- |',
      `| ${e4} | an illustration that must remain |`,
      `| ${e5} | another illustration |`,
      '',
      '## Code, math and symbols',
      '',
      '```' + lang,
      `// ${repeatedConcept.term} must not become a card`,
      `const value = "${e0}";`,
      '```',
      '',
      `    indented code with ${e1}`,
      '    const other = 42;',
      '',
      `Inline code \`${repeatedConcept.term}\` and math $E = mc^2$ stay protected.`,
      '',
      '$$',
      '\\Delta G = \\Delta H - T\\Delta S',
      '$$',
      '',
      `Links: [the ${topic.toLowerCase()} reference](https://example.com/${slugOf(seed)}).`,
      `Image: ![diagram of ${e2}](https://example.com/${slugOf(seed)}.png).`,
      `HTML: <span data-term="${e3}">raw html</span> with entities &amp; &lt; &gt; and emoji ${emoji}.`,
      'Literal placeholder ⟦BL000001⟧ must survive.',
      '',
      '## Ordinary prose',
      '',
      'The experiment ran at room temperature and produced a clear result.',
      ordinaryLine,
      '',
      '---',
      '',
      '## Long paragraph',
      '',
      longSentence.repeat(repeats).trim(),
      '',
      '## Definition table',
      '',
      '| Term | Meaning |',
      '| --- | --- |',
      `| ${tableConcepts[0].term} | ${tableConcepts[0].predicate} |`,
      `| ${tableConcepts[1].term} | ${tableConcepts[1].predicate} |`,
      '',
      '## Mixed table',
      '',
      '| Term | Example | Meaning |',
      '| --- | --- | --- |',
      `| ${tableConcepts[0].term} | ${e0} | ${tableConcepts[0].predicate} |`,
      `| ${tableConcepts[1].term} | ${e1} | ${tableConcepts[1].predicate} |`,
      '',
      '## Generic filler',
      '',
      'A process is spontaneous when Gibbs free energy falls.',
      '',
      '## Repeated terms',
      '',
      `${repeatedConcept.term} appears again and again. ${repeatedConcept.term} is repeated deliberately.`,
      ''
    );
  } else {
    lines.push(
      `# Examples only ${emoji}`,
      '',
      `## Worked example: ${e0}`,
      '',
      `The worked example uses **${e0}** and ${e1} to show the method.`,
      `For example, **${e2}** appears in a sample calculation.`,
      '',
      '## Sample problem',
      '',
      `A sample problem asks about ${e3} in a ${topic.toLowerCase()} context.`,
      '',
      '### Sample problem table',
      '',
      '| Example | Meaning |',
      '| --- | --- |',
      `| ${e4} | an illustration that must remain |`,
      `| ${e5} | another illustration |`,
      ''
    );
  }

  return {
    id: seed,
    source: lines.join('\n'),
    exampleOnly,
    importantLines,
    exampleTerms: examples,
    ordinaryLine,
  };
}

function overlaps(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start < b.end && b.start < a.end;
}

function textOf(source: string, range: { start: number; end: number }): string {
  return source.slice(range.start, range.end).trim();
}

function rebuildFromCloze(source: string, response: GenerateResponse): string {
  const answers = new Map(
    response.blanks.map((blank) => [blank.blankId, source.slice(blank.range.start, blank.range.end)]),
  );
  let rebuilt = '';
  let cursor = 0;
  for (const match of response.clozeMarkdown.matchAll(/⟦(BL\d{6})⟧/g)) {
    const index = match.index ?? 0;
    rebuilt += response.clozeMarkdown.slice(cursor, index);
    const answer = answers.get(match[1] as string);
    rebuilt += answer ?? (match[0] as string);
    cursor = index + (match[0] as string).length;
  }
  rebuilt += response.clozeMarkdown.slice(cursor);
  return rebuilt;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function assertNoVisibleAnswers(source: string, response: GenerateResponse): void {
  const chars = source.split('');
  for (const blank of response.blanks) {
    for (let i = blank.range.start; i < blank.range.end; i += 1) chars[i] = ' ';
  }
  const visible = chars.join('').replace(/\s+/g, ' ').toLowerCase();
  for (const blank of response.blanks) {
    const surface = textOf(source, blank.range).toLowerCase();
    if (!surface) continue;
    const word = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(surface)}(?![\\p{L}\\p{N}])`, 'u');
    expect(word.test(visible), `visible answer ${JSON.stringify(surface)}`).toBe(false);
  }
}

function assertBlankShape(source: string, response: GenerateResponse): void {
  let previousEnd = -1;
  const ids = new Set<string>();
  const surfaces = new Set<string>();
  for (const blank of response.blanks) {
    expect(blank.range.start).toBeGreaterThanOrEqual(0);
    expect(blank.range.end).toBeGreaterThan(blank.range.start);
    expect(blank.range.end).toBeLessThanOrEqual(source.length);
    expect(blank.range.start).toBeGreaterThanOrEqual(previousEnd);
    previousEnd = blank.range.end;
    expect(ids.has(blank.blankId)).toBe(false);
    ids.add(blank.blankId);
    surfaces.add(textOf(source, blank.range).toLowerCase());
  }
  expect(surfaces.size).toBe(response.blanks.length);
}

function assertNoBlankInExamples(source: string, response: GenerateResponse): void {
  const parsed = parseMarkdownDocument(source);
  expect(parsed.illustrativeSpans.length).toBeGreaterThan(0);
  for (const blank of response.blanks) {
    for (const span of parsed.illustrativeSpans) {
      expect(
        overlaps(blank.range, span.range),
        `blank ${JSON.stringify(textOf(source, blank.range))} overlaps example ${JSON.stringify(textOf(source, span.range))}`,
      ).toBe(false);
    }
  }
}

function occurrencesOutside(source: string, text: string, spans: readonly { range: { start: number; end: number } }[]): number {
  let count = 0;
  for (let index = source.indexOf(text); index >= 0; index = source.indexOf(text, index + 1)) {
    const range = { start: index, end: index + text.length };
    if (!spans.some((span) => overlaps(range, span.range))) count += 1;
  }
  return count;
}

function cardsAreOutsideExamples(source: string, cards: readonly StudyCard[], exampleTerms: readonly string[]): void {
  const parsed = parseMarkdownDocument(source);
  const forbidden = new Set(exampleTerms.map((term) => term.toLowerCase()));
  for (const card of cards) {
    expect(card.term.trim()).not.toBe('');
    expect(card.definition.trim()).not.toBe('');
    expect(forbidden.has(card.term.toLowerCase())).toBe(false);
    expect(occurrencesOutside(source, card.term, parsed.illustrativeSpans)).toBeGreaterThan(0);
  }
}

function assertStudyModes(source: string, doc: CorpusDoc): void {
  const parsed = parseMarkdownDocument(source);
  const cards = extractCards(source);
  expect(cards.length).toBeGreaterThan(0);
  expect(new Set(cards.map((card) => card.term.toLowerCase())).size).toBe(cards.length);
  expect(new Set(cards.map((card) => card.definition.toLowerCase())).size).toBe(cards.length);
  cardsAreOutsideExamples(source, cards, doc.exampleTerms);
  expect(cards.map((card) => card.term.toLowerCase())).not.toContain('process');

  const config: TestConfig = {
    count: 12,
    types: ['written', 'choice', 'true-false', 'matching'],
    answerWith: 'both',
  };
  const paper = buildTest(cards, config, doc.id);
  expect(paper.questions.length).toBeGreaterThan(0);
  // A mixed paper may reuse a matching card as a single question when the deck
  // cannot supply the group plus `count` distinct cards. Matching cues remain
  // disjoint and single prompts remain unique; only the cross-mode overlap is
  // allowed, because it is the only way to keep a requested matching section
  // and the exact question count on a small deck.
  const matchingPrompts = paper.questions.flatMap((question) =>
    question.type === 'matching' ? question.prompts : [],
  );
  expect(new Set(matchingPrompts).size).toBe(matchingPrompts.length);
  const singlePrompts = paper.questions.flatMap((question) =>
    question.type === 'matching' ? [] : [question.prompt],
  );
  expect(new Set(singlePrompts).size).toBe(singlePrompts.length);
  for (const question of paper.questions) {
    if (question.type === 'choice') expect(new Set(question.options).size).toBe(question.options.length);
  }
  expect(JSON.stringify(paper)).not.toMatch(/"key"|"correct"|"expected"|"cards"/);

  const round = learnRound(cards, { mastery: {} }, doc.id);
  expect(round.questions.length).toBeGreaterThan(0);
  expect(new Set(round.questions.map((question) => question.prompt)).size).toBe(round.questions.length);

  const analysis = analyzeCandidates({ sourceMarkdown: source });
  for (const candidate of analysis.candidates) {
    if (!candidate.eligible) continue;
    for (const span of parsed.illustrativeSpans) {
      expect(overlaps(candidate.range, span.range)).toBe(false);
    }
  }
}

const CORPUS = SEEDS.map((seed, index) => buildDoc(seed, index >= 5));
const MIXED = CORPUS.filter((doc) => !doc.exampleOnly);
const EXAMPLES_ONLY = CORPUS.filter((doc) => doc.exampleOnly);

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildServer();
});
afterAll(async () => {
  await app.close();
});

describe('seeded study corpus', () => {
  it('generates byte-identical documents from the same seeds', () => {
    for (const doc of CORPUS) {
      const again = buildDoc(doc.id, doc.exampleOnly);
      expect(again.source).toBe(doc.source);
      expect(again.importantLines).toEqual(doc.importantLines);
    }
  });

  for (const doc of MIXED) {
    it(`keeps cloze, cards, tests and learn safe and complete: ${doc.id}`, () => {
      const notes = generateCloze({ sourceMarkdown: doc.source, difficulty: 50 });
      const guide = generateCloze({
        sourceMarkdown: doc.source,
        difficulty: 85,
        options: { targetBlankCount: 12, maxBlanksPerBlock: 4 },
      });

      for (const response of [notes, guide]) {
        expect(response.blanks.length).toBeGreaterThan(0);
        assertBlankShape(doc.source, response);
        assertNoBlankInExamples(doc.source, response);
        assertNoVisibleAnswers(doc.source, response);
        expect(rebuildFromCloze(doc.source, response)).toBe(doc.source);
        // The source's literal placeholder is reserved, so no generated blank
        // may reuse its number or remove it.
        expect(response.clozeMarkdown).toContain('⟦BL000001⟧');
        expect(response.blanks.every((blank) => blank.blankId !== 'BL000001')).toBe(true);
        for (const blank of response.blanks) {
          expect(response.clozeMarkdown).toContain(`⟦${blank.blankId}⟧`);
        }
      }
      expect(guide.blanks.length).toBeGreaterThanOrEqual(notes.blanks.length);

      const blankLines = new Set(guide.blanks.map((blank) => lineAt(doc.source, blank.range.start)));
      const importantBlanked = doc.importantLines.filter((text) =>
        blankLines.has(lineOf(doc.source, text)),
      );
      expect(importantBlanked.length).toBe(doc.importantLines.length);
      expect(blankLines.has(lineOf(doc.source, doc.ordinaryLine))).toBe(false);
      for (const example of doc.exampleTerms) {
        expect(guide.clozeMarkdown).toContain(example);
      }

      const first = {
        notes,
        guide,
        cards: extractCards(doc.source),
        test: buildTest(extractCards(doc.source), { count: 12, types: ['written', 'choice', 'true-false', 'matching'], answerWith: 'both' }, doc.id),
        learn: learnRound(extractCards(doc.source), { mastery: {} }, doc.id),
      };
      const second = {
        notes: generateCloze({ sourceMarkdown: doc.source, difficulty: 50 }),
        guide: generateCloze({
          sourceMarkdown: doc.source,
          difficulty: 85,
          options: { targetBlankCount: 12, maxBlanksPerBlock: 4 },
        }),
        cards: extractCards(doc.source),
        test: buildTest(extractCards(doc.source), { count: 12, types: ['written', 'choice', 'true-false', 'matching'], answerWith: 'both' }, doc.id),
        learn: learnRound(extractCards(doc.source), { mastery: {} }, doc.id),
      };
      expect(first).toEqual(second);
      assertStudyModes(doc.source, doc);
    });
  }

  for (const doc of EXAMPLES_ONLY) {
    it(`refuses to fabricate cards or questions from examples only: ${doc.id}`, async () => {
      const cloze = generateCloze({ sourceMarkdown: doc.source, difficulty: 85 });
      expect(cloze.blanks).toEqual([]);
      expect(extractCards(doc.source)).toEqual([]);
      expect(buildTest([], { count: 8, types: ['written'], answerWith: 'term' }, doc.id).questions).toEqual([]);
      expect(learnRound([], { mastery: {} }, doc.id).questions).toEqual([]);
      expect(
        analyzeCandidates({ sourceMarkdown: doc.source }).candidates.filter((candidate) => candidate.eligible),
      ).toEqual([]);

      const bodies = [
        ['/api/generate', { sourceMarkdown: doc.source, difficulty: 85 }],
        ['/api/cards', { sourceMarkdown: doc.source }],
        ['/api/test', { sourceMarkdown: doc.source, config: { count: 8, types: ['written'], answerWith: 'term' }, seed: doc.id }],
        ['/api/learn/round', { sourceMarkdown: doc.source, mastery: {}, seed: doc.id }],
      ] as const;
      for (const [url, payload] of bodies) {
        const response = await app.inject({ method: 'POST', url, payload: payload as object });
        expect(response.statusCode, `${url} on ${doc.id}`).toBe(422);
        expect(response.json()).toMatchObject({ code: 'NO_ELIGIBLE_CANDIDATES' });
      }
    });
  }
});
