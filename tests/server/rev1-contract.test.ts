import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../../src/server/app.js';
import { SAMPLE_MARKDOWN } from '../../src/client/sample.js';
import type { TestPaper } from '../../src/core/study.js';

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildServer();
});

afterAll(async () => {
  await app.close();
});

const post = (url: string, payload: unknown) =>
  app.inject({ method: 'POST', url, payload: payload as object });

const testRequest = {
  sourceMarkdown: SAMPLE_MARKDOWN,
  config: {
    count: 8,
    types: ['written', 'choice'],
    answerWith: 'term',
  },
  seed: 'rev1-seed',
};

describe('REV-1 HTTP contract', () => {
  it('rejects cloze shuffle/seed on generate, analyze and grade over real HTTP', async () => {
    const cloze = {
      sourceMarkdown: SAMPLE_MARKDOWN,
      difficulty: 60,
      options: { shuffle: true, seed: 'not-a-cloze-option' },
    };

    for (const url of ['/api/generate', '/api/analyze']) {
      const response = await post(url, cloze);
      expect(response.statusCode, url).toBe(400);
      expect(response.headers['content-type']).toContain('application/problem+json');
      const problem = response.json() as {
        code: string;
        errors?: { path: string; message: string }[];
      };
      expect(problem.code).toBe('VALIDATION');
      expect(problem.errors?.map((issue) => issue.path)).toContain('options');
      const messages = problem.errors?.map((issue) => issue.message).join(' ') ?? '';
      expect(messages).toMatch(/shuffle/);
      expect(messages).toMatch(/seed/);
    }

    const grade = await post('/api/grade', {
      generationInput: cloze,
      exerciseId: 'ex_unused',
      answers: [],
    });
    expect(grade.statusCode).toBe(400);
    expect(grade.json()).toMatchObject({ code: 'VALIDATION' });
  });

  it('rejects generation counts above the core blank ceiling at the HTTP boundary', async () => {
    const base = { sourceMarkdown: SAMPLE_MARKDOWN, difficulty: 60 };
    const cases = [
      { options: { targetBlankCount: 4_001 }, path: 'options.targetBlankCount' },
      { options: { maxBlanksPerBlock: 4_001 }, path: 'options.maxBlanksPerBlock' },
    ] as const;

    for (const testCase of cases) {
      const response = await post('/api/generate', { ...base, options: testCase.options });
      expect(response.statusCode, testCase.path).toBe(400);
      expect(response.headers['content-type']).toContain('application/problem+json');
      const problem = response.json() as { code: string; errors?: { path: string }[] };
      expect(problem.code).toBe('VALIDATION');
      expect(problem.errors?.map((issue) => issue.path)).toContain(testCase.path);
    }

    // The ceiling itself remains a valid request and is served normally.
    const allowed = await post('/api/generate', {
      ...base,
      options: { targetBlankCount: 4_000, maxBlanksPerBlock: 4_000 },
    });
    expect(allowed.statusCode).toBe(200);
    expect((allowed.json() as { blanks: unknown[] }).blanks.length).toBeGreaterThan(0);
  });

  it('keeps the real study seed deterministic at the HTTP boundary', async () => {
    const first = await post('/api/test', testRequest);
    const second = await post('/api/test', testRequest);
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect((second.json() as TestPaper).testId).toBe((first.json() as TestPaper).testId);
    expect(second.json()).toEqual(first.json());

    const other = await post('/api/test', { ...testRequest, seed: 'rev1-other-seed' });
    expect(other.statusCode).toBe(200);
    expect(other.json()).not.toEqual(first.json());
  });

  it('never blanks a parenthesized enumeration label over real HTTP', async () => {
    const sourceMarkdown =
      'Follow these steps: (1) Add the enzyme. (2) Incubate at 37 °C. (3) Measure absorbance.';
    const response = await post('/api/generate', { sourceMarkdown, difficulty: 100 });
    expect(response.statusCode).toBe(200);
    const blanks = (response.json() as { blanks: { range: { start: number; end: number } }[] })
      .blanks;
    const texts = blanks.map((blank) => sourceMarkdown.slice(blank.range.start, blank.range.end));
    expect(texts).not.toContain('1');
    expect(texts.filter((text) => /^\d+$/u.test(text))).toEqual([]);
    expect(texts.length).toBeGreaterThan(0);

    // A parenthesized quantity is still one whole blank; only a lone label
    // digit is navigation.
    const quantitySource = 'The sample is stored at (4 °C). Insulin regulates blood sugar.';
    const quantity = await post('/api/generate', { sourceMarkdown: quantitySource, difficulty: 100 });
    expect(quantity.statusCode).toBe(200);
    const quantityTexts = (
      quantity.json() as { blanks: { range: { start: number; end: number } }[] }
    ).blanks.map((blank) => quantitySource.slice(blank.range.start, blank.range.end));
    expect(quantityTexts).toContain('4 °C');
  });

  it('keeps a saved card edit whose extracted id no longer exists', async () => {
    const sourceMarkdown = '**ATP**: cellular energy currency.';
    const staleId = 'card_00000000000000ff';

    // Card ids are content-derived: a refreshed extraction re-keys the card
    // and leaves the saved edit pointing at the old id. The learner's text
    // must survive as a card, not vanish from a 200 response.
    const stale = await post('/api/cards', {
      sourceMarkdown,
      edits: {
        changed: { [staleId]: { term: 'Learner term', definition: 'Learner definition.' } },
      },
    });
    expect(stale.statusCode).toBe(200);
    const kept = (stale.json() as { cards: { id: string; term: string; definition: string }[] })
      .cards;
    expect(
      kept.some(
        (card) => card.term === 'Learner term' && card.definition === 'Learner definition.',
      ),
    ).toBe(true);
    expect(kept.some((card) => card.id === staleId)).toBe(false);

    // A refreshed card with the same term still gets one card, and the
    // learner's edited text wins the dedupe against the new extraction.
    const fresh = (await post('/api/cards', { sourceMarkdown })).json() as {
      cards: { term: string }[];
    };
    const term = fresh.cards[0]?.term as string;
    const refreshed = await post('/api/cards', {
      sourceMarkdown,
      edits: { changed: { [staleId]: { term, definition: 'Energy the cell can spend.' } } },
    });
    const cards = (
      refreshed.json() as { cards: { term: string; definition: string }[] }
    ).cards;
    expect(cards.filter((card) => card.term === term)).toHaveLength(1);
    expect(cards.find((card) => card.term === term)?.definition).toBe(
      'Energy the cell can spend.',
    );
  });

  it('never offers a verb tail after an unblankable inline span', async () => {
    const sourceMarkdown = [
      'The **electron transport chain** produces ATP.',
      'The `membrane` exports protons.',
      'The **cell membrane** regulates transport.',
    ].join('\n\n');
    const response = await post('/api/generate', { sourceMarkdown, difficulty: 100 });
    expect(response.statusCode).toBe(200);
    const texts = (
      response.json() as { blanks: { range: { start: number; end: number } }[] }
    ).blanks.map((blank) => sourceMarkdown.slice(blank.range.start, blank.range.end));
    expect(texts).not.toContain('produces ATP');
    expect(texts).not.toContain('exports protons');
    expect(texts).toContain('cell membrane');
  });

  it('never blanks a modifier prefix of a determiner-less compound subject', async () => {
    const cases = [
      'Electron transport chains produce ATP in mitochondria.',
      'Electron transport chain produces water.',
    ];
    for (const sourceMarkdown of cases) {
      for (const difficulty of [50, 75, 100]) {
        const response = await post('/api/generate', { sourceMarkdown, difficulty });
        if (response.statusCode === 200) {
          const texts = (
            response.json() as { blanks: { range: { start: number; end: number } }[] }
          ).blanks.map((blank) => sourceMarkdown.slice(blank.range.start, blank.range.end));
          // `Electron transport` is the modifier half of `electron transport
          // chain`, never a whole term at any difficulty.
          expect(texts, `${sourceMarkdown} @${difficulty}`).not.toContain('Electron transport');
        } else {
          // No whole term is provable at this difficulty: the route reports
          // that instead of emitting the half-term.
          expect(response.statusCode, `${sourceMarkdown} @${difficulty}`).toBe(422);
        }
      }
    }

    const control = 'Gap junctions function in signalling.';
    const controlTexts = (
      (await post('/api/generate', { sourceMarkdown: control, difficulty: 75 })).json() as {
        blanks: { range: { start: number; end: number } }[];
      }
    ).blanks.map((blank) => control.slice(blank.range.start, blank.range.end));
    expect(controlTexts).toContain('Gap junctions');
  });

  it('rejects an include range that splits one grapheme cluster', async () => {
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
    const familySource = `The family ${family} shares a home.`;
    const familyStart = familySource.indexOf(family);
    const generate = (sourceMarkdown: string, start: number, end: number) =>
      post('/api/generate', {
        sourceMarkdown,
        difficulty: 50,
        options: { targetBlankCount: 1 },
        overrides: { include: [{ range: { start, end } }] },
      });

    // The whole cluster is one blankable symbol span.
    const wholeFamily = await generate(familySource, familyStart, familyStart + family.length);
    expect(wholeFamily.statusCode).toBe(200);
    expect(
      (wholeFamily.json() as { blanks: { range: { start: number; end: number } }[] }).blanks,
    ).toEqual([
      expect.objectContaining({ range: { start: familyStart, end: familyStart + family.length } }),
    ]);

    // One code point of the ZWJ sequence, or half of a flag, is not a term.
    const partialFamily = await generate(familySource, familyStart, familyStart + 2);
    expect(partialFamily.statusCode).toBe(422);
    expect(partialFamily.json()).toMatchObject({ code: 'OVERRIDE_FRAGMENT' });

    const flag = '\u{1F1EB}\u{1F1F7}';
    const flagSource = `The flag ${flag} waves.`;
    const flagStart = flagSource.indexOf(flag);
    const partialFlag = await generate(flagSource, flagStart, flagStart + 2);
    expect(partialFlag.statusCode).toBe(422);
    expect(partialFlag.json()).toMatchObject({ code: 'OVERRIDE_FRAGMENT' });
  });

  it('blanks every copy of a duplicated paragraph instead of erasing the exercise', async () => {
    const paragraph = 'Mitochondria produce ATP through oxidative phosphorylation.';
    const source = `${paragraph}\n\n${paragraph}`;
    const duplicated = await post('/api/generate', {
      sourceMarkdown: source,
      difficulty: 50,
      options: { targetBlankCount: 2 },
    });
    expect(duplicated.statusCode).toBe(200);
    const body = duplicated.json() as {
      blanks: { range: { start: number; end: number } }[];
      clozeMarkdown: string;
    };
    expect(body.blanks.map((blank) => source.slice(blank.range.start, blank.range.end))).toEqual([
      'ATP',
      'ATP',
    ]);
    // Both occurrences must be hidden: leaving either visible leaks the answer.
    expect(body.clozeMarkdown).not.toContain('ATP');

    const unique = await post('/api/generate', {
      sourceMarkdown: paragraph,
      difficulty: 50,
      options: { targetBlankCount: 2 },
    });
    expect(unique.statusCode).toBe(200);
    expect(
      (unique.json() as { blanks: unknown[] }).blanks.length,
    ).toBe(1);
  });

  it('accepts a whole word that is the subject of a proven predicate', async () => {
    const includeRange = (sourceMarkdown: string, start: number, end: number) =>
      post('/api/generate', {
        sourceMarkdown,
        difficulty: 50,
        options: { targetBlankCount: 1 },
        overrides: { include: [{ range: { start, end } }] },
      });

    const source = 'Coffee serves energy.';
    const subject = await includeRange(source, 0, 'Coffee'.length);
    expect(subject.statusCode).toBe(200);
    expect(
      (subject.json() as { blanks: { range: { start: number; end: number } }[] }).blanks,
    ).toEqual([expect.objectContaining({ range: { start: 0, end: 'Coffee'.length } })]);

    // The same visible word in NFD must be accepted whole, including the mark.
    const nfd = 'Cafe\u0301 serves coffee.';
    const nfdSubject = await includeRange(nfd, 0, 'Cafe\u0301'.length);
    expect(nfdSubject.statusCode).toBe(200);
    expect(
      (nfdSubject.json() as { blanks: { range: { start: number; end: number } }[] }).blanks,
    ).toEqual([expect.objectContaining({ range: { start: 0, end: 'Cafe\u0301'.length } })]);

    // The base letters alone would split the visible glyph and stay refused.
    const splitNfd = await includeRange(nfd, 0, 'Cafe'.length);
    expect(splitNfd.statusCode).toBe(422);
    expect(splitNfd.json()).toMatchObject({ code: 'OVERRIDE_FRAGMENT' });

    const text = await post('/api/generate', {
      sourceMarkdown: source,
      difficulty: 50,
      options: { targetBlankCount: 1 },
      overrides: { include: [{ text: 'Coffee' }] },
    });
    expect(text.statusCode).toBe(200);

    // A head inside a compound subject is still a fragment.
    const compound = 'Ames test detects mutations.';
    const testStart = compound.indexOf('test');
    const compoundHead = await includeRange(compound, testStart, testStart + 'test'.length);
    expect(compoundHead.statusCode).toBe(422);
    expect(compoundHead.json()).toMatchObject({ code: 'OVERRIDE_FRAGMENT' });

    const term = 'The protein quality control system depends on chaperones.';
    const proteinStart = term.indexOf('protein');
    const termFragment = await includeRange(
      term,
      proteinStart,
      proteinStart + 'protein'.length,
    );
    expect(termFragment.statusCode).toBe(422);
    expect(termFragment.json()).toMatchObject({ code: 'OVERRIDE_FRAGMENT' });
  });
});
