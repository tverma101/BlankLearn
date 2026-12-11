import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractCards, extractFactTermRanges } from '../../src/core/facts.js';
import { generateCloze, generateClozeInternal } from '../../src/core/generate.js';
import { parseMarkdownDocument } from '../../src/core/markdown.js';

type Sidecar = {
  keyFacts: string[];
  mustNotBlank: string[];
  ordinaryProse: string[];
};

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

function fixture(id: (typeof FIXTURES)[number]): { source: string; sidecar: Sidecar } {
  const dir = new URL('../quality/fixtures/', import.meta.url);
  return {
    source: readFileSync(new URL(`${id}.md`, dir), 'utf8'),
    sidecar: JSON.parse(readFileSync(new URL(`${id}.json`, dir), 'utf8')) as Sidecar,
  };
}

describe('card coverage on the ENG-1 fixtures', () => {
  it('builds cards from every fixture and covers at least 90% of their key facts', () => {
    let total = 0;
    let covered = 0;
    for (const id of FIXTURES) {
      const { source, sidecar } = fixture(id);
      const cards = extractCards(source);
      expect(cards.length, `${id} should produce at least one card`).toBeGreaterThan(0);
      const haystack = cards.map((card) => `${card.term}\n${card.definition}`).join('\n').toLowerCase();
      for (const fact of sidecar.keyFacts) {
        total += 1;
        if (haystack.includes(fact.toLowerCase())) covered += 1;
      }
    }
    expect(covered / total).toBeGreaterThanOrEqual(0.9);
  });

  it('never builds a card from an example or ordinary-prose span', () => {
    for (const id of FIXTURES) {
      const { source, sidecar } = fixture(id);
      const forbidden = [...sidecar.mustNotBlank, ...sidecar.ordinaryProse];
      for (const card of extractCards(source)) {
        expect(forbidden.some((text) => text.includes(card.context)), `${id}: ${card.context}`).toBe(
          false,
        );
      }
    }
  });

  it('exposes card answers as exact source ranges without a second parse', () => {
    const { source } = fixture('cell-energy');
    const parsed = parseMarkdownDocument(source);
    const terms = extractFactTermRanges(parsed).map((range) => source.slice(range.start, range.end));
    expect(terms).toEqual(extractCards(source).map((card) => card.term));
    expect(terms).toContain('Glycolysis');
    expect(terms).toContain('electron transport chain');
  });

  it('seeds cloze selection with fact terms but still protects examples', () => {
    const { source, sidecar } = fixture('cell-energy');
    const result = generateCloze({ sourceMarkdown: source, difficulty: 50 });
    const surfaces = result.blanks.map((blank) => source.slice(blank.range.start, blank.range.end));
    // Glycolysis shares a block with the already-selected facts and stays out
    // under the spacing/block caps; the seed path is still exercised here by
    // the compound the normal prover leaves unselected.
    expect(surfaces).toContain('electron transport chain');

    const occurrences: Array<{ start: number; end: number }> = [];
    for (const excerpt of sidecar.mustNotBlank) {
      let from = 0;
      while (from <= source.length - excerpt.length) {
        const at = source.indexOf(excerpt, from);
        if (at < 0) break;
        occurrences.push({ start: at, end: at + excerpt.length });
        from = at + 1;
      }
    }
    for (const blank of result.blanks) {
      for (const span of occurrences) {
        expect(
          blank.range.start >= span.end || span.start >= blank.range.end,
          `blank ${JSON.stringify(source.slice(blank.range.start, blank.range.end))} overlaps an example`,
        ).toBe(true);
      }
    }
  });

  it('keeps an explicit markup card in an example section without blanking the example', () => {
    const source = [
      '# Worked example: chemiosmosis',
      '',
      '- **Chemiosmosis**: Uses the molecule `ATP` to carry energy.',
      '',
      '# Key idea',
      '',
      'Oxidative phosphorylation produces ATP in the inner membrane.',
    ].join('\n');
    const parsed = parseMarkdownDocument(source);
    expect(parsed.illustrativeSpans.length).toBeGreaterThan(0);
    expect(extractCards(source)).toMatchObject([
      { term: 'Chemiosmosis', definition: 'Uses the molecule `ATP` to carry energy.' },
      { term: 'Oxidative phosphorylation' },
    ]);

    for (const difficulty of [45, 70, 85, 100]) {
      const result = generateCloze({ sourceMarkdown: source, difficulty });
      for (const blank of result.blanks) {
        for (const span of parsed.illustrativeSpans) {
          expect(
            blank.range.start >= span.range.end || span.range.start >= blank.range.end,
            `blank ${JSON.stringify(source.slice(blank.range.start, blank.range.end))} overlaps an example`,
          ).toBe(true);
        }
      }
    }
  });

  it('can disable fact seeding for an isolated cost measurement', () => {
    const { source } = fixture('cell-energy');
    const input = { sourceMarkdown: source, difficulty: 50 };
    const seeded = generateCloze(input);
    const plain = generateClozeInternal(input, { factCandidates: false });
    const seededSurfaces = seeded.blanks.map((blank) => source.slice(blank.range.start, blank.range.end));
    const plainSurfaces = plain.blanks.map((blank) => source.slice(blank.range.start, blank.range.end));
    expect(seededSurfaces).toContain('electron transport chain');
    expect(plainSurfaces).not.toContain('electron transport chain');
    expect(generateCloze(input)).toEqual(seeded);
  });

  // Audit regression: these exact sentences previously produced card terms
  // cut at the plural head (`Mitochondrial outer membrane`, `Sodium dependent
  // glucose`) and a truncated fragment blank. The subject must stay whole.
  it('keeps a compound plural subject whole in cards and never blanks a prefix', () => {
    const subjects = [
      ['Mitochondrial outer membrane proteins regulate transport.', 'Mitochondrial outer membrane proteins'],
      ['Mitochondrial outer membrane proteins regulate apoptosis.', 'Mitochondrial outer membrane proteins'],
      ['Sodium dependent glucose transporters move sugars.', 'Sodium dependent glucose transporters'],
      ['Hypoxia inducible factor target proteins bind dna.', 'Hypoxia inducible factor target proteins'],
    ] as const;
    const prefixes = [
      'Mitochondrial outer membrane',
      'Sodium dependent glucose',
      'Hypoxia inducible factor target',
    ];
    for (const [subject, expected] of subjects) {
      const source = `# Probe\n\n${subject}\n`;
      const term = extractCards(source)[0]?.term;
      expect(term, subject).toBe(expected);
      const surfaces = generateCloze({ sourceMarkdown: source, difficulty: 85 }).blanks.map(
        (blank) => source.slice(blank.range.start, blank.range.end),
      );
      for (const prefix of prefixes) {
        expect(surfaces, `${subject}: blanked ${prefix}`).not.toContain(prefix);
      }
    }
  });

  it("limits Gentle's multiword exception to complete fact-card subjects", () => {
    const { source } = fixture('spanish-preterite');
    const input = { sourceMarkdown: source, difficulty: 0 };
    const result = generateCloze(input);
    const surfaces = result.blanks.map((blank) => source.slice(blank.range.start, blank.range.end));
    // Ordinary extractor phrases and object seeds still wait for Focused, but
    // the note's own card subjects are strong enough key-term evidence to keep
    // the easiest exercise non-empty on phrase-heavy notes.
    expect(surfaces).toEqual(['preterite tense', 'Regular -ar verbs']);
    expect(surfaces).not.toContain('completed actions');
    expect(surfaces).not.toContain('Stem-changing verbs');
    expect(generateClozeInternal(input, { factCandidates: false }).blanks).toEqual([]);
    const noPhrases = generateCloze({ ...input, options: { allowPhrases: false } });
    expect(noPhrases.blanks.every((blank) => !source.slice(blank.range.start, blank.range.end).includes(' '))).toBe(true);
  });

  // A card term is the note's own answer side, so a compound card must beat
  // sub-threshold refill prose even when the lexical extractor scores it below
  // the difficulty threshold. These are the four d50 gate misses: a hyphenated
  // proper term, a definition whose predicate the conservative proof cannot
  // read (`occurs`), and ordinary compounds. A one-word sentence subject is
  // only the subject, so it must not displace the compound object.
  it('blanks compound card terms ahead of weaker refill prose', () => {
    const cases: Array<{ id: string; source: string; difficulty: number; term: string }> = [
      {
        id: 'hyphenated proper term',
        source: '# History\n\nThe Estates-General was the representative assembly of the three estates.\n',
        difficulty: 50,
        term: 'Estates-General',
      },
      {
        id: 'plural compound after a predicate the proof misses',
        source:
          '# Search\n\nA sorted array is required because the algorithm discards half the remaining elements.\n',
        difficulty: 50,
        term: 'sorted array',
      },
      {
        id: 'compound before a clause',
        source: '# Slopes\n\nA stationary point occurs where the first derivative is zero or undefined.\n',
        difficulty: 50,
        term: 'stationary point',
      },
    ];
    for (const { id, source, difficulty, term } of cases) {
      const surfaces = generateCloze({ sourceMarkdown: source, difficulty }).blanks.map(
        (blank) => source.slice(blank.range.start, blank.range.end),
      );
      expect(surfaces, id).toContain(term);
    }

    const prose = 'The writer leaves a histone mark that recruits repair factors.';
    const proseSurfaces = generateCloze({ sourceMarkdown: prose, difficulty: 45 }).blanks.map(
      (blank) => prose.slice(blank.range.start, blank.range.end),
    );
    expect(proseSurfaces).toContain('histone mark');
    expect(proseSurfaces).not.toContain('writer');
  });
});
