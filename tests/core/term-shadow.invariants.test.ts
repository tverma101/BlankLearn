import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { collectProvenTermRanges } from '../../src/core/candidates.js';
import { generateCloze } from '../../src/core/generate.js';
import { parseMarkdownDocument } from '../../src/core/markdown.js';

const ACCEPTANCE_BATTERY = [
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
  'The sodium dependent glucose transporters use the sodium gradient.',
  'The sodium dependent glutamate transporters require the sodium gradient.',
];

const FRESH_NOTES = [
  [
    'cell signaling',
    [
      '# Cell signaling',
      '',
      'G protein-coupled receptors activate adenylyl cyclase.',
      'The receptor kinase phosphorylates the cytoplasmic tail.',
      'Sodium-potassium pumps restore the resting potential.',
      'Calmodulin, a calcium sensor, binds the effector protein.',
      'For example, adrenaline raises cyclic AMP in liver cells.',
    ].join('\n'),
  ],
  [
    'gene expression',
    [
      '## Transcription',
      '',
      'RNA polymerase synthesizes messenger RNA.',
      'The methyltransferase citrullinates histone H3.',
      'Transcription factors recognize promoter sequences.',
      'The enhancer, a regulatory element, loops toward the promoter.',
      'Which polymerase transcribes ribosomal RNA?',
    ].join('\n'),
  ],
  [
    'metabolism',
    [
      '## Glycolysis',
      '',
      'Hexokinase phosphorylates glucose.',
      'Phosphofructokinase catalyzes the committed step.',
      'Pyruvate dehydrogenase decarboxylates pyruvate.',
      'The citric acid cycle oxidizes acetyl-CoA.',
      'ATP synthase couples proton flow to ATP synthesis.',
    ].join('\n'),
  ],
  [
    'thermodynamics',
    [
      'The standard enthalpy of formation is negative for this compound.',
      'The change in internal energy equals heat added minus work done.',
      'The number of accessible microstates increases with volume.',
      'A spontaneous process has a negative Gibbs free energy change.',
    ].join('\n'),
  ],
  [
    'optics',
    [
      '# Optics',
      '',
      'A converging lens focuses parallel rays at the focal point.',
      'The refractive index depends on wavelength.',
      'Total internal reflection occurs above the critical angle.',
      'Measure the focal length with an optical bench.',
    ].join('\n'),
  ],
  [
    'kinetics',
    [
      '# Reaction kinetics',
      '',
      'The rate constant increases with temperature.',
      'A catalyst lowers the activation energy.',
      'The enzyme-substrate complex forms reversibly.',
      'The transition state has higher free energy.',
    ].join('\n'),
  ],
  [
    'sparse prose',
    [
      'The sample was incubated overnight.',
      'Why does the reaction proceed?',
      'Incubate the mixture at room temperature.',
      'The product, a white solid, precipitates.',
    ].join('\n'),
  ],
  [
    'front matter and math',
    [
      '---',
      'title: Enzyme notes',
      'tags: [enzymes, kinetics]',
      '---',
      '',
      '## Example: inhibition',
      '',
      'For example, a competitive inhibitor binds the active site.',
      'The Michaelis constant measures substrate affinity.',
      'The rate equation is $v = V_{max}[S]/(K_m + [S])$.',
    ].join('\n'),
  ],
  [
    'long chains',
    [
      'The free energy change of the reaction under standard conditions is negative.',
      'The concentration gradient across the membrane drives transport.',
      'The proton motive force powers ATP synthesis.',
    ].join('\n'),
  ],
  [
    'mixed clauses',
    [
      'Hexokinase and phosphofructokinase regulate glycolysis.',
      'The protein that binds ATP changes conformation.',
      'The peptide was acetylated by the transferase.',
      'The symporter takes up lactose against the gradient.',
    ].join('\n'),
  ],
] as const;

const GUIDE_NAMES = ['cell-biology-notes.md', 'thermodynamics-study-guide.md'] as const;

