import { describe, expect, it } from 'vitest';
import type { StudyCard } from '../../src/core/facts';
import { cardsInSection, checkRecall, recallSections, typedMatches, typingText } from '../../src/core/recall';

const card = (id: string, term: string): StudyCard => ({ id, kind: 'definition', term, definition: 'x', context: 'x', line: 1 });
const CARDS = [
  card('a', 'Mitochondria'),
  card('b', '**Oxidative phosphorylation**'),
  card('c', 'Enzyme'),
  card('d', 'Adenosine triphosphate (ATP)'),
  card('e', 'Glycolysis / glucose splitting'),
  card('f', 'Endoplasmic reticulum')
];

describe('free recall check', () => {
  it('finds terms anywhere in the text, ignoring case, punctuation and Markdown', () => {
    const r = checkRecall(CARDS, 'The MITOCHONDRIA make energy, mostly via oxidative-phosphorylation.');
    expect(r.recalled).toEqual(['a', 'b']);
    expect(r.missed).toEqual(['c', 'd', 'e', 'f']);
  });

  it('accepts plurals, a parenthetical abbreviation and either side of a slash', () => {
    expect(checkRecall(CARDS, 'enzymes speed things up').recalled).toEqual(['c']);
    expect(checkRecall(CARDS, 'ATP is the energy currency').recalled).toEqual(['d']);
    expect(checkRecall(CARDS, 'adenosine triphosphate').recalled).toEqual(['d']);
    expect(checkRecall(CARDS, 'glucose splitting happens first').recalled).toEqual(['e']);
  });

  it('does not split hyphenated or-compounds, and accepts element symbol aliases', () => {
    const cards = [card('fight', 'Fight-or-flight response'), card('all', 'All-or-none law')];
    expect(checkRecall(cards, 'I fight all day').recalled).toEqual([]);
    expect(checkRecall(cards, 'the fight-or-flight response kicks in').recalled).toEqual(['fight']);
    expect(checkRecall([card('na', 'Na / sodium')], 'sodium ions').recalled).toEqual(['na']);
  });

  it('requires a full slash expression but accepts named alternatives', () => {
    for (const [term, fragment, whole] of [
      ['1 / 2', '1', '1/2'],
      ['3/4', '3', '3/4'],
      ['m / s', 'm', 'm/s'],
      ['mass / volume', 'mass', 'mass/volume'],
      ['distance / time', 'time', 'distance/time'],
      ['$x / y$', 'x', 'x/y'],
    ] as const) {
      expect(checkRecall([card('formula', term)], fragment).recalled, term).toEqual([]);
      expect(checkRecall([card('formula', term)], whole).recalled, term).toEqual(['formula']);
    }
    expect(checkRecall([card('formula', '1 / 2')], '1 2 and 11/2 and 1/20 and 0.1/2 and 1/2.5 and -1/2').recalled).toEqual([]);
    expect(checkRecall([card('formula', '1 / 2')], 'The coefficient is 1/2.').recalled).toEqual(['formula']);
    expect(checkRecall([card('formula', '1 / 2')], 'The coefficient is (1/2).').recalled).toEqual(['formula']);
    expect(checkRecall([card('formula', '$\\frac{1}{2}$')], '1/2').recalled).toEqual(['formula']);
    for (const [term, synonym] of [
      ['NAD+ / NADH', 'NADH'],
      ['ATP/adenosine triphosphate', 'ATP'],
      ['H₂O / water', 'water'],
      ['**Glycolysis / glucose splitting**', 'glucose splitting'],
      ['cat or feline', 'feline']
    ] as const) {
      expect(checkRecall([card('name', term)], synonym).recalled).toEqual(['name']);
    }
  });

  it('finds common irregular plurals (gasses for gas, analyses for analysis)', () => {
    const cards = [card('gas-card', 'gas'), card('analysis-card', 'analysis')];
    expect(checkRecall(cards, 'Gasses and analyses everywhere.').recalled).toEqual(['gas-card', 'analysis-card']);
    expect(checkRecall(cards, 'gases everywhere').recalled).toEqual(['gas-card']);
    expect(checkRecall([card('class-card', 'class')], 'classes everywhere').recalled).toEqual(['class-card']);
  });

  it('forgives one slip in a long word, but not in short ones', () => {
    expect(checkRecall(CARDS, 'endoplasmic reticulim').recalled).toEqual(['f']);
    expect(checkRecall([card('g', 'Lipid')], 'lipod').recalled).toEqual([]);
  });

  it('needs the whole term, in order, and word boundaries', () => {
    expect(checkRecall(CARDS, 'phosphorylation that is oxidative').recalled).toEqual([]);
    expect(checkRecall([card('h', 'ion')], 'mitochondrion').recalled).toEqual([]);
  });

  it('treats a possessive as part of the word, not a word of its own', () => {
    expect(checkRecall([card('x', "Baker's yeast")], 'baker yeast rises').recalled).toEqual(['x']);
    expect(checkRecall([card('x', "Baker's yeast")], 'bakers yeast').recalled).toEqual(['x']);
    expect(checkRecall([card('x', "O'Brien")], 'obrien').recalled).toEqual(['x']);
  });

  it('finds accented terms typed without the accent a keyboard lacks', () => {
    expect(checkRecall([card('x', 'Café culture')], 'cafe culture').recalled).toEqual(['x']);
    expect(checkRecall([card('x', 'Résumé')], 'my resume').recalled).toEqual(['x']);
  });

  it('matches an image-occlusion card by its label, not the hidden-image markdown', () => {
    const occ: StudyCard = {
      id: 'occ',
      kind: 'definition',
      term: '![Hidden label](media:abc123xy#0.1,0.2,0.3,0.4)',
      definition: 'mitochondria',
      context: '',
      line: 1
    };
    expect(checkRecall([occ], 'The mitochondria makes most ATP.').recalled).toEqual(['occ']);
    expect(checkRecall([occ], 'hidden label').recalled).toEqual([]);
  });

  it('recalls nothing from empty text and is deterministic', () => {
    expect(checkRecall(CARDS, '   ')).toEqual({ recalled: [], missed: ['a', 'b', 'c', 'd', 'e', 'f'] });
    const text = 'Enzymes and mitochondria';
    expect(checkRecall(CARDS, text)).toEqual(checkRecall(CARDS, text));
  });
});

