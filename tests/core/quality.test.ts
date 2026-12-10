import { describe, expect, it } from 'vitest';
import { analyzeCandidates, generateCloze } from '../../src/core/index.js';
import { parseMarkdownDocument } from '../../src/core/markdown.js';

function blankTexts(source: string, difficulty: number) {
  return generateCloze({ sourceMarkdown: source, difficulty }).blanks.map((blank) =>
    source.slice(blank.range.start, blank.range.end),
  );
}

describe('automatic blank quality', () => {
  it('never blanks a numeral used only as a heading label or attached quantity', () => {
    const source = [
      '# 5. Why the balloon stays flat',
      '',
      'Aerobic respiration consumes 6 O2 molecules and produces 6 CO2 molecules.',
      '',
      'The reaction uses 1/2 mole of carbon at 300 °C.',
    ].join('\n');

    for (const difficulty of [45, 70, 85]) {
      const blanks = blankTexts(source, difficulty);
      expect(blanks.filter((text) => /^\d+$/.test(text))).toEqual([]);
      expect(blanks).not.toContain('6');
      // Prose fractions are quantities, not structural labels: keep them.
      expect(blanks).toContain('1/2');
    }
  });

  it('never blanks definition cues, light nouns, or bare predicates from prose', () => {
    const source = [
      'First, notice what **did** stick on that quiz.',
      '',
      'Check for the **P**: P means photosynthesis in NADP+.',
      '',
      'The plus sign means the carrier is missing electrons.',
      '',
      'When a plant builds glucose to release energy, the process is exergonic.',
    ].join('\n');

    const banned = new Set([
      'stick',
      'Check',
      'means',
      'sign',
      'release',
      'release energy',
      'means photosynthesis',
    ]);
    for (const difficulty of [45, 70, 85]) {
      const blanks = blankTexts(source, difficulty);
      expect(blanks.filter((text) => banned.has(text))).toEqual([]);
    }
    // The quality rule must not silence the concepts around the cues.
    expect(blankTexts(source, 85)).toEqual(expect.arrayContaining(['carrier', 'electrons']));
  });

  it('never blanks a bare infinitive after to', () => {
    // The candidate extractor accepts a noun after `to` (`to school`) and can
    // also accept the verb in `to continue`; selection must not turn that
    // predicate into a blank. The noun in the first sentence is the concept.
    const cases = [
      {
        source: '# Mitosis\n\nMitosis produces cells.\n\nMitosis needs to divide.\n',
        noun: 'cells',
        verb: 'divide',
      },
      {
        source: '# Regulation\n\nGlycolysis produces ATP.\n\nGlycolysis needs to continue.\n',
        noun: 'ATP',
        verb: 'continue',
      },
      {
        source: '# Catalysis\n\nEnzymes lower energy.\n\nEnzymes need to accelerate.\n',
        noun: 'energy',
        verb: 'accelerate',
      },
    ];
    for (const { source, noun, verb } of cases) {
      for (const difficulty of [75, 100]) {
        const blanks = blankTexts(source, difficulty);
        expect(blanks, source).not.toContain(verb);
        expect(blanks, source).toContain(noun);
      }
    }
  });

  it('keeps a definition cue out of the blank at every position in the span', () => {
    const cueWords = new Set([
      'mean',
      'means',
      'meant',
      'called',
      'known',
      'defined',
      'refers',
      'referred',
      'denote',
      'denotes',
      'represent',
      'represents',
      'describe',
      'describes',
      'stand',
      'stands',
      'sign',
      'check',
    ]);
    const sources = [
      'Oxidation means loss of electrons.',
      'Photosynthesis means plants make sugar.',
      'P means photosynthesis is the process.',
      'This process is called osmosis.',
    ];

    for (const source of sources) {
      for (const difficulty of [45, 70, 85]) {
        for (const text of blankTexts(source, difficulty)) {
          const words = text.toLowerCase().match(/[\p{L}]+/gu) ?? [];
          expect(
            words.filter((word) => cueWords.has(word)),
            `blank ${JSON.stringify(text)} contains a definition cue`,
          ).toEqual([]);
        }
      }
    }

    // Cue at the tail: the concept before it is the blank, not `Oxidation means`.
    expect(blankTexts('Oxidation means loss of electrons.', 85)).toContain('Oxidation');
    expect(blankTexts('Oxidation means loss of electrons.', 85)).not.toContain(
      'Oxidation means',
    );
    // Cue at the head: the phrase after it is the remaining concept, not the cue.
    expect(blankTexts('P means photosynthesis is the process.', 85)).toContain(
      'photosynthesis',
    );
    expect(blankTexts('P means photosynthesis is the process.', 85)).not.toContain(
      'means photosynthesis',
    );
    // A determiner-led noun use is not a definition cue; keep the term.
    expect(blankTexts('A means of transport moves cargo.', 85)).toContain(
      'means of transport',
    );
    // A light noun in the middle does not turn the word before it into a
    // standalone truncated blank.
    expect(blankTexts('The control check confirms the result.', 85)).not.toContain(
      'control',
    );
  });

  it('recalls a content noun from an ordinary definitional sentence', () => {
    const cases = [
      { source: 'Glycolysis splits glucose in half.', expected: 'glucose', predicate: 'splits' },
      { source: 'Rubisco fixes carbon dioxide.', expected: 'carbon dioxide', predicate: 'fixes' },
      { source: '1. First concept is osmosis.', expected: 'osmosis', predicate: 'is' },
      { source: 'The first concept is osmosis.', expected: 'osmosis', predicate: 'is' },
      { source: 'Mitochondria produce ATP.', expected: 'ATP', predicate: 'produce' },
      { source: 'Insulin regulates blood sugar.', expected: 'blood sugar', predicate: 'regulates' },
      { source: 'Chlorophyll absorbs light energy.', expected: 'light energy', predicate: 'absorbs' },
    ];
    for (const { source, expected, predicate } of cases) {
      const blanks = blankTexts(source, 85);
      expect(blanks, source).toContain(expected);
      expect(blanks, source).not.toContain(predicate);
    }

    // A sentence-initial noun that also looks like a third-person verb is the
    // subject, not a predicate that opens an object.
    for (const difficulty of [45, 70, 85]) {
      expect(blankTexts('Cells decarboxylate.', difficulty)).toEqual([]);
    }
  });

  it('never blanks a verb-headed predicate and keeps compounds nominal', () => {
    // A compound-head spelling (`-ase`, `-ide`, `-or`, `-ol`, `-ose`) is not
    // positive noun evidence for a lowercase verb after a subject; the
    // verb-headed span is never a candidate. The sentence still yields a
    // content noun at 85 where one is available.
    const predicateCases: Array<{ source: string; predicate: string; content?: string }> = [
      { source: 'Cells release energy.', predicate: 'release energy', content: 'energy' },
      { source: 'Cells release energy during respiration.', predicate: 'release energy', content: 'respiration' },
      { source: 'Cells provide energy.', predicate: 'provide energy', content: 'energy' },
      { source: 'Cells control glucose.', predicate: 'control glucose', content: 'glucose' },
      { source: 'Cells focus attention.', predicate: 'focus attention', content: 'attention' },
      { source: 'Cells monitor glucose.', predicate: 'monitor glucose', content: 'glucose' },
      { source: 'Cells decompose glucose.', predicate: 'decompose glucose', content: 'glucose' },
      { source: 'Cells generate glucose.', predicate: 'generate glucose', content: 'glucose' },
      { source: 'Cells activate glucose.', predicate: 'activate glucose', content: 'glucose' },
      { source: 'Cells regulate glucose.', predicate: 'regulate glucose', content: 'glucose' },
      { source: 'Cells phosphorylate glucose.', predicate: 'phosphorylate glucose', content: 'glucose' },
      { source: 'Cells release energy stores during exercise.', predicate: 'release energy', content: 'energy' },
      { source: 'Cells release glucose stores during fasting.', predicate: 'release glucose', content: 'glucose' },
      { source: 'Cells release glucose during fasting.', predicate: 'release glucose', content: 'glucose' },
      // Zero blanks on an ordinary subject-verb-object sentence is a recall
      // bug, not safety. The object must stay quizzed.
      { source: 'Cells need energy.', predicate: 'need energy', content: 'energy' },
      { source: 'Cells require glucose during fasting.', predicate: 'require glucose', content: 'glucose' },
      { source: 'Cells require energy.', predicate: 'require energy', content: 'energy' },
      { source: 'Cells obtain energy.', predicate: 'obtain energy', content: 'energy' },
      { source: 'Cells anchor proteins.', predicate: 'anchor proteins' },
      { source: 'Cells chase signals.', predicate: 'chase signals' },
      { source: 'Cells purchase energy.', predicate: 'purchase energy', content: 'energy' },
      { source: 'Enzymes lower activation energy.', predicate: 'lower activation', content: 'activation energy' },
      { source: 'Plants produce oxygen.', predicate: 'produce oxygen', content: 'oxygen' },
      { source: 'Mitochondria generate ATP.', predicate: 'generate ATP', content: 'ATP' },
      // A singular compound subject plus a base predicate is still a clause.
      { source: 'The enzyme inhibitors in the cell block glycolysis.', predicate: 'block glycolysis' },
      { source: 'Hexokinase and phosphofructokinase regulate glycolysis.', predicate: 'regulate glycolysis' },
    ];

    const eligibleTexts = (source: string) =>
      analyzeCandidates({ sourceMarkdown: source, difficulty: 85 })
        .candidates.filter((candidate) => candidate.eligible)
        .map((candidate) => candidate.surface);

    for (const { source, predicate, content } of predicateCases) {
      const verb = predicate.split(/\s+/)[0] as string;
      for (const difficulty of [45, 70, 85]) {
        const texts = blankTexts(source, difficulty);
        expect(texts, `${source} @${difficulty}`).not.toContain(predicate);
        // No blank span may be verb-headed, whatever else it contains.
        expect(
          texts.filter((text) => text.toLowerCase().startsWith(verb.toLowerCase())),
          `${source} @${difficulty} verb-headed blank`,
        ).toEqual([]);
      }
      expect(eligibleTexts(source), source).not.toContain(predicate);
      if (content !== undefined) {
        expect(blankTexts(source, 85), source).toContain(content);
      }
    }

    // The same proof must not reject the noun compounds it already admitted.
    const compoundCases: Array<[string, string]> = [
      ['The enzyme lactate dehydrogenase converts pyruvate.', 'lactate dehydrogenase'],
      ['Release factor binds the ribosome.', 'Release factor'],
      ['The receptor kinase phosphorylates the cytoplasmic tail.', 'receptor kinase'],
      ['Catalyst activity.', 'Catalyst activity'],
      ['Glucose is a sugar.', 'Glucose'],
      ['Water moves through osmosis.', 'Water'],
      ['ATP stores energy.', 'ATP'],
      ['Blood sugar rises after meals.', 'Blood sugar'],
      ['Insulin regulates blood sugar.', 'blood sugar'],
      ['The protein kinase activity increases with temperature.', 'kinase activity'],
    ];
    for (const [source, term] of compoundCases) {
      expect(eligibleTexts(source), source).toContain(term);
    }

    // This compound is not a whole-phrase blank on the baseline; the proof
    // must not expose a truncated prefix of it instead.
    const unfolded = eligibleTexts('The unfolded protein response protects the cell.');
    expect(unfolded).toContain('cell');
    expect(unfolded).not.toContain('unfolded');
    expect(unfolded).not.toContain('unfolded protein');
    expect(unfolded).not.toContain('protein response');
  });

  it('never blanks a prefix of a nominal run it cannot blank whole', () => {
    const source =
      'Oxygen sits at the end of the electron transport chain as the final electron acceptor.';
    const run = 'end of the electron transport chain';

    for (const difficulty of [45, 70, 85]) {
      const generated = generateCloze({ sourceMarkdown: source, difficulty });
      const eligible = analyzeCandidates({ sourceMarkdown: source, difficulty }).candidates.filter(
        (candidate) => candidate.eligible,
      );
      for (const blank of generated.blanks) {
        const text = source.slice(blank.range.start, blank.range.end);
        expect(run.startsWith(text) && text !== run).toBe(false);
        for (const longer of eligible) {
          const contains =
            longer.range.start <= blank.range.start && blank.range.end <= longer.range.end;
          if (contains && longer.surface.length > text.length && longer.surface.startsWith(text)) {
            throw new Error(`blank ${JSON.stringify(text)} is a prefix of ${JSON.stringify(longer.surface)}`);
          }
        }
      }
    }
  });

  it('selects a name-led plural compound subject as a whole term', () => {
    const source = 'Electron transport chains produce ATP in mitochondria.';
    for (const difficulty of [50, 75, 100]) {
      expect(blankTexts(source, difficulty)).toEqual(['Electron transport chains']);
    }
    // A proper prefix is upgraded to the complete term, never emitted alone.
    const included = generateCloze({
      sourceMarkdown: source,
      difficulty: 50,
      overrides: { include: [{ text: 'Electron transport' }] },
    });
    expect(
      included.blanks.map((blank) => source.slice(blank.range.start, blank.range.end)),
    ).toEqual(['Electron transport chains']);
  });

  it('keeps the name-led plural compound whole before release and generate', () => {
    for (const source of [
      'Electron transport chains release energy.',
      'Electron transport chains generate energy.',
    ]) {
      for (const difficulty of [50, 75, 100]) {
        expect(blankTexts(source, difficulty)).toEqual(['Electron transport chains']);
      }
      const included = generateCloze({
        sourceMarkdown: source,
        difficulty: 50,
        overrides: { include: [{ text: 'Electron transport' }] },
      });
      expect(
        included.blanks.map((blank) => source.slice(blank.range.start, blank.range.end)),
      ).toEqual(['Electron transport chains']);
    }
  });

  it('keeps illustrative examples intact while blanking the surrounding concept', () => {
    const source =
      '**Entropy** measures the number of accessible microstates. ' +
      'For example, compressing a gas in an insulated cylinder raises its temperature because work is done on the system.';
    const parsed = parseMarkdownDocument(source);
    expect(parsed.illustrativeSpans.length).toBeGreaterThan(0);

    for (const difficulty of [45, 70, 85]) {
      const generated = generateCloze({ sourceMarkdown: source, difficulty });
      expect(generated.blanks.length).toBeGreaterThan(0);
      for (const blank of generated.blanks) {
        for (const span of parsed.illustrativeSpans) {
          const overlaps = blank.range.start < span.range.end && span.range.start < blank.range.end;
          expect(overlaps, `blank overlaps an example: ${source.slice(blank.range.start, blank.range.end)}`).toBe(false);
        }
      }
      expect(generated.clozeMarkdown).toContain(
        'For example, compressing a gas in an insulated cylinder',
      );
    }
  });

  it('recalls whole objects across a generated SVO corpus without verb-headed blanks', () => {
    const subjects: Array<[string, string]> = [
      ['cell', 'cells'],
      ['enzyme', 'enzymes'],
      ['protein', 'proteins'],
      ['membrane', 'membranes'],
      ['nucleus', 'nuclei'],
      ['mitochondrion', 'mitochondria'],
    ];
    const verbs: Array<[string, string]> = [
      ['produces', 'produce'],
      ['regulates', 'regulate'],
      ['synthesizes', 'synthesize'],
      ['binds', 'bind'],
    ];
    const objects = ['glucose', 'proteins', 'amino acids', 'calcium ions'];
    const cueWords = new Set([
      'mean',
      'means',
      'called',
      'known',
      'refers',
      'sign',
      'check',
    ]);

    for (const [singular, plural] of subjects) {
      for (const [v3, base] of verbs) {
        for (const object of objects) {
          for (const [source, verb] of [
            [`The ${singular} ${v3} ${object}.`, v3],
            [`${plural[0]!.toUpperCase()}${plural.slice(1)} ${base} ${object}.`, base],
          ] as Array<[string, string]>) {
            const generated = generateCloze({ sourceMarkdown: source, difficulty: 85 });
            const texts = generated.blanks.map((blank) =>
              source.slice(blank.range.start, blank.range.end),
            );
            // `Proteins produce proteins.` repeats the same surface on both
            // sides of the predicate. `The protein produces proteins.` does
            // the same in singular/plural form. Either occurrence would leak
            // the other answer through its inflection, so both shapes are
            // intentionally silent.
            const repeatsObjectAsPlural =
              singular.toLowerCase() !== plural.toLowerCase() &&
              object.toLowerCase() === plural.toLowerCase();
            if (
              (plural.toLowerCase() === object &&
                source.startsWith(`${plural[0]!.toUpperCase()}${plural.slice(1)} `)) ||
              (repeatsObjectAsPlural && source.startsWith(`The ${singular} `))
            ) {
              expect(texts, source).toEqual([]);
              continue;
            }
            expect(texts.length, source).toBeGreaterThan(0);
            for (const text of texts) {
              const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
              expect(words, `${source} :: ${text}`).not.toContain(verb);
              expect(
                words.filter((word) => cueWords.has(word)),
                `${source} :: ${text}`,
              ).toEqual([]);
              expect(text, `${source} :: ${text}`).not.toMatch(/^\d+$/);
            }
            // These objects carry the definition; they must survive whole.
            if (object === 'glucose' || object === 'amino acids' || object === 'calcium ions') {
              expect(texts, `${source} whole object`).toContain(object);
            }
            const again = generateCloze({ sourceMarkdown: source, difficulty: 85 });
            expect(again.exerciseId, source).toBe(generated.exerciseId);
            expect(again.clozeMarkdown, source).toBe(generated.clozeMarkdown);
          }
        }
      }
    }
  });

  it('keeps named subjects out of the predicate and blanks their objects', () => {
    const cases: Array<[string, string]> = [
      ['Krebs cycle produces ATP.', 'ATP'],
      ['Ames test detects mutations.', 'mutations'],
      ['Krebs cycle produces glucose.', 'glucose'],
      ['Krebs cycle stores energy.', 'energy'],
      ['The Krebs cycle produces ATP.', 'Krebs cycle'],
      // Intransitive and copula predicates leave no object; the named subject
      // is the content blank, and the bare verb must never be exposed.
      ['Krebs cycle increases with exercise.', 'Krebs cycle'],
      ['Krebs cycle works well.', 'Krebs cycle'],
      ['Krebs cycle occurs in the mitochondrial matrix.', 'Krebs cycle'],
      ['Krebs cycle remains active during fasting.', 'Krebs cycle'],
      ['Ames test works.', 'Ames test'],
      // Name compounds are recognized by shape, not by a fixed eponym list.
      // A single-word name, a multiword name and a two-token sentence-initial
      // name each own the subject; `works well` must never expose `well`.
      ['The Nernst equation calculates membrane potential.', 'Nernst equation'],
      ['Nernst equation calculates membrane potential.', 'Nernst equation'],
      ['The Hardy Weinberg principle describes allele frequencies.', 'Hardy Weinberg principle'],
      ['Hardy Weinberg equilibrium describes allele frequencies.', 'allele frequencies'],
      ['The Le Chatelier principle predicts equilibrium shifts.', 'Le Chatelier principle'],
      ['Le Chatelier principle works well.', 'Le Chatelier principle'],
      ['Watson Crick model works well.', 'Watson Crick model'],
      ['Michaelis constant works well.', 'Michaelis constant'],
    ];
    for (const [source, expected] of cases) {
      for (const difficulty of [70, 85]) {
        const texts = blankTexts(source, difficulty);
        expect(texts, `${source} @${difficulty}`).toContain(expected);
        expect(
          texts.filter((text) =>
            /\b(?:produces|detects|stores|increases|works|occurs|remains|calculates|describes|predicts)\b/u.test(
              text,
            ),
          ),
          `${source} @${difficulty}`,
        ).toEqual([]);
        expect(texts, `${source} @${difficulty}`).not.toContain('well');
      }
    }
  });

  it('restores already-blankable named compounds and their includes', () => {
    const cases: Array<[string, string]> = [
      ['Calvin cycle fixes carbon.', 'Calvin cycle'],
      ['Cori cycle produces lactate.', 'Cori cycle'],
      ['Urea cycle converts ammonia.', 'Urea cycle'],
      ['Golgi apparatus modifies proteins.', 'Golgi apparatus'],
      ['Benedict test detects glucose.', 'Benedict test'],
      ['Warburg effect describes glycolysis.', 'Warburg effect'],
    ];
    for (const [source, term] of cases) {
      for (const difficulty of [70, 85]) {
        expect(blankTexts(source, difficulty), source).toContain(term);
        const included = generateCloze({
          sourceMarkdown: source,
          difficulty,
          overrides: { include: [{ text: term }] },
        });
        expect(
          included.blanks.map((blank) => source.slice(blank.range.start, blank.range.end)),
          `${source} @${difficulty} include`,
        ).toContain(term);
      }
    }
  });

  it('recognizes single-word and coordinated names without fragments', () => {
    for (const difficulty of [70, 85]) {
      expect(blankTexts('Zeta potential measures charge.', difficulty)).toContain('Zeta potential');
      expect(blankTexts('Hershey Chase experiment confirmed DNA.', difficulty)).toContain('DNA');

      const watson = blankTexts('Watson and Crick model works well.', difficulty);
      expect(watson).toContain('Watson and Crick model');
      expect(watson).not.toContain('Crick model');

      const facilitated = blankTexts('Facilitated diffusion works well.', difficulty);
      expect(facilitated).toContain('Facilitated diffusion');
      expect(facilitated).not.toContain('well');
    }
  });

  it('closes lowercase-particle names and ambiguous-predicate name subjects', () => {
    const cases: Array<[string, string]> = [
      // An ambiguous third-person predicate (`measures`) with a two-word
      // complement must not shadow the proven name subject into silence.
      ['Zeta potential measures surface charge.', 'Zeta potential'],
      ['Nernst equation measures membrane potential.', 'Nernst equation'],
      // A lowercase particle is inside the name, never a blank edge.
      ['Van der Waals force works well.', 'Van der Waals force'],
      ['Van der Waals force explains adhesion.', 'adhesion'],
      ['Van der Waals interactions are weak.', 'Van der Waals interactions'],
      ['De la Cruz model works well.', 'De la Cruz model'],
      ['de la Cruz model works well.', 'de la Cruz model'],
      ['van der Waals force explains adhesion.', 'adhesion'],
      // A coordinated name's first word is not a standalone term.
      ['Watson and Crick model moves glucose.', 'glucose'],
      ['Hershey and Chase experiment moves glucose.', 'glucose'],
    ];
    for (const [source, expected] of cases) {
      for (const difficulty of [70, 85]) {
        const texts = blankTexts(source, difficulty);
        expect(texts, `${source} @${difficulty}`).toContain(expected);
        for (const fragment of ['Van der', 'force', 'Watson', 'Hershey', 'well']) {
          expect(texts, `${source} @${difficulty} fragment ${fragment}`).not.toContain(
            fragment,
          );
        }
      }
    }
  });

  it('keeps named plural heads whole before their predicates', () => {
    const cases: Array<[string, string]> = [
      // A single-word name with a singular head and an intransitive predicate
      // must not be silenced by the trailing `-s` ambiguity.
      ['Nernst equation functions.', 'Nernst equation'],
      // A multiword name whose head is separated from its predicate by no
      // positive noun morphology still owns the whole head.
      ['Van der Waals force functions.', 'Van der Waals force'],
      ['Van der Waals interactions functions.', 'Van der Waals interactions'],
      ['Van der Waals forces functions.', 'Van der Waals forces'],
      ['Van der Waals forces are weak.', 'Van der Waals forces'],
      ['Lineweaver Burk plots function.', 'Lineweaver Burk plots'],
      ['Hardy Weinberg principles describe allele frequencies.', 'Hardy Weinberg principles'],
      ['Watson and Crick models function.', 'Watson and Crick models'],
      // The name stops before the predicate; `works` and `well` stay visible.
      ['Hardy Weinberg works well.', 'Hardy Weinberg'],
    ];
    for (const [source, expected] of cases) {
      for (const difficulty of [70, 85]) {
        const texts = blankTexts(source, difficulty);
        expect(texts, `${source} @${difficulty}`).toContain(expected);
        for (const fragment of ['well', 'functions', 'function', 'works', 'Van der']) {
          expect(texts, `${source} @${difficulty} fragment ${fragment}`).not.toContain(
            fragment,
          );
        }
      }
    }
  });

  it('keeps ordinary plural subjects on the object path', () => {
    // `Gap junctions` is an ordinary plural, not a name compound. The
    // ambiguity shadow must still silence the subject so the proven object is
    // the blank; scoping that shadow to the name run keeps the #101 plural
    // names above working without promoting this subject.
    for (const difficulty of [70, 85]) {
      expect(blankTexts('Gap junctions connect cells.', difficulty), `@${difficulty}`).toEqual([
        'cells',
      ]);
      expect(blankTexts('Gap junctions fix carbon.', difficulty), `@${difficulty}`).toEqual([
        'carbon',
      ]);
    }
  });

  it('keeps an unproven plural subject whole before a noun-shaped predicate', () => {
    // `fibers` and `proteins` carry no noun-suffix morphology, so they read as
    // 3sg predicates and cut the subject, exposing `Spindle` or `Motor` as a
    // half-term. `function` is spelled like a noun but is the predicate here.
    for (const difficulty of [50, 70, 85, 100]) {
      const spindle = blankTexts('Spindle fibers function during mitosis.', difficulty);
      expect(spindle, `spindle @${difficulty}`).not.toContain('Spindle');
      const ion = blankTexts('Ion channels function in signalling.', difficulty);
      expect(ion, `ion @${difficulty}`).not.toContain('Ion');
      // A phrase may not start on the predicate of the subject before it.
      // Once the whole subject is provable it is the blank at 50; every
      // difficulty still blanks a whole term, never the verb tail.
      const motor = blankTexts('Motor proteins function in transport.', difficulty);
      expect(motor, `motor @${difficulty}`).not.toContain('function in transport');
      expect(motor, `motor @${difficulty}`).toEqual(
        difficulty === 50 ? ['Motor proteins'] : ['transport'],
      );
      // The proven compound subject keeps its whole span.
      expect(
        blankTexts('Gap junctions function in signalling.', difficulty),
        `gap @${difficulty}`,
      ).toEqual(['Gap junctions']);
    }
  });

  it('never blanks a productive verb tail after a plural subject', () => {
    // `phosphorylate` is a productive `-ate` verb, so the pair is a clause, not
    // a compound. The subject and its predicate stay whole: nothing is
    // blanked rather than offering the verb phrase as a term.
    for (const difficulty of [50, 70, 85, 100]) {
      expect(
        blankTexts('Protein kinases phosphorylate substrates.', difficulty),
        `verb tail @${difficulty}`,
      ).toEqual([]);
      // The same productive class after a sentence-initial plural subject
      // still blanks its object, so the pair rule did not over-fire.
      expect(
        blankTexts('Enzymes decarboxylate pyruvate.', difficulty),
        `object @${difficulty}`,
      ).toEqual(difficulty === 50 ? [] : ['pyruvate']);
    }
  });

  it('never blanks a modifier half of a plural subject before its predicate', () => {
    // A determiner-led or sentence-initial modifier in front of a plural head
    // is a fragment of the subject, not a term. The copula and the clause-end
    // predicate both prove the head is a subject, so no half is blankable.
    for (const difficulty of [50, 70, 85, 100]) {
      expect(
        blankTexts('The spindle fibers function.', difficulty),
        `determiner-led @${difficulty}`,
      ).toEqual([]);
      expect(
        blankTexts('Spindle fibers are dynamic.', difficulty),
        `copula @${difficulty}`,
      ).toEqual([]);
      // The 3sg-verb shape keeps its object: `examines` is not a plural head.
      expect(
        blankTexts('The apparatus examines function in cells.', difficulty),
        `3sg control @${difficulty}`,
      ).toEqual(['apparatus']);
    }
  });

  it('keeps quantities with their units instead of blanking a bare numeral', () => {
    const cases: Array<[string, string]> = [
      ['The membrane potential is about -70 mV in a resting neuron.', '-70 mV'],
      ['Heat the mixture to 95 degrees for five minutes.', '95 degrees'],
      ['The enzyme increases the rate by 10-fold at 37 °C.', '10-fold'],
      ['The reaction uses 1/2 mole of carbon at 300 °C.', '1/2'],
    ];
    for (const [source, quantity] of cases) {
      for (const difficulty of [45, 70, 85]) {
        expect(
          blankTexts(source, difficulty).filter((text) => /^-?\d+$/.test(text)),
          `${source} @${difficulty}`,
        ).toEqual([]);
      }
      expect(blankTexts(source, 85), source).toContain(quantity);
    }
    // A heading label or an attached formula is never a standalone blank.
    expect(blankTexts('# 5. Why the balloon stays flat', 85)).toEqual([]);
    expect(
      blankTexts(
        'Aerobic respiration consumes 6 O2 molecules and produces 6 CO2 molecules.',
        85,
      ),
    ).not.toContain('6');
  });

  it('blanks a definition next to a worked example without touching the example', () => {
    const source = [
      '# Cell energy',
      '',
      'Glycolysis splits glucose in half and produces ATP.',
      '',
      'For example, a muscle cell converts glycogen to lactate during sprinting.',
      '',
      'Oxidative phosphorylation produces most ATP.',
      '',
      'For instance, the electron transport chain pumps protons across the inner membrane.',
    ].join('\n');
    const parsed = parseMarkdownDocument(source);
    expect(parsed.illustrativeSpans.length).toBeGreaterThan(0);
    const generated = generateCloze({ sourceMarkdown: source, difficulty: 85 });
    const texts = generated.blanks.map((blank) =>
      source.slice(blank.range.start, blank.range.end),
    );
    expect(texts).toContain('glucose');
    for (const blank of generated.blanks) {
      for (const span of parsed.illustrativeSpans) {
        const overlaps = blank.range.start < span.range.end && span.range.start < blank.range.end;
        expect(
          overlaps,
          `blank ${JSON.stringify(source.slice(blank.range.start, blank.range.end))} overlaps an example`,
        ).toBe(false);
      }
    }
    expect(generated.clozeMarkdown).toContain(
      'For example, a muscle cell converts glycogen',
    );
    expect(generated.clozeMarkdown).toContain(
      'For instance, the electron transport chain pumps protons',
    );
  });

  it('never blanks bare modifiers, adverb tails, or clause fragments', () => {
    const cases: Array<{ source: string; banned: string[] }> = [
      {
        source:
          'The sodium-potassium pump exports three sodium ions for every two potassium ions imported.',
        banned: ['every'],
      },
      {
        source: 'Enzymes lower activation energy, so reactions proceed faster.',
        banned: ['faster'],
      },
      {
        source: 'Record the initial burette reading, then add titrant slowly while swirling.',
        banned: ['titrant slowly'],
      },
      {
        source: 'A stationary point occurs where the derivative equals zero.',
        banned: ['derivative equals'],
      },
      {
        source: 'Correlation does not imply causation, and outliers can distort the mean.',
        banned: ['imply causation'],
      },
      {
        source: 'The power rule says that the derivative of xⁿ is n·xⁿ⁻¹.',
        banned: ['xⁿ⁻'],
      },
      {
        source: 'Neurons transmit electrical signals along axons.',
        banned: ['Neurons transmit electrical'],
      },
    ];
    for (const { source, banned } of cases) {
      const blanks = generateCloze({ sourceMarkdown: source, difficulty: 100 }).blanks.map(
        (blank) => source.slice(blank.range.start, blank.range.end),
      );
      for (const surface of banned) {
        expect(blanks, source).not.toContain(surface);
      }
    }
  });
});
