import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../../src/server/app.js';
import { buildAnkiClozeText } from '../../src/client/exportAnki.js';
import { parseMarkdownDocument } from '../../src/core/markdown.js';
import type {
  AnalyzeResponse,
  GenerateResponse,
  GenerationInput,
  GradeResponse,
} from '../../src/core/types.js';

function exampleSource(name: string): string {
  return readFileSync(new URL(`../../examples/${name}`, import.meta.url), 'utf8');
}

function assertNoAnswerSurfaceVisible(
  sourceMarkdown: string,
  blanks: readonly { range: { start: number; end: number } }[],
): void {
  const chars = sourceMarkdown.split('');
  for (const blank of blanks) {
    for (let i = blank.range.start; i < blank.range.end; i += 1) chars[i] = ' ';
  }
  const visible = chars.join('').replace(/\s+/g, ' ').toLowerCase();
  for (const blank of blanks) {
    const surface = sourceMarkdown.slice(blank.range.start, blank.range.end).trim();
    if (surface === '') continue;
    expect(
      visible.includes(surface.replace(/\s+/g, ' ').toLowerCase()),
      `answer ${JSON.stringify(surface)} is still readable outside its blank`,
    ).toBe(false);
  }
}

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildServer();
});

afterAll(async () => {
  await app.close();
});

async function generate(
  sourceMarkdown: string,
  difficulty: number,
): Promise<{ statusCode: number; body: GenerateResponse }> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/generate',
    payload: { sourceMarkdown, difficulty },
  });
  return { statusCode: response.statusCode, body: response.json() as GenerateResponse };
}