describe('recall sections', () => {
  const NOTES = ['# Biology', '', 'Intro line.', '', '## Cells', 'A', '```', '## not a heading', '```', '## Energy $E=mc^2$', 'B', 'C'].join('\n');

  it('splits at the level that repeats, keeps lead text, and skips code fences', () => {
    const parts = recallSections(NOTES);
    expect(parts.map((p) => [p.title, p.startLine, p.endLine])).toEqual([
      ['Biology', 1, 4],
      ['Cells', 5, 9],
      ['Energy $E=mc^2$', 10, 12]
    ]);
    expect(parts[1]!.markdown).toBe('## Cells\nA\n```\n## not a heading\n```');
  });

  it('recalls notes whole when there are not two parts, and drops a bare title', () => {
    expect(recallSections('# Only\n\ntext')).toEqual([]);
    expect(recallSections('# T\n## A\nx\n## B\ny').map((p) => p.title)).toEqual(['A', 'B']);
    expect(recallSections('---\ntitle: x\n---\n## A\nx\n## B\ny').map((p) => p.startLine)).toEqual([4, 6]);
  });

  it('keeps a four-backtick fence open past a three-backtick line inside it', () => {
    const md = ['# T', '## A', '````', '```md', '## not a heading', '```', '````', '## B', 'x', '## C', 'y'].join('\n');
    expect(recallSections(md).map((p) => p.title)).toEqual(['A', 'B', 'C']);
  });

  it('picks the cards whose line falls in a part; added cards stay in the whole notes', () => {
    const cards = [{ line: 6 }, { line: 11 }, { line: 0 }];
    const [, cells] = recallSections(NOTES);
    expect(cardsInSection(cards, cells!)).toEqual([{ line: 6 }]);
    expect(cardsInSection(cards, null)).toHaveLength(3);
  });
});

describe('typing it out', () => {
  it('turns Markdown into the plain lines a learner types', () => {
    const md = [
      '---',
      'title: Cells',
      '---',
      '# 1. Cells',
      '',
      '- **Mitochondria** make *ATP* — the cell’s “energy”.',
      '- [x] See [the diagram](https://example.com) and `code_name`.',
      '> Quoted $E = mc^2$ line',
      '',
      '| a | b |',
      '|---|---|',
      '```py',
      'def f(x):',
      '    return x',
      '```',
      '***',
      'snake_case stays…'
    ].join('\n');
    expect(typingText(md).split('\n')).toEqual([
      '1. Cells',
      'Mitochondria make ATP - the cell\'s "energy".',
      'See the diagram and code_name.',
      'Quoted E = mc^2 line',
      '| a | b |',
      'def f(x):',
      '    return x',
      'snake_case stays...'
    ]);
  });

  it('types math as it reads, not as TeX', () => {
    const md = [
      'Why $\\text{ATP}$ and $\\text{NAD}^+$ differ from $\\text{NADPH}$; $\\text{Fe}^{3+}$ is ferric.',
      '$6CO_2 + 6H_2O \\to C_6H_{12}O_6$ at $\\frac{\\text{mol}}{L}$, $x^{n+1}$ and $\\Delta G \\leq 0$.',
      'It costs \\$5.',
      '$$',
      'E = mc^2 \\times \\left( 1 \\right)',
      '$$'
    ].join('\n');
    expect(typingText(md).split('\n')).toEqual([
      'Why ATP and NAD+ differ from NADPH; Fe3+ is ferric.',
      '6CO2 + 6H2O → C6H12O6 at mol/L, x^(n+1) and ΔG ≤ 0.',
      'It costs $5.',
      'E = mc^2 × ( 1 )'
    ]);
  });

  it('keeps code verbatim past a shorter fence line inside a longer fence', () => {
    const md = ['````', '```', '**not bold**', '```', '````'].join('\n');
    expect(typingText(md)).toBe('**not bold**');
  });

  it('composes decomposed accents so an IME can type the line', () => {
    // Notes saved decomposed (e + combining acute) type as one composed
    // character (é), which is what a keyboard produces; otherwise the
    // learner's keystroke never matches the decomposed target.
    expect(typingText('Le café fermé.')).toBe('Le café fermé.');
    expect([...typingText('café')]).toHaveLength(4);
  });

  it('is deterministic', () => {
    const md = '## A\n\n**B** is _c_.';
    expect(typingText(md)).toBe(typingText(md));
    expect(typingText(md)).toBe('A\nB is c.');
  });

  it('matches typed keys: exact for keyboard characters, Enter or space at a line end, any key for symbols', () => {
    expect(typedMatches('a', 'a')).toBe(true);
    expect(typedMatches('a', 'A')).toBe(false);
    expect(typedMatches('\n', '\n')).toBe(true);
    expect(typedMatches('\n', ' ')).toBe(true);
    expect(typedMatches('\n', 'x')).toBe(false);
    expect(typedMatches('π', 'p')).toBe(true);
    expect(typedMatches('→', '\n')).toBe(false);
  });
});