/** Hand-authored from the source sentences, not from the selector's proof. */
const EXPECTED_TERMS: Record<string, string[]> = {
  'cell-biology-notes.md': [
    'high concentration',
    'diffusion of water',
    'semipermeable membrane',
    'polar solutes',
    'oxidative phosphorylation',
    'Golgi apparatus',
    'secretion',
    'sodium-potassium pump',
    'resting potential',
    'membrane proteins',
  ],
  'thermodynamics-study-guide.md': [
    'part of the universe',
    'Surroundings',
    'total heat content',
    'constant pressure',
    'number of accessible microstates',
    'change in internal energy',
    'Gibbs free energy',
  ],
  'battery 1': ['chaperone', 'unfolded proteins', 'complex'],
  'battery 2': ['enzyme', 'lysosome', 'glycosidic bonds'],
  'battery 3': ['gradient', 'inhibition'],
  'battery 4': ['membrane', 'stimulation'],
  'battery 5': ['lysate', 'protease inhibitors'],
  'battery 6': ['cell', 'glycogen', 'liver'],
  'battery 7': ['Allosteric effectors', 'enzyme activity'],
  'battery 8': ['pump', 'sodium', 'glucose'],
  'battery 9': ['methyltransferase', 'histone H3'],
  'battery 10': ['Calmodulin', 'calcium sensor', 'kinase'],
  'battery 11': ['sodium dependent glucose transporters', 'sodium gradient'],
  'battery 12': ['sodium dependent glutamate transporters', 'sodium gradient'],
  'cell signaling': [
    'G protein-coupled receptors',
    'adenylyl cyclase',
    'receptor kinase',
    'cytoplasmic tail',
    'Sodium-potassium pumps',
    'resting potential',
    'Calmodulin',
    'calcium sensor',
    'effector protein',
    'adrenaline',
    'cyclic AMP',
    'liver cells',
  ],
  'gene expression': [
    'RNA polymerase',
    'messenger RNA',
    'methyltransferase',
    'histone H3',
    'Transcription factors',
    'promoter sequences',
    'enhancer',
    'regulatory element',
    'ribosomal RNA',
  ],
  metabolism: [
    'Hexokinase',
    'glucose',
    'Phosphofructokinase',
    'committed step',
    'Pyruvate dehydrogenase',
    'pyruvate',
    'citric acid cycle',
    'acetyl-CoA',
    'ATP synthase',
    'proton flow',
    'ATP synthesis',
  ],
  thermodynamics: [
    'standard enthalpy of formation',
    'internal energy',
    'heat added',
    'work done',
    'accessible microstates',
    'spontaneous process',
    'Gibbs free energy change',
  ],
  optics: [
    'converging lens',
    'parallel rays',
    'focal point',
    'refractive index',
    'wavelength',
    'Total internal reflection',
    'critical angle',
    'focal length',
    'optical bench',
  ],
  kinetics: [
    'rate constant',
    'temperature',
    'catalyst',
    'activation energy',
    'enzyme-substrate complex',
    'transition state',
    'free energy',
  ],
  'sparse prose': ['sample', 'product', 'mixture'],
  'front matter and math': [
    'competitive inhibitor',
    'active site',
    'Michaelis constant',
    'substrate affinity',
    'rate equation',
  ],
  'long chains': [
    'free energy change',
    'standard conditions',
    'concentration gradient',
    'proton motive force',
    'ATP synthesis',
  ],
  'mixed clauses': [
    'Hexokinase',
    'phosphofructokinase',
    'glycolysis',
    'protein',
    'ATP',
    'conformation',
    'peptide',
    'transferase',
    'symporter',
    'lactose',
    'gradient',
  ],
};

const FORBIDDEN_SPANS: Record<string, string[]> = {
  'cell-biology-notes.md': ['Golgi', 'apparatus', 'sodium', 'potassium', 'pumps', 'membrane'],
  'thermodynamics-study-guide.md': [
    'part',
    'universe',
    'heat',
    'content',
    'Gibbs',
    'change',
    'internal',
    'microstates',
  ],
  'battery 1': ['chaperone recognizes', 'unfolded'],
  'battery 2': ['enzyme hydrolyzes', 'hydrolyzes glycosidic'],
  'battery 3': ['gradient dissipated'],
  'battery 4': ['membrane depolarize', 'depolarize after'],
  'battery 5': ['Incubate lysate', 'lysate with protease'],
  'battery 6': ['cell breaks', 'breaks down'],
  'battery 7': ['effectors modulate', 'modulate enzyme'],
  'battery 8': ['pump cotranslocates', 'cotranslocates sodium'],
  'battery 9': ['citrullinates histone', 'histone'],
  'battery 10': ['sensor activates', 'activates kinase'],
  'battery 11': ['dependent glucose', 'glucose', 'dependent', 'sodium dependent glucose', 'transporters'],
  'battery 12': ['dependent glutamate', 'glutamate', 'dependent', 'sodium dependent glutamate', 'transporters'],
  'cell signaling': ['activate adenylyl', 'phosphorylates the cytoplasmic', 'pumps restore'],
  'gene expression': ['polymerase synthesizes', 'citrullinates histone', 'factors recognize'],
  metabolism: ['dehydrogenase decarboxylates', 'synthase couples', 'kinase phosphorylates'],
  thermodynamics: ['energy equals', 'heat added minus', 'process has'],
  optics: ['lens focuses', 'reflection occurs', 'Measure focal'],
  kinetics: ['complex forms', 'state has', 'catalyst lowers'],
  'sparse prose': ['sample incubated', 'reaction proceed', 'product precipitates'],
  'front matter and math': ['inhibitor binds', 'constant measures', 'equation is'],
  'long chains': ['change of the reaction', 'gradient across', 'force powers'],
  'mixed clauses': [
    'Hexokinase and phosphofructokinase regulate',
    'protein that binds',
    'peptide was acetylated',
    'symporter takes up',
  ],
};

