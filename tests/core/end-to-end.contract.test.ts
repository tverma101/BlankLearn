import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { generateCloze, gradeAnswers, PLACEHOLDER_PATTERN } from '../../src/core/index.js';
import { extractCandidates } from '../../src/core/candidates.js';
import { parseMarkdownDocument } from '../../src/core/markdown.js';
import type { GenerationInput } from '../../src/core/types.js';

/** The engine is the single owner of include safety: unsafe selectors refuse
 * the request with a documented code instead of returning a partial exercise. */
function refusalCode(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

function inputFor(sourceMarkdown: string, difficulty = 50): GenerationInput {
  return { sourceMarkdown, difficulty };
}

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

function assertBlankRangesAvoidExamples(sourceMarkdown: string, blanks: readonly { range: { start: number; end: number } }[]): void {
  const illustrative = parseMarkdownDocument(sourceMarkdown).illustrativeSpans;
  for (const blank of blanks) {
    const hit = illustrative.find(
      (span) => blank.range.start < span.range.end && span.range.start < blank.range.end,
    );
    expect(
      hit,
      `blank ${JSON.stringify(sourceMarkdown.slice(blank.range.start, blank.range.end))} fell inside example ${JSON.stringify(sourceMarkdown.slice(hit?.range.start ?? 0, hit?.range.end ?? 0))}`,
    ).toBeUndefined();
  }
}

const DENSE_NOTE = [
  'Photosynthesis occurs in chloroplasts.',
  'Chlorophyll absorbs light energy.',
  'Thylakoids stack into grana.',
  'Stroma surrounds the thylakoids.',
  'Rubisco fixes carbon dioxide.',
  'Glucose stores chemical energy.',
  'Mitochondria release energy from glucose.',
  'Glycolysis splits glucose into pyruvate.',
  'Pyruvate enters the Krebs cycle.',
  'NADH carries electrons.',
  'FADH2 also carries electrons.',
  'The electron transport chain pumps protons.',
  'ATP synthase produces ATP.',
  'Oxygen is the final electron acceptor.',
  'Water forms at the end of respiration.',
  'Ribosomes assemble polypeptide chains.',
  'The Golgi apparatus packages proteins.',
  'Lysosomes digest worn organelles.',
  'Peroxisomes break down fatty acids.',
  'Vacuoles store water and solutes.',
  'The nucleus contains chromatin.',
  'The nucleolus assembles ribosomal subunits.',
  'The cytoskeleton supports the cell.',
  'Flagella propel sperm cells.',
  'Cilia sweep mucus from airways.',
  'Desmosomes anchor adjacent cells.',
  'Tight junctions seal epithelial sheets.',
  'Gap junctions connect cytoplasm.',
  'Osmosis moves water across membranes.',
  'Diffusion moves particles down gradients.',
  'Active transport uses ATP.',
  'Endocytosis imports large molecules.',
  'Exocytosis exports vesicles.',
  'The cell cycle includes mitosis.',
  'Spindle fibers separate chromosomes.',
  'Centrioles organize microtubules.',
  'Apoptosis removes damaged cells.',
  'Enzymes lower activation energy.',
  'Substrates bind the active site.',
  'Allosteric sites regulate enzymes.',
].join(' ');

const CLAUSE_OR_FRAGMENT =
  /^(?:fixes|digest|break|down|seal|imports|separates|stores|removes|regulates|sweeps|pumps|organizes|absorbs|occurs|surrounds|releases|splits|enters|carries|produces|forms|assembles|packages|contains|moves|uses|includes|supports)\b/i;

function assertCompleteStudyTerms(sourceMarkdown: string, texts: string[]): void {
  for (const text of texts) {
    expect(text, `${sourceMarkdown}: ${text}`).not.toMatch(CLAUSE_OR_FRAGMENT);
    expect(text, `${sourceMarkdown}: ${text}`).not.toMatch(
      /\b(?:of|and|or|but|with|without|through|via|minus|to|for|from|by|in|on|at|as|the|a|an|outside|inside|above|below|around|behind|beyond)$/i,
    );
  }
}

describe('public end-to-end cloze contract', () => {
  it('generates deterministic exercises without exposing answer keys', () => {
    const source = 'Photosynthesis is **endergonic** and **anabolic** because energy enters and glucose is built.';
    const generationInput = inputFor(source);
    const first = generateCloze(generationInput);
    const second = generateCloze(generationInput);

    expect(first.exerciseId).toBe(second.exerciseId);
    expect(first.clozeMarkdown).toBe(second.clozeMarkdown);
    expect(first.blanks.length).toBeGreaterThan(0);
    expect(first.blanks.every((blank) => !('answer' in blank))).toBe(true);
    expect(first.clozeMarkdown.match(PLACEHOLDER_PATTERN)?.length ?? 0).toBe(first.blanks.length);
  });

  it('grades a correct answer typed with different case and surrounding whitespace', () => {
    const source = 'Photosynthesis is **endergonic** and **anabolic** because energy enters and glucose is built.';
    const generationInput = inputFor(source);
    const generated = generateCloze(generationInput);
    expect(generated.blanks.length).toBeGreaterThan(0);

    const blank = generated.blanks[0];
    const expected = source.slice(blank.range.start, blank.range.end);
    const graded = gradeAnswers({
      generationInput,
      exerciseId: generated.exerciseId,
      answers: [{ blankId: blank.blankId, value: `  ${expected.toUpperCase()}  ` }]
    });

    expect(graded.score.total).toBe(generated.blanks.length);
    expect(graded.results.find((result) => result.blankId === blank.blankId)?.status).toBe('correct');
  });

  it.each([
    { stripDiacritics: true, typoTolerance: 'conservative', status: 'correct' },
    { stripDiacritics: true, typoTolerance: 'none', status: 'incorrect' },
    { stripDiacritics: false, typoTolerance: 'conservative', status: 'incorrect' },
  ] as const)('credits a typo after an explicitly requested accent fold only when both are allowed: $stripDiacritics/$typoTolerance', ({
    stripDiacritics, typoTolerance, status,
  }) => {
    const generationInput: GenerationInput = {
      sourceMarkdown: '**révolutionnaire** means a supporter of radical political change.',
      difficulty: 50,
      options: { targetBlankCount: 1 },
      overrides: { include: [{ text: 'révolutionnaire' }] },
      normalization: { stripDiacritics, typoTolerance },
    };
    const generated = generateCloze(generationInput);
    expect(generated.blanks).toHaveLength(1);
    const result = gradeAnswers({
      generationInput,
      exerciseId: generated.exerciseId,
      answers: [{ blankId: generated.blanks[0]!.blankId, value: 'revolutonnaire' }],
    });
    expect(result.results[0]).toMatchObject({
      status, expected: 'révolutionnaire', matchedAlias: null,
    });
    if (status === 'correct') expect(result.results[0]?.close).toBe(true);
  });

  it.each([
    { other: 'révolutonnaire', alias: null },
    { other: 'insurgent', alias: 'révolutonnaire' },
  ])('does not credit a typo that is an accent-folded answer or alias of another blank: $other', ({ other, alias }) => {
    const generationInput: GenerationInput = {
      sourceMarkdown: `**revolutionnaire** means a supporter of radical change. **${other}** is a separate term.`,
      difficulty: 50,
      options: { targetBlankCount: 2 },
      overrides: { include: [
        { text: 'revolutionnaire' },
        { text: other, ...(alias ? { acceptedAnswers: [alias] } : {}) },
      ] },
      normalization: { stripDiacritics: true, typoTolerance: 'conservative' },
    };
    const generated = generateCloze(generationInput);
    expect(generated.blanks).toHaveLength(2);
    const result = gradeAnswers({
      generationInput,
      exerciseId: generated.exerciseId,
      answers: generated.blanks.map((blank) => ({ blankId: blank.blankId, value: 'revolutonnaire' })),
    });
    expect(result.results[0]).toMatchObject({ status: 'incorrect', expected: 'revolutionnaire' });
    expect(result.results[1]).toMatchObject({ status: 'correct', expected: other, matchedAlias: alias, close: true });
  });

  it('does not let a newly accent-folded variant bypass a competing exact answer', () => {
    const generationInput: GenerationInput = {
      sourceMarkdown: '**the café** denotes a shop. **cafe** denotes another term.',
      difficulty: 50,
      options: { targetBlankCount: 2 },
      overrides: { include: [{ text: 'the café' }, { text: 'cafe' }] },
      normalization: { stripDiacritics: true, typoTolerance: 'conservative' },
    };
    const generated = generateCloze(generationInput);
    expect(generated.blanks).toHaveLength(2);
    const result = gradeAnswers({
      generationInput,
      exerciseId: generated.exerciseId,
      answers: generated.blanks.map((blank) => ({ blankId: blank.blankId, value: 'cafe' })),
    });
    expect(result.results.map((r) => r.status)).toEqual(['incorrect', 'correct']);
  });

  it('does not corrupt inline math or code while blanking nearby prose', () => {
    const source = 'The carrier $\\text{NADH}$ is **full**, while `NADH` in code is literal and $\\frac{1}{2}$ must survive.';
    const generated = generateCloze(inputFor(source, 70));

    expect(generated.clozeMarkdown).toContain('\\frac{1}{2}');
    expect(generated.clozeMarkdown).toContain('`NADH`');
    expect(generated.clozeMarkdown).not.toMatch(/\$⟦BL\d{6}⟧\$/);
  });

  it('increases or preserves selected blank count as difficulty rises on sufficiently rich input', () => {
    const source = `# Respiration review

**Glycolysis** splits glucose in the cytosol. **Pyruvate oxidation** prepares pyruvate. The **Krebs cycle** finishes carbon breakdown. **Oxidative phosphorylation** makes most ATP. Oxygen is the final electron acceptor and forms water. Fermentation recycles NADH back to NAD+.`;
    const easy = generateCloze(inputFor(source, 15));
    const hard = generateCloze(inputFor(source, 85));

    expect(hard.blanks.length).toBeGreaterThanOrEqual(easy.blanks.length);
    expect(hard.difficulty.slider).toBe(85);
    expect(easy.difficulty.slider).toBe(15);
  });
  it('never leaves a link answer visible in its destination', () => {
    const source = '[photosynthesis](https://example.com/photosynthesis) is important for plants.';
    const generated = generateCloze(inputFor(source, 70));

    expect(generated.clozeMarkdown).not.toContain('[⟦BL000001⟧](https://example.com/photosynthesis)');
    expect(generated.clozeMarkdown).toContain('[photosynthesis](https://example.com/photosynthesis)');
    expect(generated.blanks.every((blank) => {
      const answer = source.slice(blank.range.start, blank.range.end);
      return answer !== 'photosynthesis' || !generated.clozeMarkdown.includes('photosynthesis');
    })).toBe(true);
  });

  it('allocates placeholders around literal sentinel-shaped user text', () => {
    const source = 'A literal ⟦BL000001⟧ appears before **photosynthesis**.';
    const generated = generateCloze(inputFor(source, 70));

    expect(generated.blanks.length).toBeGreaterThan(0);
    expect(generated.blanks[0]?.blankId).not.toBe('BL000001');
    const token = `⟦${generated.blanks[0]?.blankId}⟧`;
    expect(generated.clozeMarkdown).toContain('A literal ⟦BL000001⟧');
    expect(generated.clozeMarkdown).toContain(token);
    expect(generated.clozeMarkdown).not.toContain('**⟦BL000001⟧**');
  });

  it('blanks key terms in a real study guide without touching its examples', () => {
    const source = exampleSource('thermodynamics-study-guide.md');
    const generationInput = inputFor(source, 85);
    const generated = generateCloze(generationInput);

    // Unique-answer mode is the default; repeated terms that would leak are
    // removed rather than blanked more than once.
    // Precision over recall: only proven noun phrases survive at 85.
    expect(generated.blanks.length).toBeGreaterThanOrEqual(6);
    assertBlankRangesAvoidExamples(source, generated.blanks);
    assertNoAnswerSurfaceVisible(source, generated.blanks);

    // Illustrative content is reproduced verbatim, not replaced by blanks.
    for (const phrase of [
      'For example, compressing a gas in an insulated cylinder',
      'Common spontaneous processes include ice melting above 0 °C',
      'A rigid 2 L flask contains nitrogen at 300 K',
      'Two ideal gases mix in a container',
    ]) {
      expect(generated.clozeMarkdown).toContain(phrase);
    }

    const blankTexts = generated.blanks.map((blank) =>
      source.slice(blank.range.start, blank.range.end),
    );
    const normalizedAnswers = blankTexts.map((text) => text.trim().toLowerCase());
    expect(new Set(normalizedAnswers).size).toBe(normalizedAnswers.length);
    expect(blankTexts).toContain('part of the universe');
    expect(blankTexts).toContain('number of accessible microstates');
    // Headings are navigation, not recall targets.
    const headingIds = new Set(
      parseMarkdownDocument(source).blocks
        .filter((block) => block.type === 'heading')
        .map((block) => block.blockId),
    );
    expect(generated.blanks.some((blank) => headingIds.has(blank.blockId))).toBe(false);
    // Imperative verbs in the problem set are instructions, not concepts.
    expect(blankTexts.every((text) => !/^(?:Calculate|Explain|Describe|Define|Solve)\b/i.test(text))).toBe(true);

    // End-to-end grading still replays the same exercise and answer key.
    const first = generated.blanks[0];
    expect(first).toBeDefined();
    const expected = source.slice(first!.range.start, first!.range.end);
    const graded = gradeAnswers({
      generationInput,
      exerciseId: generated.exerciseId,
      answers: [{ blankId: first!.blankId, value: expected }],
    });
    expect(graded.results.find((result) => result.blankId === first!.blankId)?.status).toBe(
      'correct',
    );
  });

  it('never ends a difficulty-70 blank on a connector or half a term', () => {
    const trailingConnector =
      /\b(?:of|and|or|but|with|without|through|via|minus|to|for|from|by|in|on|at|as|the|a|an|outside|inside|above|below|around|behind|beyond)$/i;
    const cases = [
      ['cell-biology-notes', exampleSource('cell-biology-notes.md')],
      ['thermodynamics-study-guide', exampleSource('thermodynamics-study-guide.md')],
      [
        'plain-note',
        'The mitochondrion is the site of aerobic respiration. It produces ATP through oxidative phosphorylation. For example, muscle cells contain many mitochondria because they need a large ATP supply.',
      ],
    ] as const;

    const blanksByCase = new Map<string, string[]>();
    for (const [name, source] of cases) {
      const generated = generateCloze(inputFor(source, 70));
      const blankTexts = generated.blanks.map((blank) =>
        source.slice(blank.range.start, blank.range.end),
      );
      blanksByCase.set(name, blankTexts);
      assertNoAnswerSurfaceVisible(source, generated.blanks);
      for (const blankText of blankTexts) {
        expect(blankText, `${name}: ${blankText}`).not.toMatch(trailingConnector);
        expect(blankText, `${name}: ${blankText}`).not.toMatch(
          /^(?:site of aerobic|ATP through oxidative|heat added minus)$/i,
        );
      }
    }

    expect(blanksByCase.get('cell-biology-notes')).toContain('oxidative phosphorylation');
    expect(blanksByCase.get('thermodynamics-study-guide')).toContain('total heat content');
    // `aerobic respiration` is the tail of `site of aerobic respiration` at
    // this occurrence, so precision drops it at 70; the full term fits at 85.
    expect(blanksByCase.get('plain-note')).not.toContain('aerobic respiration');
    expect(blanksByCase.get('plain-note')).not.toContain('site of aerobic');
    const fullPlainNote = 'The mitochondrion is the site of aerobic respiration. It produces ATP through oxidative phosphorylation. For example, muscle cells contain many mitochondria because they need a large ATP supply.';
    const fullPlain = generateCloze(inputFor(fullPlainNote, 85));
    expect(
      fullPlain.blanks.map((blank) => fullPlainNote.slice(blank.range.start, blank.range.end)),
    ).toContain('site of aerobic respiration');
  });

  it('keeps examples intact in notes-style cell biology input', () => {
    const source = exampleSource('cell-biology-notes.md');
    const generated = generateCloze(inputFor(source, 85));

    // Every surviving blank must be fully hidden; a short note yields five.
    expect(generated.blanks.length).toBeGreaterThanOrEqual(5);
    assertBlankRangesAvoidExamples(source, generated.blanks);
    assertNoAnswerSurfaceVisible(source, generated.blanks);
    expect(generated.clozeMarkdown).toContain('---\ntitle: Cell biology notes\ntags: [cells, membranes, transport]\n---');
    for (const phrase of [
      'For instance, a red blood cell placed in pure water',
      'such as channel proteins and carrier proteins',
      'The pump moves three sodium ions out',
      'Why does a cell with a damaged membrane',
    ]) {
      expect(generated.clozeMarkdown).toContain(phrase);
    }
    const blankTexts = generated.blanks.map((blank) =>
      source.slice(blank.range.start, blank.range.end),
    );
    const normalizedAnswers = blankTexts.map((text) => text.trim().toLowerCase());
    expect(new Set(normalizedAnswers).size).toBe(normalizedAnswers.length);
    // Predicates and sentence fragments are not key terms.
    expect(blankTexts.every((text) => !/^(?:carry|carries|move|moves|modify|modifies)\b/i.test(text))).toBe(true);
    expect(blankTexts).toContain('oxidative phosphorylation');
  });

  it('does not leave a heading term readable as a blank answer', () => {
    const source = '## Entropy\n\nEntropy is a state function that measures disorder in an isolated system.';
    const generated = generateCloze(inputFor(source, 85));

    expect(generated.clozeMarkdown).toContain('## Entropy');
    assertNoAnswerSurfaceVisible(source, generated.blanks);
    expect(
      generated.blanks.map((blank) => source.slice(blank.range.start, blank.range.end)),
    ).not.toContain('Entropy');
  });

  it('fills a 178-word note with complete terms at difficulties 45, 70, and 85', () => {
    const source = DENSE_NOTE;
    expect(source.split(/\s+/).filter(Boolean)).toHaveLength(178);

    for (const difficulty of [45, 70, 85]) {
      const generated = generateCloze(inputFor(source, difficulty));
      const texts = generated.blanks.map((blank) => source.slice(blank.range.start, blank.range.end));

      // Precision over recall and the default paragraph cap can leave this
      // single-block note just under the raw density target; seven complete
      // terms is the floor, not a quota to be filled with clauses.
      expect(generated.blanks.length, `difficulty ${difficulty}`).toBeGreaterThanOrEqual(7);
      assertNoAnswerSurfaceVisible(source, generated.blanks);
      assertCompleteStudyTerms(source, texts);
      expect(texts).toContain('Krebs cycle');
      expect(texts).toContain('ATP synthase');
      expect(texts).toContain('Golgi apparatus');
      expect(texts).toContain('Tight junctions');
      // `Gap junctions` ends in a word that could be a third-person
      // predicate and no determiner or provably adjectival modifier proves it
      // nominal, so the v15 disambiguation rule makes the compound ineligible.
      // Neither half may be blanked alone.
      expect(texts).not.toContain('junctions');
      for (const fragment of [
        'Rubisco fixes carbon dioxide',
        'fixes carbon dioxide',
        'Lysosomes digest worn organelles',
        'digest worn organelles',
        'down fatty acids',
        'particles down gradients',
        'junctions seal epithelial sheets',
      ]) {
        expect(texts, `difficulty ${difficulty}`).not.toContain(fragment);
      }
    }
  });

  it('rejects subject–verb windows structurally, including verbs outside any break list', () => {
    const source = [
      'The process starts in the system.',
      'The system has a result.',
      'The result changes the process.',
      'This reaction affects the system.',
      'The process continues in the system.',
      'Photosynthesis converts light energy into chemical energy.',
      'The process happens in chloroplasts.',
      'The catalyst accelerates the reaction.',
      'The enzyme facilitates the reaction.',
      'The protein interacts with the receptor.',
    ].join(' ');
    const predicate = /\b(?:starts|affects|continues|converts|happens|accelerates|facilitates|interacts)\b/i;

    for (const difficulty of [45, 70, 85]) {
      const generated = generateCloze(inputFor(source, difficulty));
      const texts = generated.blanks.map((blank) =>
        source.slice(blank.range.start, blank.range.end),
      );

      // A blank is a noun phrase or definition, never a predicate window.
      expect(texts.every((text) => !predicate.test(text)), `difficulty ${difficulty}`).toBe(true);
      for (const fragment of [
        'process starts',
        'reaction affects',
        'process continues',
        'converts light energy',
        'process happens',
        'Photosynthesis converts',
        'catalyst accelerates',
        'enzyme facilitates',
        'protein interacts',
      ]) {
        expect(texts, `difficulty ${difficulty}`).not.toContain(fragment);
      }
      // Under-filling is allowed; a clause must never be used to reach target.
      expect(generated.warnings.every((warning) => warning.code !== 'ANSWER_VISIBLE')).toBe(true);
    }
  });

  it('rejects subject–verb windows on a sparse note, including a base verb after a pronoun', () => {
    const source = [
      'Plants contain chloroplasts.',
      'They convert light energy.',
      'The process starts in the system.',
      'This reaction affects the system.',
      'The process continues in the system.',
      'Photosynthesis converts light energy into chemical energy.',
      'The process happens in chloroplasts.',
      'The enzyme facilitates the reaction.',
      'The protein interacts with the receptor.',
      'The signal activates the receptor.',
      'Bacteria reproduce quickly.',
    ].join(' ');
    for (const difficulty of [45, 70, 85]) {
      const generated = generateCloze(inputFor(source, difficulty));
      const texts = generated.blanks.map((blank) =>
        source.slice(blank.range.start, blank.range.end),
      );
      // Precision over recall: a complete noun phrase is allowed, but no
      // emitted blank may contain a predicate or a subject–verb window.
      const predicate = /\b(?:contain|convert|starts|affects|continues|converts|happens|facilitates|interacts|activates|reproduce)\b/i;
      expect(texts.every((text) => !predicate.test(text)), `difficulty ${difficulty}`).toBe(true);
      assertCompleteStudyTerms(source, texts);
      for (const fragment of [
        'convert light energy',
        'process starts',
        'reaction affects',
        'process continues',
        'process happens',
        'enzyme facilitates',
        'protein interacts',
        'signal activates',
        'Bacteria reproduce',
      ]) {
        expect(texts, `difficulty ${difficulty}`).not.toContain(fragment);
      }
    }
  });

  it('never emits a clause or fragment for the audit verb set', () => {
    const sources = [
      'The enzyme sequesters calcium.',
      'The enzyme methylates DNA.',
      'The receptor dimerizes.',
      'The kinase autophosphorylates.',
      'The enzyme rapidly sequestered calcium.',
      'The protein rapidly translocated the substrate.',
      'The protein is phosphorylated by the kinase.',
      'The enzyme specifically methylates DNA.',
      'Does the enzyme sequester calcium?',
      'The protease cleaves substrates.',
    ];
    const predicate = /\b(?:sequester|sequesters|sequestered|methylate|methylates|methylated|dimerize|dimerizes|autophosphorylate|autophosphorylates|rapidly|specifically|translocate|translocated|phosphorylated)\b/i;

    for (const source of sources) {
      for (const difficulty of [45, 70, 85]) {
        const generated = generateCloze(inputFor(source, difficulty));
        const texts = generated.blanks.map((blank) =>
          source.slice(blank.range.start, blank.range.end),
        );
        expect(texts.every((text) => !/\s/.test(text)), `${source} @${difficulty}`).toBe(true);
        expect(texts.every((text) => !predicate.test(text)), `${source} @${difficulty}`).toBe(true);
      }
    }
  });

  it('never blanks imperative or subject–base-verb shells', () => {
    const sources = [
      'Starts the process.',
      'Begins with a signal.',
      'Begin with a signal.',
      'Creates a gradient.',
      'Cells divide rapidly.',
      'Channels open.',
      'The bacteria reproduce.',
    ];
    const predicate = /\b(?:starts|begins|begin|creates|divide|open|reproduce)\b/i;
    for (const source of sources) {
      for (const difficulty of [45, 70, 85]) {
        const generated = generateCloze(inputFor(source, difficulty));
        const texts = generated.blanks.map((blank) =>
          source.slice(blank.range.start, blank.range.end),
        );
        expect(texts.every((text) => !/\s/.test(text)), `${source} @${difficulty}`).toBe(true);
        expect(texts.every((text) => !predicate.test(text)), `${source} @${difficulty}`).toBe(true);
      }
    }
  });

  it('rejects sentence-initial plural subjects followed by a bare base verb', () => {
    const source = [
      'Kinases autophosphorylate.',
      'Proteins dephosphorylate.',
      'Enzymes transaminate.',
      'Cells decarboxylate.',
      'Cofactors blorf.',
      'Molecules zibble.',
    ].join(' ');

    for (const difficulty of [45, 70, 85]) {
      const generated = generateCloze(inputFor(source, difficulty));
      // None of these is a study term; under-filling is the correct result.
      expect(generated.blanks, `difficulty ${difficulty}`).toEqual([]);
    }
  });

  it('keeps the fresh acceptance battery free of predicate, modifier, and complement fragments', () => {
    const sources = [
      'A chaperone that recognizes unfolded proteins stabilizes the complex.',
      'The enzyme, which resides in the lysosome, hydrolyzes glycosidic bonds.',
      'The gradient dissipated after inhibition.',
      'Why does the membrane depolarize after stimulation?',
      'Incubate the lysate with protease inhibitors.',
      'The cell breaks down glycogen in the liver.',
      'Allosteric effectors modulate enzyme activity.',
      'The pump cotranslocates sodium and glucose.',
      'The methyltransferase citrullinates histone H3.',
      'Calmodulin, a calcium sensor, activates the kinase.',
      'The peptide was acetylated by the transferase.',
      'Hexokinase and phosphofructokinase regulate glycolysis.',
      'Both transcription and translation consume energy.',
      'Which transporter imports citrate into the cytosol?',
      'Record the absorbance at 340 nanometers.',
      'The vacuole, an acidic organelle, stores hydrolases.',
      'The complex co-precipitates with nucleic acids.',
      'The receptor self-associates in the membrane.',
      'The symporter takes up lactose against the gradient.',
      'Sodium-potassium pumps restore the resting potential.',
      'Standard enthalpy of formation is negative.',
    ];
    const predicate =
      /\b(?:recognizes|resides|hydrolyzes|dissipated|depolarize|Incubate|breaks|modulate|cotranslocates|citrullinates|activates|acetylated|regulate|consume|imports|Record|stores|co-precipitates|self-associates|takes|restore|is|was|does)\b/i;
    const modifierOnly = /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)+$/u;

    for (const source of sources) {
      for (const difficulty of [45, 70, 85]) {
        const generated = generateCloze(inputFor(source, difficulty));
        const texts = generated.blanks.map((blank) =>
          source.slice(blank.range.start, blank.range.end),
        );
        const label = `${source} @${difficulty}`;
        expect(texts.filter((text) => predicate.test(text)), label).toEqual([]);
        expect(texts.filter((text) => modifierOnly.test(text)), label).toEqual([]);
        expect(texts, label).not.toContain('formation');
        expect(texts, label).not.toContain('enthalpy');
        assertCompleteStudyTerms(source, texts);
        assertNoAnswerSurfaceVisible(source, generated.blanks);
      }
    }

    const standard = 'Standard enthalpy of formation is negative.';
    const standardBlanks = generateCloze(inputFor(standard, 85)).blanks.map((blank) =>
      standard.slice(blank.range.start, blank.range.end),
    );
    expect(standardBlanks).toContain('Standard enthalpy of formation');
  });

  it('keeps phrase heads shadowed through exclusions, inclusions, and backfill', () => {
    const cell = exampleSource('cell-biology-notes.md');
    const thermo = exampleSource('thermodynamics-study-guide.md');

    for (const difficulty of [45, 70, 85]) {
      const excluded = generateCloze({
        ...inputFor(cell, difficulty),
        overrides: { exclude: [{ text: 'Golgi apparatus' }] },
      });
      const excludedTexts = excluded.blanks.map((blank) =>
        cell.slice(blank.range.start, blank.range.end),
      );
      expect(excludedTexts, `cell exclude @${difficulty}`).not.toContain('Golgi');
      expect(excludedTexts, `cell exclude @${difficulty}`).not.toContain('apparatus');

      expect(
        refusalCode(() =>
          generateCloze({
            ...inputFor(cell, difficulty),
            overrides: { include: [{ text: 'Golgi' }] },
          }),
        ),
        `cell include @${difficulty}`,
      ).toBe('OVERRIDE_FRAGMENT');

      const excludedUniverse = generateCloze({
        ...inputFor(thermo, difficulty),
        overrides: { exclude: [{ text: 'universe under study' }] },
      });
      const universeTexts = excludedUniverse.blanks.map((blank) =>
        thermo.slice(blank.range.start, blank.range.end),
      );
      expect(universeTexts, `thermo exclude @${difficulty}`).not.toContain('universe');
      expect(universeTexts, `thermo exclude @${difficulty}`).not.toContain('study');

      expect(
        refusalCode(() =>
          generateCloze({
            ...inputFor(thermo, difficulty),
            overrides: { include: [{ text: 'part' }] },
          }),
        ),
        `thermo include part @${difficulty}`,
      ).toBe('OVERRIDE_FRAGMENT');

      const excludedPart = generateCloze({
        ...inputFor(thermo, difficulty),
        overrides: { exclude: [{ text: 'part of the universe' }] },
      });
      const excludedPartTexts = excludedPart.blanks.map((blank) =>
        thermo.slice(blank.range.start, blank.range.end),
      );
      expect(excludedPartTexts, `thermo exclude part @${difficulty}`).not.toContain('part');
      expect(excludedPartTexts, `thermo exclude part @${difficulty}`).not.toContain('universe');
    }
  });

  it('rejects finite subject-verb pairs and unlisted-verb clauses at 45, 70, and 85', () => {
    const cases: Array<[string, string[]]> = [
      ['The sensor detects infrared radiation emitted by the heated sample.', ['sensor detects', 'detects']],
      ['The catalyst remains intact after the reaction.', ['catalyst remains', 'remains']],
      ['The superconducting qubit maintains coherence at millikelvin temperatures.', ['maintains coherence', 'qubit maintains']],
      ['The pump cotranslocates sodium and glucose.', ['pump cotranslocates', 'cotranslocates sodium']],
      ['The methyltransferase citrullinates histone H3.', ['methyltransferase citrullinates', 'citrullinates histone']],
      ['Rubisco fixes carbon dioxide.', ['Rubisco fixes', 'fixes carbon']],
      ['The enzyme lactate dehydrogenase converts pyruvate into lactate.', ['dehydrogenase converts', 'dehydrogenase converts pyruvate']],
      ['The pump exports sodium ions.', ['pump exports', 'exports sodium']],
      ['The cell breaks down glycogen in the liver.', ['cell breaks', 'breaks down']],
      ['Hexokinase and phosphofructokinase regulate glycolysis.', ['regulate glycolysis', 'phosphofructokinase regulate']],
      ['Enzymes upregulate transcription.', ['upregulate transcription', 'Enzymes upregulate']],
      ['G protein-coupled receptors activate adenylyl cyclase.', ['activate adenylyl', 'receptors activate']],
      ['The kinase dephosphorylates the receptor.', ['kinase dephosphorylates', 'dephosphorylates']],
      ['The enzyme transaminates pyruvate.', ['enzyme transaminates', 'transaminates']],
      ['The decarboxylase decarboxylates oxaloacetate.', ['decarboxylase decarboxylates', 'decarboxylates']],
      ['The receptor autophosphorylates after dimerization.', ['receptor autophosphorylates', 'autophosphorylates']],
      ['The ligase adenylylates the substrate.', ['ligase adenylylates', 'adenylylates']],
      ['The protease cleaves the peptide.', ['protease cleaves', 'cleaves']],
      ['The Golgi apparatus modifies and packages proteins.', ['apparatus modifies', 'modifies']],
      ['The change in internal energy equals heat added minus work.', ['energy equals', 'equals']],
      ['B cells mediate immunity.', ['cells mediate', 'mediate immunity']],
      ['The gradient dissipates after inhibition.', ['gradient dissipates', 'dissipates']],
      ['The enzyme resides in the lysosome.', ['enzyme resides', 'resides']],
      ['The enzyme inhibitors in the cell block glycolysis.', ['block glycolysis', 'block']],
    ];

    const blankTexts = (sourceMarkdown: string, difficulty: number): string[] =>
      generateCloze(inputFor(sourceMarkdown, difficulty)).blanks.map((blank) =>
        sourceMarkdown.slice(blank.range.start, blank.range.end),
      );

    for (const [source, forbidden] of cases) {
      for (const difficulty of [45, 70, 85]) {
        const texts = blankTexts(source, difficulty);
        const leaked = texts.filter((text) => forbidden.some((fragment) => text.includes(fragment)));
        expect(leaked, `${source} @${difficulty}`).toEqual([]);
      }
    }
  });

  it('proves unlisted compound heads as whole terms and never blanks one half', () => {
    const cases: Array<{ source: string; term: string; half: string }> = [
      { source: 'The enzyme lactate dehydrogenase converts pyruvate into lactate.', term: 'lactate dehydrogenase', half: 'dehydrogenase' },
      { source: 'The river delta, a fertile floodplain, supports rice cultivation.', term: 'rice cultivation', half: 'cultivation' },
      { source: 'A dendritic cell presents the processed antigen to a T lymphocyte.', term: 'T lymphocyte', half: 'lymphocyte' },
      { source: 'The pharmacokinetic model predicts drug clearance from the plasma.', term: 'drug clearance', half: 'clearance' },
    ];

    const blankTexts = (
      sourceMarkdown: string,
      difficulty: number,
      extra: Partial<GenerationInput> = {},
    ): string[] =>
      generateCloze({ ...inputFor(sourceMarkdown, difficulty), ...extra }).blanks.map((blank) =>
        sourceMarkdown.slice(blank.range.start, blank.range.end),
      );

    for (const { source, term, half } of cases) {
      const parsed = parseMarkdownDocument(source);
      for (const difficulty of [45, 70, 85]) {
        const phrases = extractCandidates(parsed, inputFor(source, difficulty)).candidates
          .filter((candidate) => candidate.kind === 'phrase' && candidate.eligible)
          .map((candidate) => candidate.surface);
        expect(phrases, `${term} @${difficulty}: full term is not proven`).toContain(term);
        expect(blankTexts(source, difficulty), `${term} @${difficulty}: half blank`).not.toContain(half);
      }
      expect(blankTexts(source, 85, { overrides: { exclude: [{ text: term }] } })).not.toContain(half);
      // Including a fragment of the proven term is refused, never silently
      // accepted or turned into a partial blank.
      expect(
        refusalCode(() =>
          generateCloze({
            ...inputFor(source, 85),
            overrides: { include: [{ text: half }] },
          }),
        ),
        `${term}: include half`,
      ).toBe('OVERRIDE_FRAGMENT');
      expect(blankTexts(source, 45, { options: { targetBlankCount: 8 } })).not.toContain(half);
    }

    // `millikelvin temperatures` is a plural-head compound with neither a
    // determiner nor a provably adjectival modifier, so the v15 disambiguation
    // rule makes it ineligible as a whole. No half may be emitted instead.
    const millikelvin =
      'The superconducting qubit maintains coherence at millikelvin temperatures.';
    for (const difficulty of [45, 70, 85]) {
      const texts = blankTexts(millikelvin, difficulty);
      expect(texts, `millikelvin @${difficulty}: half blank`).not.toContain('millikelvin');
      expect(texts, `millikelvin @${difficulty}: half blank`).not.toContain('temperatures');
    }

    // `in peat deposits` is a plural-head compound with neither a determiner
    // nor a provably adjectival modifier, so the v15 disambiguation rule makes
    // the whole term ineligible. No fragment may be emitted instead.
    const peat = 'The tidal marsh sequesters carbon in peat deposits.';
    for (const difficulty of [45, 70, 85]) {
      expect(blankTexts(peat, difficulty), `peat deposits @${difficulty}: half blank`).not.toContain(
        'peat',
      );
      expect(blankTexts(peat, difficulty), `peat deposits @${difficulty}: half blank`).not.toContain(
        'deposits',
      );
    }

    // The whole nominal window is the blankable unit. When a plural-head
    // compound cannot be proved in full (`mitochondrial outer membrane pores`),
    // no prefix, interior window, or head may be emitted in its place.
    const prefixWindows: Array<{
      source: string;
      term: string;
      includeCode: 'OVERRIDE_FRAGMENT' | 'OVERRIDE_NOT_FOUND';
    }> = [
      {
        source: 'Mitochondrial outer membrane pores regulate apoptosis.',
        term: 'mitochondrial outer membrane pores',
        includeCode: 'OVERRIDE_FRAGMENT',
      },
      {
        source: 'Ribosomal protein gene clusters expand during evolution.',
        term: 'ribosomal protein gene clusters',
        includeCode: 'OVERRIDE_NOT_FOUND',
      },
      {
        source: 'Endoplasmic reticulum stress responses activate chaperones.',
        term: 'endoplasmic reticulum stress responses',
        includeCode: 'OVERRIDE_FRAGMENT',
      },
      {
        source: 'Hypoxia inducible factor target genes promote angiogenesis.',
        term: 'hypoxia inducible factor target genes',
        includeCode: 'OVERRIDE_FRAGMENT',
      },
      {
        source: 'Sodium dependent glucose transporters import sugar.',
        term: 'sodium dependent glucose transporters',
        includeCode: 'OVERRIDE_NOT_FOUND',
      },
    ];
    for (const { source, term, includeCode } of prefixWindows) {
      const termWords = term.split(' ');
      const assertNoFragment = (texts: string[], label: string): void => {
        for (const text of texts) {
          const lower = text.toLowerCase();
          expect(
            term.includes(lower) && lower !== term,
            `${term} ${label}: emitted fragment "${text}"`,
          ).toBe(false);
        }
      };
      const prefix = termWords.slice(0, 2).join(' ');
      for (const difficulty of [45, 70, 85]) {
        assertNoFragment(blankTexts(source, difficulty), `@${difficulty}`);
        assertNoFragment(
          blankTexts(source, difficulty, { options: { targetBlankCount: 8 } }),
          `@${difficulty} target 8`,
        );
        // The unproven compound is not a selectable term: the engine refuses
        // the unsafe selector instead of emitting a prefix, slice or head.
        expect(
          refusalCode(() =>
            generateCloze({
              ...inputFor(source, difficulty),
              overrides: { exclude: [{ text: term }] },
            }),
          ),
          `${term}: exclude @${difficulty}`,
        ).toBe('OVERRIDE_NOT_FOUND');
        expect(
          refusalCode(() =>
            generateCloze({
              ...inputFor(source, difficulty),
              overrides: { include: [{ text: prefix }] },
            }),
          ),
          `${term}: include ${prefix} @${difficulty}`,
        ).toBe(includeCode);
      }
    }

    // A determiner-led plural subject followed by its base predicate proves the
    // complete compound; the whole term survives and neither half replaces it.
    const repair = 'The repair enzymes methylate the damaged bases.';
    for (const difficulty of [45, 70, 85]) {
      const texts = blankTexts(repair, difficulty);
      expect(texts, `repair enzymes @${difficulty}`).toContain('repair enzymes');
      expect(texts, `repair enzymes @${difficulty}`).not.toContain('repair');
      expect(texts, `repair enzymes @${difficulty}`).not.toContain('enzymes');
    }
  });

  it('rejects a lowercase technical verb even when the tagger calls it a proper noun', () => {

    const source = [
      'Enzymes phosphorylate substrates.',
      'The kinase phosphorylates the receptor.',
      'Enzymes upregulate transcription.',
      'The enzyme phosphorylates the substrate.',
      'The enzyme phosphorylated the substrate.',
    ].join(' ');
    const predicateFragments = [
      'phosphorylate',
      'phosphorylates',
      'phosphorylated',
      'upregulate',
      'Enzymes phosphorylate',
      'phosphorylate substrates',
      'kinase phosphorylates',
      'phosphorylates the receptor',
      'enzyme phosphorylates',
      'enzyme phosphorylated',
      'phosphorylated the substrate',
    ];

    for (const difficulty of [45, 70, 85]) {
      const generated = generateCloze(inputFor(source, difficulty));
      const texts = generated.blanks.map((blank) =>
        source.slice(blank.range.start, blank.range.end),
      );
      const leaked = texts.filter((text) =>
        predicateFragments.some((fragment) => text.includes(fragment)),
      );
      expect(leaked, `difficulty ${difficulty}`).toEqual([]);
    }
  });

  it('keeps complete heat terms instead of the visible single word', () => {
    const source = exampleSource('thermodynamics-study-guide.md');
    const generated = generateCloze(inputFor(source, 70));
    const texts = generated.blanks.map((blank) => source.slice(blank.range.start, blank.range.end));
    expect(texts).toContain('total heat content');
    expect(texts).not.toContain('heat');
    assertNoAnswerSurfaceVisible(source, generated.blanks);
  });

  it('does not truncate a multiword term at difficulty 70 or 85', () => {
    for (const name of ['cell-biology-notes.md', 'thermodynamics-study-guide.md']) {
      const source = exampleSource(name);
      for (const difficulty of [45, 70, 85]) {
        const generated = generateCloze(inputFor(source, difficulty));
        const texts = generated.blanks.map((blank) => source.slice(blank.range.start, blank.range.end));
        // Precision is deliberately allowed to under-fill: once tails such as
        // `internal energy` and `accessible microstates` are shadowed inside
        // their longer terms, the 45 thermo guide has two complete terms left.
        const minimumBlanks =
          name === 'cell-biology-notes.md' ? 5 : difficulty === 45 ? 2 : 3;
        expect(generated.blanks.length, `${name} @${difficulty}`).toBeGreaterThanOrEqual(minimumBlanks);
        assertNoAnswerSurfaceVisible(source, generated.blanks);
        assertBlankRangesAvoidExamples(source, generated.blanks);
        assertCompleteStudyTerms(source, texts);
        expect(texts, `${name} @${difficulty}`).not.toContain('concentration');
        expect(texts, `${name} @${difficulty}`).not.toContain('junctions');
        // `part` is only a fragment of `part of the universe`.
        expect(texts, `${name} @${difficulty}`).not.toContain('part');
      }
    }
  });

  it('never emits a predicate tail or a truncated compound from a nominal run', () => {
    const sources = [
      'The two sodium channels open together.',
      'Calcium calmodulin dependent kinase II is enriched in the postsynaptic density.',
      'Long term potentiation is a persistent strengthening of synapses.',
      'The sodium channels and potassium channels open during depolarization.',
      'The motor proteins and the cargo receptors bind the vesicles.',
      'Each of the carrier proteins imports one glucose molecule.',
    ];
    const forbidden = [
      'open together',
      'open',
      'Calcium',
      'calmodulin',
      'dependent kinase II',
      'term potentiation',
      'potentiation',
      'potassium',
      'motor',
      'carrier',
    ];
    for (const source of sources) {
      for (const difficulty of [45, 70, 85]) {
        const generated = generateCloze(inputFor(source, difficulty));
        const texts = generated.blanks.map((blank) => source.slice(blank.range.start, blank.range.end));
        for (const text of texts) {
          expect(forbidden, `${source} @${difficulty}: ${text}`).not.toContain(text);
          expect(text, `${source} @${difficulty}: ${text}`).not.toMatch(/\bopen\b/i);
        }
        // The one complete multiword term in this corpus that survives must
        // be the whole phrase, never a suffix of it.
        const potentiation = texts.filter((text) => /potentiation/i.test(text));
        expect(potentiation.every((text) => text === 'Long term potentiation')).toBe(true);
        assertNoAnswerSurfaceVisible(source, generated.blanks);
      }
    }
  });

  it('shadows every sub-span of a transport term before a predicate and object', () => {
    const note = [
      '# Synaptic transmission',
      '',
      'Synaptic transmission begins when an action potential reaches the presynaptic terminal and depolarizes the membrane. Voltage gated calcium channels open, allowing calcium influx into the active zone. Calcium binds synaptotagmin, which triggers vesicle fusion and neurotransmitter release into the synaptic cleft.',
      '',
      'Glutamate diffuses across the cleft and binds AMPA receptors on the postsynaptic membrane. Receptor activation opens cation channels and produces an excitatory postsynaptic potential. Stronger stimulation recruits NMDA receptors, whose calcium permeability depends on relief of the magnesium block. This calcium signal activates calcium calmodulin dependent kinase II, an enzyme enriched in the postsynaptic density.',
      '',
      'Long term potentiation is a persistent strengthening of synapses and is widely studied as a cellular model of learning. For example, high frequency stimulation of the Schaffer collateral pathway increases synaptic efficacy in hippocampal slices. Such experiments use field recordings to measure the slope of the excitatory postsynaptic potential.',
      '',
      'Termination of signaling requires glutamate uptake by glial transporters and diffusion away from the cleft. The sodium dependent glutamate transporters use the sodium gradient to clear transmitter, while potassium channels restore the resting potential. Mitochondria near the terminal supply ATP for vesicle recycling.',
    ].join('\n');
    const sources = [
      'The sodium dependent glucose transporters use the sodium gradient.',
      'The sodium dependent glutamate transporters use the sodium gradient.',
      'The sodium dependent glucose transporters require the sodium gradient.',
      'The sodium dependent glucose transporters need the sodium gradient.',
      'The sodium dependent glucose transporters rely on the sodium gradient.',
      note,
    ];
    const forbidden = [
      'dependent glucose',
      'glucose',
      'dependent',
      'dependent glutamate',
      'glutamate',
      'sodium dependent glucose',
      'sodium dependent glutamate',
      'transporters',
    ];
    for (const source of sources) {
      for (const difficulty of [45, 70, 85]) {
        const generated = generateCloze(inputFor(source, difficulty));
        const texts = generated.blanks.map((blank) => source.slice(blank.range.start, blank.range.end));
        expect(generated.blanks.length, `${source} @${difficulty}`).toBeGreaterThan(0);
        for (const text of texts) {
          expect(forbidden, `${source} @${difficulty}: ${text}`).not.toContain(text);
        }
        assertNoAnswerSurfaceVisible(source, generated.blanks);
        assertBlankRangesAvoidExamples(source, generated.blanks);
        assertCompleteStudyTerms(source, texts);
      }
      for (const targetBlankCount of [3, 8, 12]) {
        const generated = generateCloze({
          ...inputFor(source, 45),
          options: { targetBlankCount },
        });
        const texts = generated.blanks.map((blank) => source.slice(blank.range.start, blank.range.end));
        expect(generated.blanks.length, `${source} target ${targetBlankCount}`).toBeGreaterThan(0);
        for (const text of texts) {
          expect(forbidden, `${source} target ${targetBlankCount}: ${text}`).not.toContain(text);
        }
        assertNoAnswerSurfaceVisible(source, generated.blanks);
      }
    }
  });

  it('degrades to a zero-blank exercise when every sentence is illustrative', () => {
    const source = [
      '## Example: one',
      '',
      'For example, ice melts in a warm room.',
      '',
      '## Worked example: two',
      '',
      'A gas expands isothermally and does work.',
    ].join('\n');

    const generated = generateCloze(inputFor(source, 85));
    expect(generated.blanks).toEqual([]);
    expect(generated.clozeMarkdown).toBe(source);
    assertBlankRangesAvoidExamples(source, generated.blanks);
  });

});