describe('study-guide generation end to end', () => {
  it('returns an example-safe exercise and grades it through the HTTP API', async () => {
    const source = exampleSource('thermodynamics-study-guide.md');
    const difficulty = 85;
    const { statusCode, body } = await generate(source, difficulty);

    expect(statusCode).toBe(200);
    // Unique-answer mode is the default; repeated terms that would leak are
    // removed rather than blanked more than once.
    expect(body.blanks.length).toBeGreaterThanOrEqual(7);
    assertNoAnswerSurfaceVisible(source, body.blanks);

    const illustrative = parseMarkdownDocument(source).illustrativeSpans;
    for (const blank of body.blanks) {
      const hit = illustrative.find(
        (span) => blank.range.start < span.range.end && span.range.start < blank.range.end,
      );
      expect(
        hit,
        `blank ${JSON.stringify(source.slice(blank.range.start, blank.range.end))} landed in an example`,
      ).toBeUndefined();
    }

    for (const phrase of [
      'For example, compressing a gas in an insulated cylinder',
      'Common spontaneous processes include ice melting above 0 °C',
      'A rigid 2 L flask contains nitrogen at 300 K',
    ]) {
      expect(body.clozeMarkdown).toContain(phrase);
    }

    const answers = body.blanks.map((blank) =>
      source.slice(blank.range.start, blank.range.end).trim().toLowerCase(),
    );
    expect(new Set(answers).size).toBe(answers.length);

    const first = body.blanks[0];
    expect(first).toBeDefined();
    const generationInput: GenerationInput = { sourceMarkdown: source, difficulty };
    const expected = source.slice(first!.range.start, first!.range.end);
    const gradeResponse = await app.inject({
      method: 'POST',
      url: '/api/grade',
      payload: {
        generationInput,
        exerciseId: body.exerciseId,
        answers: [{ blankId: first!.blankId, value: expected }],
      },
    });
    expect(gradeResponse.statusCode).toBe(200);
    const graded = gradeResponse.json() as GradeResponse;
    expect(graded.results.find((result) => result.blankId === first!.blankId)?.status).toBe(
      'correct',
    );
  });

  it('keeps both example guides quiz-sized with a monotonic density ramp', async () => {
    for (const name of ['cell-biology-notes.md', 'thermodynamics-study-guide.md']) {
      const source = exampleSource(name);
      const counts: number[] = [];
      for (const difficulty of [45, 70, 85]) {
        const { statusCode, body } = await generate(source, difficulty);
        expect(statusCode, `${name} @${difficulty}`).toBe(200);
        // A guide is a quiz, not a two-blank stub; every surviving blank must
        // still be a complete term and its answer must stay hidden.
        assertNoAnswerSurfaceVisible(source, body.blanks);
        counts.push(body.blanks.length);
      }
      expect(counts[0], `${name} @45 collapsed to ${counts[0]} blanks`).toBeGreaterThanOrEqual(5);
      expect(counts[0], `${name} counts`).toBeLessThan(counts[1] as number);
      expect(counts[1], `${name} counts`).toBeLessThan(counts[2] as number);
    }
  });

  it('handles notes-style input with examples and sample questions', async () => {
    const source = exampleSource('cell-biology-notes.md');
    const { statusCode, body } = await generate(source, 80);

    expect(statusCode).toBe(200);
    // Every surviving blank must be fully hidden; a short note yields five.
    expect(body.blanks.length).toBeGreaterThanOrEqual(5);
    assertNoAnswerSurfaceVisible(source, body.blanks);
    const answers = body.blanks.map((blank) =>
      source.slice(blank.range.start, blank.range.end).trim().toLowerCase(),
    );
    expect(new Set(answers).size).toBe(answers.length);

    const illustrative = parseMarkdownDocument(source).illustrativeSpans;
    expect(illustrative.length).toBeGreaterThan(0);
    for (const blank of body.blanks) {
      expect(
        illustrative.some(
          (span) => blank.range.start < span.range.end && span.range.start < blank.range.end,
        ),
      ).toBe(false);
    }
    expect(body.clozeMarkdown).toContain('---\ntitle: Cell biology notes\ntags: [cells, membranes, transport]\n---');
    expect(body.clozeMarkdown).toContain('For instance, a red blood cell');
    expect(body.clozeMarkdown).toContain('The pump moves three sodium ions out');
    expect(body.clozeMarkdown).toContain('Why does a cell with a damaged membrane');
  });

  it('blanks whole fractions and accepts normalization-equivalent include selectors', async () => {
    const source = [
      'The reaction uses 1/2 mole of carbon and 3/4 volume of oxygen at 300°C.',
      'Water is H2O and the product is released slowly.',
    ].join('\n\n');

    const generated = await generate(source, 80);
    expect(generated.statusCode).toBe(200);
    const surfaces = generated.body.blanks.map((blank) =>
      source.slice(blank.range.start, blank.range.end),
    );
    expect(surfaces).toContain('1/2');
    expect(surfaces).toContain('3/4');
    expect(surfaces).not.toContain('1');
    expect(surfaces).not.toContain('2');
    expect(surfaces).not.toContain('3');
    expect(surfaces).not.toContain('4');

    for (const text of ['300 °C', 'H₂O']) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/generate',
        payload: { sourceMarkdown: source, difficulty: 80, overrides: { include: [{ text }] } },
      });
      expect(response.statusCode, `${text} should be a resolvable include`).toBe(200);
      const body = response.json() as GenerateResponse;
      const normalized = text === '300 °C' ? '300°C' : 'H2O';
      expect(
        body.blanks.some((blank) => source.slice(blank.range.start, blank.range.end) === normalized),
        `${text} should produce a blank for ${normalized}`,
      ).toBe(true);
    }
  });

  it('does not blank explicitly included illustrative content and reports the rejection', async () => {
    const source = [
      '## Example: phase changes',
      '',
      'For example, ice melts in a warm room.',
      '',
      '## Key terms',
      '',
      '**Entropy** measures disorder in an isolated system.',
    ].join('\n');
    const response = await app.inject({
      method: 'POST',
      url: '/api/generate',
      payload: {
        sourceMarkdown: source,
        difficulty: 85,
        overrides: { include: [{ text: 'ice' }] },
      },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json() as GenerateResponse;
    const illustrative = parseMarkdownDocument(source).illustrativeSpans;
    expect(
      body.blanks.some((blank) =>
        illustrative.some(
          (span) => blank.range.start < span.range.end && span.range.start < blank.range.end,
        ),
      ),
    ).toBe(false);
    expect(body.warnings.some((warning) => warning.code === 'MANUAL_OVERRIDE_REJECTED')).toBe(true);
  });

  it('rejects a manual include whose answer stays visible and names the leak', async () => {
    const source = 'Water is H2O and the product is H2O.';
    const response = await app.inject({
      method: 'POST',
      url: '/api/generate',
      payload: {
        sourceMarkdown: source,
        difficulty: 85,
        overrides: { include: [{ text: 'H2O' }] },
      },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json() as GenerateResponse;
    expect(
      body.blanks.some(
        (blank) => source.slice(blank.range.start, blank.range.end) === 'H2O',
      ),
    ).toBe(false);
    expect(body.warnings.some((warning) => warning.code === 'ANSWER_VISIBLE')).toBe(true);
    expect(body.warnings.some((warning) => warning.code === 'MANUAL_OVERRIDE_APPLIED')).toBe(false);
    assertNoAnswerSurfaceVisible(source, body.blanks);
  });

  it('resolves verbatim override phrases outside the candidate catalogue', async () => {
    const source = [
      'The unfolded protein response is triggered by stress.',
      'The protein quality control system depends on chaperones.',
      'The membrane trafficking pathway moves cargo between compartments.',
      'The sodium dependent glucose transporters move sugars.',
      'The isolated system exchanges neither matter nor energy.',
    ].join('\n\n');
    const cases = [
      { term: 'unfolded protein response', fragments: ['protein', 'response'] },
      { term: 'protein quality control', fragments: ['protein', 'control'] },
      { term: 'membrane trafficking', fragments: ['membrane', 'trafficking'] },
      { term: 'sodium dependent glucose transporters', fragments: ['sodium', 'glucose', 'transporters'] },
    ];

    const fragmentRangeStart = source.indexOf('protein quality control');
    const fragmentRange = await app.inject({
      method: 'POST',
      url: '/api/generate',
      payload: {
        sourceMarkdown: source,
        difficulty: 70,
        overrides: {
          include: [
            {
              range: {
                start: fragmentRangeStart,
                end: fragmentRangeStart + 'protein'.length,
              },
            },
          ],
        },
      },
    });
    expect(fragmentRange.statusCode).toBe(422);
    expect(fragmentRange.json()).toMatchObject({ code: 'OVERRIDE_FRAGMENT' });

    for (const difficulty of [45, 70, 85]) {
      for (const { term, fragments } of cases) {
        const included = await app.inject({
          method: 'POST',
          url: '/api/generate',
          payload: {
            sourceMarkdown: source,
            difficulty,
            overrides: { include: [{ text: term }] },
          },
        });
        expect(included.statusCode, `include ${term} @${difficulty}`).toBe(200);
        const includedBody = included.json() as GenerateResponse;
        expect(
          includedBody.blanks.map((blank) => source.slice(blank.range.start, blank.range.end)),
          `include ${term} @${difficulty}`,
        ).toContain(term);

        const excluded = await app.inject({
          method: 'POST',
          url: '/api/generate',
          payload: {
            sourceMarkdown: source,
            difficulty,
            overrides: { exclude: [{ text: term }] },
          },
        });
        if (difficulty === 45 && term === 'protein quality control') {
          // Shadowing the `dependent glucose` prefix leaves `control system`
          // as the only 45 blank; excluding its containing phrase correctly
          // leaves no usable blank. The request must fail closed, not emit a
          // fragment of the excluded phrase.
          expect(excluded.statusCode, `exclude ${term} @${difficulty}`).toBe(422);
          expect(excluded.json()).toMatchObject({ code: 'NO_ELIGIBLE_CANDIDATES' });
          continue;
        }
        expect(excluded.statusCode, `exclude ${term} @${difficulty}`).toBe(200);
        const excludedBody = excluded.json() as GenerateResponse;
        const excludedTexts = excludedBody.blanks.map((blank) =>
          source.slice(blank.range.start, blank.range.end),
        );
        for (const fragment of fragments) {
          expect(excludedTexts, `exclude ${term} left ${fragment}`).not.toContain(fragment);
        }

        for (const fragment of fragments) {
          const rejected = await app.inject({
            method: 'POST',
            url: '/api/generate',
            payload: {
              sourceMarkdown: source,
              difficulty,
              overrides: { include: [{ text: fragment }] },
            },
          });
          expect(rejected.statusCode, `include fragment ${fragment} @${difficulty}`).toBe(422);
          expect(rejected.json()).toMatchObject({ code: 'OVERRIDE_FRAGMENT' });
        }
      }
    }
  });

  it('upgrades or rejects multiword prefixes of a longer nominal run', async () => {
    const cases = [
      {
        source: 'The Ribosomal protein gene clusters expand.',
        term: 'Ribosomal protein',
        upgraded: 'Ribosomal protein gene',
      },
      {
        source: 'Ribosomal protein gene clusters expand during growth.',
        term: 'Ribosomal protein',
        upgraded: null,
      },
      {
        source: 'Hypoxia inducible factor target genes activate.',
        term: 'Hypoxia inducible',
        upgraded: null,
      },
      {
        source: 'Sodium dependent glucose transporters move sugars.',
        term: 'Sodium dependent',
        upgraded: null,
      },
    ];
    for (const { source, term, upgraded } of cases) {
      for (const difficulty of [45, 70, 85]) {
        const response = await app.inject({
          method: 'POST',
          url: '/api/generate',
          payload: { sourceMarkdown: source, difficulty, overrides: { include: [{ text: term }] } },
        });
        if (upgraded === null) {
          expect(response.statusCode, `${term} @${difficulty}`).toBe(422);
          expect(response.json()).toMatchObject({ code: 'OVERRIDE_FRAGMENT' });
          continue;
        }
        expect(response.statusCode, `${term} @${difficulty}`).toBe(200);
        const body = response.json() as GenerateResponse;
        const texts = body.blanks.map((blank) => source.slice(blank.range.start, blank.range.end));
        expect(texts, `${term} @${difficulty}`).toContain(upgraded);
        expect(texts, `${term} @${difficulty}`).not.toContain(term);
      }
    }
  });

  it('still includes an uncatalogued noun-ending phrase verbatim', async () => {
    const source = 'The protein quality control system depends on chaperones.';
    const response = await app.inject({
      method: 'POST',
      url: '/api/generate',
      payload: {
        sourceMarkdown: source,
        difficulty: 70,
        overrides: { include: [{ text: 'protein quality control' }] },
      },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as GenerateResponse;
    const texts = body.blanks.map((blank) => source.slice(blank.range.start, blank.range.end));
    expect(texts).toContain('protein quality control');
  });

  it('does not blank structural table header labels', async () => {
    const source = [
      '# Cell transport',
      '',
      '| Process | Example |',
      '| --- | --- |',
      '| Osmosis | Water crosses a membrane. |',
      '| Diffusion | Dye spreads through water. |',
      '',
      '**Mitochondria** carry out **oxidative phosphorylation**.',
    ].join('\n');
    const response = await app.inject({
      method: 'POST',
      url: '/api/generate',
      payload: { sourceMarkdown: source, difficulty: 85 },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json() as GenerateResponse;
    const surfaces = body.blanks.map((blank) => source.slice(blank.range.start, blank.range.end));
    expect(surfaces).not.toContain('Process');
    expect(surfaces).not.toContain('Example');

    const forced = await app.inject({
      method: 'POST',
      url: '/api/generate',
      payload: {
        sourceMarkdown: source,
        difficulty: 85,
        overrides: { include: [{ text: 'Process' }] },
      },
    });
    expect(forced.statusCode).toBe(200);
    const forcedBody = forced.json() as GenerateResponse;
    expect(
      forcedBody.blanks.some(
        (blank) => source.slice(blank.range.start, blank.range.end) === 'Process',
      ),
    ).toBe(false);
    expect(
      forcedBody.warnings.some((warning) => warning.code === 'MANUAL_OVERRIDE_REJECTED'),
    ).toBe(true);
  });

  it('explains an all-repeat document instead of returning a bare 422', async () => {
    const unit = 'mitochondria is the powerhouse of the cell. ';
    const source = unit.repeat(Math.ceil((95 * 1024) / unit.length)).slice(0, 95 * 1024);
    const response = await app.inject({
      method: 'POST',
      url: '/api/generate',
      payload: { sourceMarkdown: source, difficulty: 85 },
    });

    expect(response.statusCode).toBe(422);
    const problem = response.json() as {
      code: string;
      detail?: string;
      warnings?: Array<{ code: string; message: string }>;
    };
    expect(problem.code).toBe('NO_ELIGIBLE_CANDIDATES');
    expect(problem.detail).toMatch(/No usable blank/i);
    expect(problem.warnings?.some((warning) => warning.code === 'NO_USABLE_BLANKS')).toBe(true);
  });

  it('keeps a mid-surrogate include range code-point safe over HTTP', async () => {
    const source = 'The atom is 😀 and energy flows through the thermodynamic system.';
    const emoji = source.indexOf('😀');
    const response = await app.inject({
      method: 'POST',
      url: '/api/generate',
      payload: {
        sourceMarkdown: source,
        difficulty: 50,
        overrides: { include: [{ range: { start: emoji + 1, end: emoji + 2 } }] },
      },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json() as GenerateResponse;
    expect(body.blanks).toHaveLength(1);
    expect(source.slice(body.blanks[0]!.range.start, body.blanks[0]!.range.end)).toBe('😀');
    expect(body.clozeMarkdown).not.toMatch(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
    );
  });

  it('reports example candidates as ineligible on the notes/analyze path', async () => {
    const source = exampleSource('cell-biology-notes.md');
    const response = await app.inject({
      method: 'POST',
      url: '/api/analyze',
      payload: { sourceMarkdown: source, difficulty: 80 },
    });
    expect(response.statusCode).toBe(200);
    const analysis = response.json() as {
      candidates: Array<{ surface: string; eligible: boolean; ineligibleReasons: string[] }>;
      stats: { eligibleCandidateCount: number; candidateCount: number };
    };
    expect(analysis.stats.candidateCount).toBeGreaterThan(0);
    expect(analysis.stats.eligibleCandidateCount).toBeGreaterThan(0);
    const exampleCandidates = analysis.candidates.filter((candidate) =>
      candidate.ineligibleReasons.includes('illustrative-example'),
    );
    expect(exampleCandidates.length).toBeGreaterThan(0);
    expect(exampleCandidates.every((candidate) => candidate.eligible === false)).toBe(true);
  });

  it('returns a clear 422 when a document contains only illustrative content', async () => {
    const source = [
      '## Example: one',
      '',
      'For example, ice melts in a warm room.',
      '',
      '## Worked example: two',
      '',
      'A gas expands isothermally and does work.',
    ].join('\n');

    const response = await app.inject({
      method: 'POST',
      url: '/api/generate',
      payload: { sourceMarkdown: source, difficulty: 80 },
    });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ code: 'NO_ELIGIBLE_CANDIDATES' });
  });

  it('rejects whitespace-only content and oversized input without crashing', async () => {
    const blank = await app.inject({
      method: 'POST',
      url: '/api/generate',
      payload: { sourceMarkdown: '   ', difficulty: 50 },
    });
    expect(blank.statusCode).toBe(422);
    expect(blank.json()).toMatchObject({ code: 'NO_ELIGIBLE_CANDIDATES' });

    const oversized = 'Photosynthesis converts light energy. '.repeat(4000);
    const response = await app.inject({
      method: 'POST',
      url: '/api/generate',
      payload: { sourceMarkdown: oversized, difficulty: 50 },
    });
    expect(response.statusCode).toBe(413);
    expect(response.json()).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
  });

  it('keeps each include alias with its own blank through target and backfill', async () => {
    const source = [
      'The sodium pump exports three sodium ions for each ATP hydrolysed.',
      'The proton pump acidifies the vacuole and the calcium pump restores the resting gradient.',
      'The mitochondrial membrane maintains the proton gradient across the inner membrane.',
      'The sodium gradient drives glucose transport into the cell.',
    ].join('\n\n');
    const terms = [
      { surface: 'sodium pump', alias: 'Na+/K+ pump' },
      { surface: 'proton pump', alias: 'H+ pump' },
      { surface: 'calcium pump', alias: 'Ca2+ pump' },
    ];
    const analyzed = await app.inject({
      method: 'POST',
      url: '/api/analyze',
      payload: { sourceMarkdown: source },
    });
    expect(analyzed.statusCode).toBe(200);
    const analysis = analyzed.json() as AnalyzeResponse;
    const candidateBySurface = new Map(
      analysis.candidates.map((candidate) => [candidate.surface, candidate]),
    );

    for (const difficulty of [45, 70, 85]) {
      for (const mode of ['text', 'candidateId'] as const) {
        const include = terms.map(({ surface, alias }) => {
          const candidate = candidateBySurface.get(surface);
          expect(candidate, `missing candidate ${surface}`).toBeDefined();
          return mode === 'text'
            ? { text: surface, acceptedAnswers: [alias] }
            : { candidateId: candidate!.candidateId, acceptedAnswers: [alias] };
        });

        for (const targetBlankCount of [5, 12]) {
          const generationInput: GenerationInput = {
            sourceMarkdown: source,
            difficulty,
            options: { targetBlankCount },
            overrides: { include },
          };
          const generated = await app.inject({
            method: 'POST',
            url: '/api/generate',
            payload: generationInput,
          });
          expect(
            generated.statusCode,
            `${mode} @${difficulty} target ${targetBlankCount}`,
          ).toBe(200);
          const generatedBody = generated.json() as GenerateResponse;
          expect(
            generatedBody.blanks.length,
            `${mode} @${difficulty} target ${targetBlankCount}`,
          ).toBeGreaterThanOrEqual(terms.length);

          for (const { surface, alias } of terms) {
            const candidate = candidateBySurface.get(surface)!;
            const blank = generatedBody.blanks.find(
              (entry) =>
                entry.range.start === candidate.range.start &&
                entry.range.end === candidate.range.end,
            );
            expect(
              blank,
              `${mode} @${difficulty} target ${targetBlankCount} missing ${surface}`,
            ).toBeDefined();
            const foreignAlias = terms.find((term) => term.surface !== surface)!.alias;

            for (const [value, status, matchedAlias] of [
              [surface, 'correct', null],
              [alias, 'correct', alias],
              [foreignAlias, 'incorrect', null],
              ['protein', 'incorrect', null],
            ] as const) {
              const graded = await app.inject({
                method: 'POST',
                url: '/api/grade',
                payload: {
                  generationInput,
                  exerciseId: generatedBody.exerciseId,
                  answers: [{ blankId: blank!.blankId, value }],
                },
              });
              expect(
                graded.statusCode,
                `${mode} @${difficulty} target ${targetBlankCount} ${surface} ${value}`,
              ).toBe(200);
              const result = (graded.json() as GradeResponse).results.find(
                (entry) => entry.blankId === blank!.blankId,
              );
              expect(
                result,
                `${mode} @${difficulty} target ${targetBlankCount} ${surface} ${value}`,
              ).toMatchObject({ status, matchedAlias });
              if (value === alias) {
                expect(result?.expected).toBe(surface);
              }
            }
          }
        }
      }
    }
  });

  it('accepts a proven whole term followed by a third-person predicate', async () => {
    const source = 'Lactate dehydrogenase converts pyruvate into lactate during fermentation.';
    for (const difficulty of [45, 70, 85]) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/generate',
        payload: {
          sourceMarkdown: source,
          difficulty,
          overrides: { include: [{ text: 'Lactate dehydrogenase' }] },
        },
      });
      expect(response.statusCode, `@${difficulty}`).toBe(200);
      const body = response.json() as GenerateResponse;
      expect(
        body.blanks.some(
          (blank) => source.slice(blank.range.start, blank.range.end) === 'Lactate dehydrogenase',
        ),
        `@${difficulty}`,
      ).toBe(true);
    }
  });

  it('refuses bare function-word includes in every selector form', async () => {
    const source =
      'The sodium channels open together during the pulse and they are not slow because the gradient must remain stable while the cell rapidly recovers.';
    const analyzed = await app.inject({
      method: 'POST',
      url: '/api/analyze',
      payload: { sourceMarkdown: source },
    });
    expect(analyzed.statusCode).toBe(200);
    const candidates = (analyzed.json() as AnalyzeResponse).candidates;

    for (const word of [
      'during',
      'and',
      'because',
      'the',
      'they',
      'are',
      'must',
      'together',
      'not',
      'rapidly',
      'while',
    ]) {
      const candidate = candidates.find((entry) => entry.surface === word);
      expect(candidate, `missing candidate ${word}`).toBeDefined();
      const forms = [
        { label: 'text', selector: { text: word } },
        { label: 'range', selector: { range: candidate!.range } },
        { label: 'candidateId', selector: { candidateId: candidate!.candidateId } },
      ];
      for (const difficulty of [45, 70, 85]) {
        for (const { label, selector } of forms) {
          const response = await app.inject({
            method: 'POST',
            url: '/api/generate',
            payload: { sourceMarkdown: source, difficulty, overrides: { include: [selector] } },
          });
          expect(response.statusCode, `${word} ${label} @${difficulty}`).toBe(422);
          expect(response.json(), `${word} ${label} @${difficulty}`).toMatchObject({
            code: 'OVERRIDE_FRAGMENT',
          });
          expect((response.json() as { blanks?: unknown }).blanks).toBeUndefined();
        }
      }
    }
  });

  it('refuses verb and single-word fragment include selectors in every form', async () => {
    const cases = [
      { source: 'The two sodium channels open together.', fragment: 'open' },
      { source: 'The sodium pump exports sodium ions.', fragment: 'exports' },
      { source: 'The motor proteins bind the cargo receptors.', fragment: 'bind' },
      { source: 'The potassium channels open during depolarization.', fragment: 'potassium' },
      {
        source: 'Each of the carrier proteins imports one glucose molecule.',
        fragment: 'carrier',
      },
      { source: 'The membrane proteins anchor the cytoskeleton.', fragment: 'membrane' },
      { source: 'The voltage gated calcium channels open.', fragment: 'voltage' },
      {
        source: 'Sodium dependent glucose transporters use the sodium gradient.',
        fragment: 'dependent',
      },
    ];

    for (const { source, fragment } of cases) {
      const analyzed = await app.inject({
        method: 'POST',
        url: '/api/analyze',
        payload: { sourceMarkdown: source },
      });
      expect(analyzed.statusCode).toBe(200);
      const candidates = (analyzed.json() as AnalyzeResponse).candidates;
      const fragmentCandidate = candidates.find((candidate) => candidate.surface === fragment);
      expect(fragmentCandidate, `missing candidate ${fragment}`).toBeDefined();
      const forms = [
        { label: 'text', selector: { text: fragment } },
        { label: 'range', selector: { range: fragmentCandidate!.range } },
        { label: 'candidateId', selector: { candidateId: fragmentCandidate!.candidateId } },
      ];

      for (const difficulty of [45, 70, 85]) {
        for (const { label, selector } of forms) {
          const response = await app.inject({
            method: 'POST',
            url: '/api/generate',
            payload: { sourceMarkdown: source, difficulty, overrides: { include: [selector] } },
          });
          expect(response.statusCode, `${fragment} ${label} @${difficulty}`).toBe(422);
          expect(response.json(), `${fragment} ${label} @${difficulty}`).toMatchObject({
            code: 'OVERRIDE_FRAGMENT',
          });
          expect(
            (response.json() as { blanks?: unknown }).blanks,
            `${fragment} ${label} @${difficulty}`,
          ).toBeUndefined();
        }
      }
    }
  });

  it('refuses include selectors that name a shadowed phrase head', async () => {
    const cases = [
      { source: 'The red blood cell swells in pure water.', fragment: 'red blood' },
      {
        source: 'Sodium dependent glucose transporters move sugars.',
        fragment: 'dependent glucose',
      },
      {
        source: 'Gibbs free energy combines enthalpy and entropy.',
        fragment: 'free energy',
      },
    ];

    for (const { source, fragment } of cases) {
      const analyzed = await app.inject({
        method: 'POST',
        url: '/api/analyze',
        payload: { sourceMarkdown: source },
      });
      expect(analyzed.statusCode).toBe(200);
      const candidates = (analyzed.json() as AnalyzeResponse).candidates;
      const candidate = candidates.find(
        (entry) =>
          entry.surface === fragment &&
          entry.ineligibleReasons?.includes('phrase-shadow') === true,
      );
      expect(candidate, `missing shadowed candidate ${fragment}`).toBeDefined();
      const forms = [
        { label: 'text', selector: { text: fragment } },
        { label: 'range', selector: { range: candidate!.range } },
        { label: 'candidateId', selector: { candidateId: candidate!.candidateId } },
      ];

      for (const difficulty of [45, 70, 85]) {
        for (const { label, selector } of forms) {
          const response = await app.inject({
            method: 'POST',
            url: '/api/generate',
            payload: { sourceMarkdown: source, difficulty, overrides: { include: [selector] } },
          });
          if (response.statusCode === 422) {
            expect(response.json(), `${fragment} ${label} @${difficulty}`).toMatchObject({
              code: 'OVERRIDE_FRAGMENT',
            });
            expect(
              (response.json() as { blanks?: unknown }).blanks,
              `${fragment} ${label} @${difficulty}`,
            ).toBeUndefined();
            continue;
          }
          // A shadowed head may legitimately upgrade to its containing term,
          // but it must never be silently ignored or emitted on its own.
          expect(response.statusCode, `${fragment} ${label} @${difficulty}`).toBe(200);
          const texts = (response.json() as GenerateResponse).blanks.map((blank) =>
            source.slice(blank.range.start, blank.range.end),
          );
          expect(texts, `${fragment} ${label} @${difficulty}`).not.toContain(fragment);
          expect(
            texts.some((text) => text !== fragment && text.includes(fragment)),
            `${fragment} ${label} @${difficulty}`,
          ).toBe(true);
        }
      }
    }
  });

  it('keeps whole terms containing function words includable', async () => {
    const source = exampleSource('thermodynamics-study-guide.md');
    const analyzed = await app.inject({
      method: 'POST',
      url: '/api/analyze',
      payload: { sourceMarkdown: source },
    });
    expect(analyzed.statusCode).toBe(200);
    const candidates = (analyzed.json() as AnalyzeResponse).candidates;

    for (const term of ['part of the universe', 'number of accessible microstates']) {
      const candidate = candidates.find((entry) => entry.surface === term);
      expect(candidate, `missing candidate ${term}`).toBeDefined();
      const forms = [
        { label: 'text', selector: { text: term } },
        { label: 'range', selector: { range: candidate!.range } },
        { label: 'candidateId', selector: { candidateId: candidate!.candidateId } },
      ];
      for (const difficulty of [45, 70, 85]) {
        for (const { label, selector } of forms) {
          const response = await app.inject({
            method: 'POST',
            url: '/api/generate',
            payload: { sourceMarkdown: source, difficulty, overrides: { include: [selector] } },
          });
          expect(response.statusCode, `${term} ${label} @${difficulty}`).toBe(200);
          const body = response.json() as GenerateResponse;
          expect(
            body.blanks.some(
              (blank) => source.slice(blank.range.start, blank.range.end) === term,
            ),
            `${term} ${label} @${difficulty}`,
          ).toBe(true);
        }
      }
    }
  });

  it('refuses verb, clause, out-of-bounds, and Markdown-crossing include ranges', async () => {
    const cases = [
      {
        name: 'verb phrase',
        source: 'The sodium channels open together during the pulse.',
        overrides: { include: [{ text: 'open together' }] },
        code: 'OVERRIDE_FRAGMENT',
      },
      {
        name: 'clause',
        source: 'The sodium pump exports sodium ions for each ATP hydrolysed.',
        overrides: { include: [{ text: 'sodium pump exports' }] },
        code: 'OVERRIDE_FRAGMENT',
      },
      {
        name: 'out-of-bounds range',
        source: 'The sodium pump exports sodium ions.',
        overrides: { include: [{ range: { start: 9000, end: 9004 } }] },
        code: 'OVERRIDE_NOT_FOUND',
      },
      {
        name: 'Markdown-crossing range',
        source: 'The **sodium pump** exports sodium ions.',
        overrides: { include: [{ range: { start: 4, end: 18 } }] },
        code: 'PROTECTED_OVERRIDE',
      },
      {
        name: 'out-of-bounds exclude range',
        source: 'The sodium pump exports sodium ions.',
        overrides: { exclude: [{ range: { start: 9000, end: 9004 } }] },
        code: 'OVERRIDE_NOT_FOUND',
      },
      {
        name: 'Markdown-crossing exclude range',
        source: 'The **sodium pump** exports sodium ions.',
        overrides: { exclude: [{ range: { start: 4, end: 18 } }] },
        code: 'PROTECTED_OVERRIDE',
      },
    ] as const;

    for (const difficulty of [45, 70, 85]) {
      for (const { name, source, overrides, code } of cases) {
        const response = await app.inject({
          method: 'POST',
          url: '/api/generate',
          payload: { sourceMarkdown: source, difficulty, overrides },
        });
        expect(response.statusCode, `${name} @${difficulty}`).toBe(422);
        expect(response.json(), `${name} @${difficulty}`).toMatchObject({ code });
      }
    }
  });

  it('refuses tails and interior slices of a longer nominal run', async () => {
    const source = 'Sodium dependent glucose transporters move sugars.';
    const terms = ['glucose transporters', 'dependent glucose transporters'];
    for (const term of terms) {
      const start = source.indexOf(term);
      for (const selector of [
        { text: term },
        { range: { start, end: start + term.length } },
      ]) {
        const response = await app.inject({
          method: 'POST',
          url: '/api/generate',
          payload: { sourceMarkdown: source, difficulty: 70, overrides: { include: [selector] } },
        });
        expect(response.statusCode, `${term} ${JSON.stringify(selector)}`).toBe(422);
        expect(response.json(), `${term} ${JSON.stringify(selector)}`).toMatchObject({
          code: 'OVERRIDE_FRAGMENT',
        });
        expect((response.json() as { blanks?: unknown }).blanks).toBeUndefined();
      }
    }

    const whole = 'Sodium dependent glucose transporters';
    const response = await app.inject({
      method: 'POST',
      url: '/api/generate',
      payload: {
        sourceMarkdown: source,
        difficulty: 70,
        overrides: { include: [{ range: { start: 0, end: whole.length } }] },
      },
    });
    expect(response.statusCode).toBe(200);
    expect(
      (response.json() as GenerateResponse).blanks.some(
        (blank) => source.slice(blank.range.start, blank.range.end) === whole,
      ),
    ).toBe(true);
  });

  it('refuses function-word-only phrases in text and range form', async () => {
    const source = 'The number of the sample changes with the temperature.';
    const ofThe = source.indexOf('of the');
    const withThe = source.indexOf('with the');
    const term = source.indexOf('number of the sample');
    const refusing = [
      { text: 'of the' },
      { range: { start: ofThe, end: ofThe + 'of the'.length } },
      { text: 'with the' },
      { range: { start: withThe, end: withThe + 'with the'.length } },
    ];
    for (const selector of refusing) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/generate',
        payload: { sourceMarkdown: source, difficulty: 70, overrides: { include: [selector] } },
      });
      expect(response.statusCode, JSON.stringify(selector)).toBe(422);
      expect(response.json(), JSON.stringify(selector)).toMatchObject({
        code: 'OVERRIDE_FRAGMENT',
      });
      expect((response.json() as { blanks?: unknown }).blanks).toBeUndefined();
    }

    for (const selector of [
      { text: 'number of the sample' },
      { range: { start: term, end: term + 'number of the sample'.length } },
    ]) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/generate',
        payload: { sourceMarkdown: source, difficulty: 70, overrides: { include: [selector] } },
      });
      expect(response.statusCode, JSON.stringify(selector)).toBe(200);
      expect(
        (response.json() as GenerateResponse).blanks.some(
          (blank) => source.slice(blank.range.start, blank.range.end) === 'number of the sample',
        ),
        JSON.stringify(selector),
      ).toBe(true);
    }
  });

  it('refuses include ranges that do not cover whole tokens', async () => {
    const source = 'The sodium dependent glucose transporters use the sodium gradient.';
    const shadowStart = source.indexOf('dependent glucose');
    const shadowLength = 'dependent glucose'.length;
    const termStart = source.indexOf('sodium gradient');
    const termLength = 'sodium gradient'.length;
    const spaceBeforeUse = source.indexOf(' use');
    const cases: Array<[string, { start: number; end: number }]> = [
      ['whitespace-only', { start: spaceBeforeUse, end: spaceBeforeUse + 1 }],
      ['punctuation-only', { start: source.lastIndexOf('.'), end: source.length }],
      ['shadow with leading space', { start: shadowStart - 1, end: shadowStart + shadowLength }],
      ['shadow with trailing space', { start: shadowStart, end: shadowStart + shadowLength + 1 }],
      ['term with leading space', { start: termStart - 1, end: termStart + termLength }],
      ['term with trailing space', { start: termStart, end: termStart + termLength + 1 }],
    ];

    for (const [name, range] of cases) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/generate',
        payload: { sourceMarkdown: source, difficulty: 70, overrides: { include: [{ range }] } },
      });
      expect(response.statusCode, name).toBe(422);
      expect(response.json(), name).toMatchObject({ code: 'OVERRIDE_FRAGMENT' });
      expect((response.json() as { blanks?: unknown }).blanks, name).toBeUndefined();
    }

    const exact = await app.inject({
      method: 'POST',
      url: '/api/generate',
      payload: {
        sourceMarkdown: source,
        difficulty: 70,
        overrides: { include: [{ range: { start: termStart, end: termStart + termLength } }] },
      },
    });
    expect(exact.statusCode).toBe(200);
    expect(
      (exact.json() as GenerateResponse).blanks.some(
        (blank) =>
          blank.range.start === termStart && blank.range.end === termStart + termLength,
      ),
    ).toBe(true);
  });

  it('keeps aliases when an include is upgraded to a complete term', async () => {
    const source = 'The Ribosomal protein gene clusters expand.';
    for (const difficulty of [45, 70, 85]) {
      const generationInput: GenerationInput = {
        sourceMarkdown: source,
        difficulty,
        overrides: {
          include: [{ text: 'Ribosomal protein', acceptedAnswers: ['RP'] }],
        },
      };
      const generated = await app.inject({
        method: 'POST',
        url: '/api/generate',
        payload: generationInput,
      });
      expect(generated.statusCode, `@${difficulty}`).toBe(200);
      const generatedBody = generated.json() as GenerateResponse;
      expect(generatedBody.blanks).toHaveLength(1);
      expect(source.slice(generatedBody.blanks[0]!.range.start, generatedBody.blanks[0]!.range.end)).toBe(
        'Ribosomal protein gene',
      );

      for (const [value, status, matchedAlias] of [
        ['Ribosomal protein gene', 'correct', null],
        ['RP', 'correct', 'RP'],
        ['protein', 'incorrect', null],
      ] as const) {
        const graded = await app.inject({
          method: 'POST',
          url: '/api/grade',
          payload: {
            generationInput,
            exerciseId: generatedBody.exerciseId,
            answers: [{ blankId: generatedBody.blanks[0]!.blankId, value }],
          },
        });
        expect(graded.statusCode, `@${difficulty} ${value}`).toBe(200);
        expect((graded.json() as GradeResponse).results[0]).toMatchObject({
          status,
          matchedAlias,
        });
      }
    }
  });

  it('keeps quantities atomic through generate, grade, and Anki export', async () => {
    const source = [
      'Glycolysis makes 2 ATP in the cytoplasm.',
      'Fermentation produces 0 ATP but regenerates NAD+.',
      'Oxidative phosphorylation makes 32–34 ATP per glucose molecule.',
      'The membrane potential is -70 – -60 mV across the membrane.',
    ].join('\n\n');
    const options = { targetBlankCount: 10, maxBlanksPerBlock: 20 };
    const generated = await app.inject({
      method: 'POST',
      url: '/api/generate',
      payload: { sourceMarkdown: source, difficulty: 85, options },
    });
    expect(generated.statusCode).toBe(200);
    const body = generated.json() as GenerateResponse;
    const texts = body.blanks.map((blank) => source.slice(blank.range.start, blank.range.end));
    expect(texts).toEqual(expect.arrayContaining(['2 ATP', '0 ATP', '32–34 ATP', '-70 – -60 mV']));

    const answers = body.blanks.map((blank) => ({
      blankId: blank.blankId,
      value: source.slice(blank.range.start, blank.range.end),
    }));
    const gradeResponse = await app.inject({
      method: 'POST',
      url: '/api/grade',
      payload: {
        generationInput: { sourceMarkdown: source, difficulty: 85, options },
        exerciseId: body.exerciseId,
        answers,
      },
    });
    expect(gradeResponse.statusCode).toBe(200);
    const graded = gradeResponse.json() as GradeResponse;
    expect(graded.score).toMatchObject({
      correct: answers.length,
      incorrect: 0,
      unanswered: 0,
      total: answers.length,
    });
    const expected = Object.fromEntries(graded.results.map((result) => [result.blankId, result.expected]));
    const anki = buildAnkiClozeText(body.clozeMarkdown, body.blanks, expected);
    expect(anki).toContain('{{c');
    for (const quantity of ['2 ATP', '0 ATP', '32–34 ATP', '-70 – -60 mV']) {
      expect(anki).toContain(quantity);
    }
  });

  it('preserves a literal placeholder token through generate, grade, and Anki export', async () => {
    const source =
      'A literal ⟦BL000001⟧ stays visible. Photosynthesis happens in chloroplasts during daylight hours.';
    const difficulty = 70;
    const generated = await generate(source, difficulty);
    expect(generated.statusCode).toBe(200);
    const body = generated.body;

    expect(body.blanks.length).toBeGreaterThan(0);
    expect(body.blanks.every((blank) => blank.blankId !== 'BL000001')).toBe(true);
    expect(body.clozeMarkdown).toContain('A literal ⟦BL000001⟧ stays visible.');

    const answers = body.blanks.map((blank) => ({
      blankId: blank.blankId,
      value: source.slice(blank.range.start, blank.range.end),
    }));
    const gradeResponse = await app.inject({
      method: 'POST',
      url: '/api/grade',
      payload: {
        generationInput: { sourceMarkdown: source, difficulty },
        exerciseId: body.exerciseId,
        answers,
      },
    });
    expect(gradeResponse.statusCode).toBe(200);
    const graded = gradeResponse.json() as GradeResponse;
    expect(graded.score).toMatchObject({
      correct: answers.length,
      incorrect: 0,
      unanswered: 0,
      total: answers.length,
    });
    const expectedByBlankId = Object.fromEntries(
      graded.results.map((result) => [result.blankId, result.expected]),
    );

    const exported = buildAnkiClozeText(body.clozeMarkdown, body.blanks, expectedByBlankId);
    expect(exported).toContain('A literal ⟦BL000001⟧ stays visible.');
    expect(exported.match(/\{\{c\d+::/g)).toHaveLength(body.blanks.length);
    for (const blank of body.blanks) {
      expect(exported).not.toContain(`⟦${blank.blankId}⟧`);
      expect(expectedByBlankId[blank.blankId]).toBeTruthy();
    }
  });

  it('grades every blank in both shipped guides through the API replay', async () => {
    for (const name of ['cell-biology-notes.md', 'thermodynamics-study-guide.md']) {
      const source = exampleSource(name);
      for (const difficulty of [45, 70, 85]) {
        const { statusCode, body } = await generate(source, difficulty);
        expect(statusCode, `${name} @${difficulty}`).toBe(200);
        const generationInput: GenerationInput = { sourceMarkdown: source, difficulty };
        const answers = body.blanks.map((blank) => ({
          blankId: blank.blankId,
          value: source.slice(blank.range.start, blank.range.end),
        }));
        const response = await app.inject({
          method: 'POST',
          url: '/api/grade',
          payload: { generationInput, exerciseId: body.exerciseId, answers },
        });
        expect(response.statusCode, `${name} @${difficulty}`).toBe(200);
        const graded = response.json() as GradeResponse;
        expect(graded.score, `${name} @${difficulty}`).toMatchObject({
          correct: answers.length,
          incorrect: 0,
          unanswered: 0,
          total: answers.length,
        });
      }
    }
  });
});