const VERB_FORMS = new Set(
  (
    'recognizes resides hydrolyzes dissipated depolarize incubate breaks modulate cotranslocates ' +
    'citrullinates activates acetylated regulate consume imports Record stores co-precipitates ' +
    'self-associates takes restore is was were are does do did autophosphorylate dephosphorylate ' +
    'transaminate decarboxylate phosphorylates catalyzes decarboxylates oxidizes couples synthesizes ' +
    'recognize loops transcribes focuses depends occurs Measure increases lowers forms has binds ' +
    'raises activate drives powers changes proceeds precipitates incubated contains include moves ' +
    'uses splits enters carries produces assembles packages supports'
  ).split(/\s+/),
);

const BARE_ADJECTIVES = new Set(
  (
    'high low net total standard constant ideal spontaneous fatty polar semipermeable red pure ' +
    'common noble positive negative large small free open rigid moist dry cold hot warm new old ' +
    'main final active passive tight broad narrow whole half full empty dense dilute weak strong ' +
    'dark light nuclear linear cellular molecular solar similar particular internal external ' +
    'potential epithelial ribosomal general local thermal horizontal natural initial spatial ' +
    'converging parallel focal refractive critical optical competitive white cytoplasmic resting ' +
    'regulatory committed accessible higher'
  ).split(/\s+/),
);

function wordsOf(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+(?:['’ʼ-][\p{L}\p{N}]+)*/gu) ?? [];
}

function containsVerbForm(text: string): boolean {
  return wordsOf(text).some((word) => {
    if (VERB_FORMS.has(word)) return true;
    return word.length > 4 && /(?:ing|ed)$/u.test(word);
  });
}

function isBareModifier(text: string): boolean {
  const words = wordsOf(text);
  return words.length === 1 && (BARE_ADJECTIVES.has(words[0] as string) || words[0]?.includes('-'));
}

function normalizeSpan(text: string): string {
  return text.trim().replace(/\s+/gu, ' ').toLowerCase();
}

function isProperSubspanAtOccurrence(
  source: string,
  range: { start: number; end: number },
  term: string,
): boolean {
  const sourceLower = source.toLowerCase();
  const termLower = term.toLowerCase();
  let from = 0;
  while (from <= sourceLower.length - termLower.length) {
    const start = sourceLower.indexOf(termLower, from);
    if (start < 0) break;
    const end = start + term.length;
    const inside = range.start >= start && range.end <= end;
    const equal = range.start === start && range.end === end;
    if (inside && !equal) return true;
    from = start + 1;
  }
  return false;
}

function assertNoVisibleAnswer(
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

describe('term shadow invariants', () => {
  it('never emits a clause, bare modifier, or proper term subspan on the invariant corpus', () => {
    const corpus = [
      ...GUIDE_NAMES.map((name) => [
        name,
        readFileSync(new URL(`../../examples/${name}`, import.meta.url), 'utf8'),
      ] as const),
      ...ACCEPTANCE_BATTERY.map((source, index) => [`battery ${index + 1}`, source] as const),
      ...FRESH_NOTES,
    ];

    let labeledTerms = 0;
    for (const [name, source] of corpus) {
      const parsed = parseMarkdownDocument(source);
      const expected = EXPECTED_TERMS[name] ?? [];
      const forbidden = FORBIDDEN_SPANS[name] ?? [];
      expect(expected.length, `${name}: no hand-authored expected terms`).toBeGreaterThan(0);
      expect(forbidden.length, `${name}: no hand-authored forbidden spans`).toBeGreaterThan(0);
      for (const term of expected) {
        expect(
          normalizeSpan(source).includes(normalizeSpan(term)),
          `${name}: expected term ${JSON.stringify(term)} is not in the source`,
        ).toBe(true);
      }
      labeledTerms += expected.length;

      for (const difficulty of [45, 70, 85]) {
        const generated = generateCloze({ sourceMarkdown: source, difficulty });
        const byId = new Map(
          generated.blanks.map((blank) => [
            blank.blankId,
            source.slice(blank.range.start, blank.range.end),
          ]),
        );
        const reconstructed = generated.clozeMarkdown.replace(/⟦(BL\d{6})⟧/g, (_, id: string) =>
          byId.get(id) ?? `⟦${id}⟧`,
        );
        expect(reconstructed, `${name} @${difficulty}: source changed`).toBe(source);
        assertNoVisibleAnswer(source, generated.blanks);

        const illustrative = parsed.illustrativeSpans;
        for (const blank of generated.blanks) {
          const text = source.slice(blank.range.start, blank.range.end);
          const label = `${name} @${difficulty}: ${text}`;
          expect(containsVerbForm(text), `${label} contains a verb form`).toBe(false);
          expect(isBareModifier(text), `${label} is a bare modifier`).toBe(false);

          expect(
            expected.filter((term) => isProperSubspanAtOccurrence(source, blank.range, term)),
            `${label} is a proper subspan of a hand-authored term`,
          ).toEqual([]);
          expect(forbidden.map(normalizeSpan), `${label} is a forbidden span`).not.toContain(
            normalizeSpan(text),
          );

          expect(
            illustrative.some(
              (span) => blank.range.start < span.range.end && span.range.start < blank.range.end,
            ),
            `${label} overlaps an illustrative example`,
          ).toBe(false);
        }
      }
    }

    // Keeps the corpus honest: this invariant is meant to cover the guides,
    // the acceptance battery, and a meaningful set of fresh notes.
    expect(corpus.length).toBeGreaterThanOrEqual(20);
    expect(labeledTerms).toBeGreaterThanOrEqual(100);
    console.info(
      `term invariant corpus: ${corpus.length} sources, ${labeledTerms} hand-authored term labels`,
    );
  });

  it('proves noun+noun compounds and shadows every half', () => {
    const cases = [
      ['The writer leaves a histone mark that recruits repair factors.', 'histone mark'],
      ['The sodium pump exports three sodium ions.', 'sodium pump'],
      ['Cells respond to heat shock by making chaperones.', 'heat shock'],
      ['The dehydrogenase activity increases during exercise.', 'dehydrogenase activity'],
      ['The GLUT4 transporter imports glucose.', 'GLUT4 transporter'],
      ['The cofactor NAD+ accepts electrons.', 'cofactor NAD+'],
    ] as const;

    for (const [source, term] of cases) {
      for (const difficulty of [45, 70, 85]) {
        const generated = generateCloze({ sourceMarkdown: source, difficulty });
        const texts = generated.blanks.map((blank) =>
          source.slice(blank.range.start, blank.range.end),
        );
        expect(texts, `${source} @${difficulty}: full compound`).toContain(term);
        for (const half of term.split(/\s+/u)) {
          expect(texts, `${source} @${difficulty}: fragment ${half}`).not.toContain(half);
        }
      }
    }

    for (const difficulty of [45, 70, 85]) {
      const source = 'The sodium pump exports three sodium ions.';
      const texts = generateCloze({ sourceMarkdown: source, difficulty }).blanks.map((blank) =>
        source.slice(blank.range.start, blank.range.end),
      );
      // `sodium ions` has a plural head and no determiner or provably
      // adjectival modifier, so the v15 disambiguation rule makes it
      // ineligible. It must not be proven and no half may leak.
      expect(
        collectProvenTermRanges(parseMarkdownDocument(source)).map((range) =>
          source.slice(range.start, range.end),
        ),
        `sodium ions ambiguity @${difficulty}`,
      ).not.toContain('sodium ions');
      expect(texts, `three sodium @${difficulty}`).not.toContain('three sodium');
      expect(texts, `sodium fragment @${difficulty}`).not.toContain('sodium');
      expect(texts, `ions fragment @${difficulty}`).not.toContain('ions');
    }

    for (const difficulty of [45, 70, 85]) {
      const source = 'Sodium ions flow inward through channels.';
      const texts = generateCloze({ sourceMarkdown: source, difficulty }).blanks.map((blank) =>
        source.slice(blank.range.start, blank.range.end),
      );
      // Same ambiguity at a sentence start: no determiner proves the plural
      // head nominal, so neither `Sodium ions` nor either half may be blanked.
      expect(texts, `sodium ions subject @${difficulty}`).not.toContain('Sodium ions');
      expect(texts, `sodium subject @${difficulty}`).not.toContain('Sodium');
      // `flow inward` is a base predicate plus adverb, never a term.
      expect(texts, `flow inward @${difficulty}`).not.toContain('flow inward');
      expect(texts, `flow @${difficulty}`).not.toContain('flow');
    }

    for (const difficulty of [45, 70, 85]) {
      const source = 'The pump exports sodium ions.';
      const texts = generateCloze({ sourceMarkdown: source, difficulty }).blanks.map((blank) =>
        source.slice(blank.range.start, blank.range.end),
      );
      // `sodium ions` is a plural-head compound without a determiner or a
      // provably adjectival modifier, so the v15 disambiguation rule makes it
      // ineligible; neither half may be blanked instead.
      expect(texts, `exports object @${difficulty}`).not.toContain('sodium ions');
      expect(texts, `exports object fragment @${difficulty}`).not.toContain('sodium');
      expect(texts, `exports object fragment @${difficulty}`).not.toContain('ions');
    }

    for (const difficulty of [45, 70, 85]) {
      const source = 'The protein kinases phosphorylate substrates.';
      const texts = generateCloze({ sourceMarkdown: source, difficulty }).blanks.map((blank) =>
        source.slice(blank.range.start, blank.range.end),
      );
      // `protein kinases` is determiner-led and followed by its base predicate,
      // so the complete compound is proven nominal and may be blanked whole.
      // The safety property is that neither half replaces it.
      expect(texts, `plural subject compound half @${difficulty}`).not.toContain('protein');
      expect(texts, `plural subject compound half @${difficulty}`).not.toContain('kinases');
      expect(texts, `plural subject predicate @${difficulty}`).not.toContain('phosphorylate');
      expect(texts, `plural subject clause @${difficulty}`).not.toContain(
        'kinases phosphorylate',
      );
    }

    for (const difficulty of [70, 85]) {
      const source = 'Rubisco fixes carbon dioxide.';
      const texts = generateCloze({ sourceMarkdown: source, difficulty }).blanks.map((blank) =>
        source.slice(blank.range.start, blank.range.end),
      );
      expect(texts, `object compound @${difficulty}`).toContain('carbon dioxide');
      expect(texts, `object fragment @${difficulty}`).not.toContain('carbon');
      expect(texts, `object fragment @${difficulty}`).not.toContain('dioxide');
    }

    for (const difficulty of [45, 70, 85]) {
      const source = 'ATP is the energy currency of the cell.';
      expect(
        collectProvenTermRanges(parseMarkdownDocument(source)).map((range) =>
          source.slice(range.start, range.end),
        ),
        `energy currency proof @${difficulty}`,
      ).toContain('energy currency');
      const texts = generateCloze({ sourceMarkdown: source, difficulty }).blanks.map((blank) =>
        source.slice(blank.range.start, blank.range.end),
      );
      expect(texts, `energy @${difficulty}`).not.toContain('energy');
      expect(texts, `currency @${difficulty}`).not.toContain('currency');
    }
    const fullEnergy = 'ATP is the energy currency of the cell.';
    const selectedEnergy = generateCloze({ sourceMarkdown: fullEnergy, difficulty: 85 }).blanks.map(
      (blank) => fullEnergy.slice(blank.range.start, blank.range.end),
    );
    expect(selectedEnergy).toContain('energy currency');

    const pumps = 'Sodium-potassium pumps and calcium pumps restore ion gradients.';
    for (const difficulty of [45, 70, 85]) {
      const texts = generateCloze({ sourceMarkdown: pumps, difficulty }).blanks.map((blank) =>
        pumps.slice(blank.range.start, blank.range.end),
      );
      expect(texts, `restore clause @${difficulty}`).not.toContain('restore ion');
    }
  });

  it('keeps symbols, primes, and charges attached to the answer', () => {
    const sources = [
      'The methyltransferase citrullinates histone H3.',
      'Potassium K+ and calcium Ca2+ enter the cell.',
      'The cofactor NAD+ accepts electrons.',
      'O2 is the terminal electron acceptor.',
      'The sodium pump exports K+ and imports Na+.',
    ];

    for (const source of sources) {
      for (const difficulty of [45, 70, 85]) {
        const generated = generateCloze({ sourceMarkdown: source, difficulty });
        const texts = generated.blanks.map((blank) =>
          source.slice(blank.range.start, blank.range.end),
        );
        for (const bare of ['NAD', 'K', 'Na', 'Ca', 'Ca2', 'H']) {
          expect(texts, `${source} @${difficulty}: bare ${bare}`).not.toContain(bare);
        }
        for (const charged of texts) {
          if (/^(?:NAD|K|Na|Ca2?)\+$/u.test(charged)) {
            expect(source, `${source} @${difficulty}: charge not attached`).toContain(charged);
          }
        }
      }
    }
  });

  it('keeps atomic and tail shadows through exclude, include, and backfill', () => {
    const h3Source = 'The methyltransferase citrullinates histone H3.';
    for (const difficulty of [45, 70, 85]) {
      const blankTexts = (result: ReturnType<typeof generateCloze>) =>
        result.blanks.map((blank) => h3Source.slice(blank.range.start, blank.range.end));

      const base = blankTexts(generateCloze({ sourceMarkdown: h3Source, difficulty }));
      expect(base, `h3 base @${difficulty}`).toContain('histone H3');
      expect(base, `h3 base @${difficulty}`).not.toContain('H3');

      const excluded = blankTexts(
        generateCloze({
          sourceMarkdown: h3Source,
          difficulty,
          overrides: { exclude: [{ text: 'histone H3' }] },
        }),
      );
      expect(excluded, `h3 exclude @${difficulty}`).not.toContain('H3');

      const includedFragment = generateCloze({
        sourceMarkdown: h3Source,
        difficulty,
        overrides: { include: [{ text: 'H3' }] },
      });
      expect(blankTexts(includedFragment), `h3 include @${difficulty}`).not.toContain('H3');
      expect(
        includedFragment.warnings.some((warning) => warning.code === 'MANUAL_OVERRIDE_REJECTED'),
        `h3 include warning @${difficulty}`,
      ).toBe(true);

      const includedFull = blankTexts(
        generateCloze({
          sourceMarkdown: h3Source,
          difficulty,
          overrides: { include: [{ text: 'histone H3' }] },
        }),
      );
      expect(includedFull, `h3 include full @${difficulty}`).toContain('histone H3');
      expect(includedFull, `h3 include full @${difficulty}`).not.toContain('H3');

      const backfilled = blankTexts(
        generateCloze({
          sourceMarkdown: h3Source,
          difficulty,
          options: { targetBlankCount: 5 },
        }),
      );
      expect(backfilled, `h3 backfill @${difficulty}`).not.toContain('H3');
    }

    const aerobicSource = 'The mitochondrion is the site of aerobic respiration.';
    const full = generateCloze({ sourceMarkdown: aerobicSource, difficulty: 85 });
    const fullTexts = full.blanks.map((blank) =>
      aerobicSource.slice(blank.range.start, blank.range.end),
    );
    expect(fullTexts).toContain('site of aerobic respiration');
    expect(fullTexts).not.toContain('aerobic respiration');

    const excludedTail = generateCloze({
      sourceMarkdown: aerobicSource,
      difficulty: 85,
      overrides: { exclude: [{ text: 'site of aerobic respiration' }] },
    });
    expect(
      excludedTail.blanks.map((blank) =>
        aerobicSource.slice(blank.range.start, blank.range.end),
      ),
    ).not.toContain('aerobic respiration');

    const includedTail = generateCloze({
      sourceMarkdown: aerobicSource,
      difficulty: 85,
      overrides: { include: [{ text: 'aerobic respiration' }] },
    });
    expect(
      includedTail.blanks.map((blank) =>
        aerobicSource.slice(blank.range.start, blank.range.end),
      ),
    ).not.toContain('aerobic respiration');
    expect(
      includedTail.warnings.some((warning) => warning.code === 'MANUAL_OVERRIDE_REJECTED'),
    ).toBe(true);
  });
});
