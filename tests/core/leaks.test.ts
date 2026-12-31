import { describe, expect, it } from 'vitest';
import { generateCloze } from '../../src/core/generate.js';
import { createAnswerVisibility, promptStatesAnswer } from '../../src/core/leaks.js';
import { SAMPLE_MARKDOWN } from '../../src/client/sample.js';

function entry(source: string, surface: string, occurrence = 0) {
  let from = 0;
  let start = -1;
  for (let i = 0; i <= occurrence; i += 1) {
    start = source.indexOf(surface, from);
    if (start < 0) throw new Error(`missing ${surface}`);
    from = start + surface.length;
  }
  return {
    key: surface.toLowerCase(),
    surface,
    range: { start, end: start + surface.length },
  };
}

function leaks(source: string, surface: string, occurrence = 0): boolean {
  const visibility = createAnswerVisibility(source);
  return visibility.leakedKeys([entry(source, surface, occurrence)]).size > 0;
}

describe('answer visibility', () => {
  it('sees every spelling of a formula as the same answer (#639)', () => {
    for (const [asked, others] of [
      ['CO2', ['CO₂', '$CO_2$', '$CO_{2}$', '$\\mathrm{CO}_2$', '$\\mathrm{CO}_{2}$']],
      ['CO₂', ['CO2', '$CO_2$']],
      ['$CO_2$', ['CO2', 'CO₂']],
      ['$C_6H_{12}O_6$', ['C6H12O6', 'C₆H₁₂O₆', '$C_{6}H_{12}O_{6}$']],
      ['C6H12O6', ['$C_6H_{12}O_6$']],
      ['$\\mathrm{CO_2}$', ['CO2']],
      ['Ca(OH)2', ['Ca(OH)₂']]
    ] as const) {
      for (const other of others) expect(leaks(`The gas is ${asked}. Plants use ${other} too.`, asked), `${asked} and ${other}`).toBe(true);
    }
    expect(promptStatesAnswer('the chemical formula $H_2O$ for water', 'H2O')).toBe(true);
  });

  it('keeps different formulas and names apart', () => {
    for (const [asked, other] of [['CO2', 'CO₂₂'], ['CO2', 'CO'], ['H2', 'H₂O'], ['SO4', 'SO₄²⁻'], ['var1', 'var_1'], ['x1', '$x_{12}$']] as const)
      expect(leaks(`The gas is ${asked}. Plants use ${other} too.`, asked), `${asked} and ${other}`).toBe(false);
  });

  it('never blanks CO2 while CO₂ is on the page', () => {
    const notes = '# Respiration\n\nCells release carbon dioxide during respiration. The waste gas is **CO2**. Plants absorb CO₂ from the air through their stomata.\n\nThe energy currency of the cell is **ATP**.\n';
    const answers = generateCloze({ sourceMarkdown: notes, difficulty: 45 }).blanks.map((blank) => notes.slice(blank.range.start, blank.range.end));
    expect(answers).toContain('ATP');
    expect(answers).not.toContain('CO2');
  });

  it('treats a heading occurrence as visible when only the body is blanked', () => {
    const source = '## Entropy\n\nEntropy is a state function.';
    const visibility = createAnswerVisibility(source);
    const blank = entry(source, 'Entropy', 1);

    expect(visibility.leakedKeys([blank])).toEqual(new Set(['entropy']));
  });

  it('accepts an answer only when every occurrence is blanked', () => {
    const source = 'cell grows and cell divides';
    const visibility = createAnswerVisibility(source);
    const first = entry(source, 'cell', 0);
    const second = entry(source, 'cell', 1);

    expect(visibility.leakedKeys([first])).toEqual(new Set(['cell']));
    expect(visibility.leakedKeys([first, second])).toEqual(new Set());
  });

  it('respects word boundaries', () => {
    const source = 'The ecosystem is stable.';
    const visibility = createAnswerVisibility(source);
    const ecosystem = entry(source, 'ecosystem');
    const system = {
      key: 'system',
      surface: 'system',
      range: ecosystem.range,
    };

    expect(visibility.leakedKeys([system])).toEqual(new Set());
    expect(visibility.leakedKeys([ecosystem])).toEqual(new Set());
  });

  it('treats line-wrapped and multi-space duplicates as visible', () => {
    const source =
      'Gibbs free energy is useful.\n\nA Gibbs\nfree  energy value remains.';
    const visibility = createAnswerVisibility(source);
    const firstSurface = 'Gibbs free energy';
    const first = {
      key: 'gibbs free energy',
      surface: firstSurface,
      range: { start: 0, end: firstSurface.length },
    };
    const secondStart = source.indexOf('Gibbs\nfree  energy');
    const second = {
      key: 'gibbs free energy',
      surface: source.slice(secondStart, secondStart + 'Gibbs\nfree  energy'.length),
      range: { start: secondStart, end: secondStart + 'Gibbs\nfree  energy'.length },
    };

    expect(visibility.leakedKeys([first])).toEqual(new Set(['gibbs free energy']));
    expect(visibility.leakedKeys([first, second])).toEqual(new Set());
  });

  it('does not join a phrase across a blank-line paragraph break', () => {
    const source = 'Gibbs free energy is useful.\n\nA Gibbs\n\nfree energy value remains.';
    const visibility = createAnswerVisibility(source);
    const surface = 'Gibbs free energy';

    expect(
      visibility.leakedKeys([
        { key: 'gibbs free energy', surface, range: { start: 0, end: surface.length } },
      ]),
    ).toEqual(new Set());
  });

  it('does not let math delimiters hide a visible symbol', () => {
    const source = 'Symbol $H$ appears here, and so does $\\Delta H$.';
    const visibility = createAnswerVisibility(source);
    const h = entry(source, '$H$');

    expect(visibility.leakedKeys([h])).toEqual(new Set(['$h$']));
  });

  it('sees a multiword answer split by inline Markdown or a nonbreaking space', () => {
    for (const prompt of [
      'The **cell** membrane controls entry.',
      'The cell **membrane** controls entry.',
      'The **cell** *membrane* controls entry.',
      'The `cell` membrane controls entry.',
      'The cell&nbsp;membrane controls entry.',
      'The **cell** **membrane** controls entry.'
    ]) {
      expect(promptStatesAnswer(prompt, 'cell membrane'), prompt).toBe(true);
    }
    expect(promptStatesAnswer('The cell\n\n membrane controls entry.', 'cell membrane')).toBe(false);
    expect(promptStatesAnswer('The cell is a membrane.', 'cell membrane')).toBe(false);
  });

  it('sees a multiword answer through partial emphasis, links, tags and marked answers', () => {
    expect(promptStatesAnswer('The cell membrane controls entry.', '**cell membrane**')).toBe(true);
    expect(promptStatesAnswer('The **cel**l membrane controls entry.', 'cell membrane')).toBe(true);
    expect(promptStatesAnswer('The [cell](https://example.com/a_(b)) membrane controls entry.', 'cell membrane')).toBe(true);
    expect(promptStatesAnswer('The <b>cell</b> membrane controls entry.', 'cell membrane')).toBe(true);
    expect(promptStatesAnswer('The cell&#160;membrane controls entry.', 'cell membrane')).toBe(true);
    expect(promptStatesAnswer('The `cell` membrane controls entry.', '**cell membrane**')).toBe(true);
    expect(promptStatesAnswer('The cell controls entry.', '**cell**')).toBe(true);
    expect(promptStatesAnswer('The var_1 value matters.', 'var1')).toBe(false);
  });

  it('keeps code, math and lone marks as part of the answer', () => {
    for (const [prompt, answer] of [
      ['Which keyword is used to test identity?', '`is`'],
      ['Historical shell substitution syntax for the date command?', '`` `date` ``'],
      ['A search algorithm guided by a heuristic', 'A* search'],
      ['Multiply 2 3', '2 * 3'],
      ['An element that holds a paragraph', '<p> element'],
      ['A list of strings', 'List<String>'],
    ] as const) {
      expect(promptStatesAnswer(prompt, answer), answer).toBe(false);
    }
  });

  it('still sees a phrase as written beside a tag or a footnote', () => {
    for (const prompt of ['cell membrane<br>nucleus', 'The cell membrane[1] controls entry', 'cell membrane<sup>a</sup>']) {
      expect(promptStatesAnswer(prompt, 'cell membrane'), prompt).toBe(true);
    }
  });

  it('does not blank a phrase split by Markdown in another heading', () => {
    const markdown = '## The **cell** membrane\n\nThe cell membrane controls what enters and leaves the cell.';
    const answers = generateCloze({ sourceMarkdown: markdown, difficulty: 50 }).blanks.map((blank) =>
      markdown.slice(blank.range.start, blank.range.end),
    );
    expect(answers).not.toContain('cell membrane');
  });

  it('keeps a symbol-only answer visible', () => {
    const source = 'The operator + appears twice: + here.';
    const visibility = createAnswerVisibility(source);
    const plus = entry(source, '+');

    expect(visibility.leakedKeys([plus])).toEqual(new Set(['+']));
  });

  describe('inflectional variants', () => {
    const mustPrune: Array<[string, string]> = [
      ['enzyme', 'The enzyme is stable. Enzymes are reusable.'],
      ['Enzymes', 'Enzymes are stable. An enzyme is reusable.'],
      ['enzyme', "The enzyme is stable. The enzyme’s shape matters."],
      ['cell', 'The cell divides. Cells grow.'],
      ['cell', "The cell divides. The cell's membrane is selective."],
      ['stomach', 'The stomach digests. Stomachs digest.'],
      ['epoch', 'The epoch ended. Epochs differ.'],
      ['quiz', 'The quiz is short. Quizzes are short.'],
      ['fez', 'The fez is red. Fezzes are red.'],
      ['study', 'The study was long. Studies disagree.'],
      ['studies', 'studies disagree. The study was long.'],
      ['study', 'The study ended. She studied the notes.'],
      ['bind', 'Proteins bind substrates. Binding is reversible.'],
      ['stop', 'Signals stop here. Stopping is controlled.'],
      ['hope', 'They hope for rain. Hoping is not enough.'],
      ['panic', 'They panic easily. Panicking is common.'],
      ['use', 'They use tools. Used tools remain.'],
      ['phosphorylate', 'Kinases phosphorylate targets. Phosphorylated targets bind more tightly.'],
      ['phosphorylates', 'The kinase phosphorylates targets. Phosphorylated targets bind more tightly.'],
      ['analysis', 'The analysis was careful. Analyses differ.'],
      ['analyses', 'analyses differ. The analysis was careful.'],
      ['basis', 'The basis is clear. Bases differ.'],
      ['bases', 'bases differ. The basis is clear.'],
      ['axis', 'The axis is vertical. Axes differ.'],
      ['crisis', 'The crisis ended. Crises recur.'],
      ['diagnosis', 'The diagnosis was early. Diagnoses differ.'],
      ['thesis', 'The thesis is clear. Theses differ.'],
      ['mitochondrion', 'The mitochondrion is active. Mitochondria divide.'],
      ['mitochondria', 'mitochondria divide. The mitochondrion is active.'],
      ['bacterium', 'A bacterium divides. Bacteria multiply.'],
      ['alveolus', 'The alveolus is tiny. Alveoli are tiny.'],
      ['bronchus', 'The bronchus branches. Bronchi branch.'],
      ['bacillus', 'A bacillus divides. Bacilli divide.'],
      ['datum', 'The datum is noisy. Data are noisy.'],
      ['criterion', 'The criterion is strict. Criteria differ.'],
      ['phenomenon', 'The phenomenon repeats. Phenomena differ.'],
      ['nucleus', 'The nucleus is central. Nuclei divide.'],
      ['stimulus', 'The stimulus is strong. Stimuli differ.'],
      ['leaf', 'A leaf fell. Leaves remain.'],
      ['leaves', 'leaves fell. A leaf remains.'],
      ['mouse', 'A mouse ran. Mice followed.'],
      ['mice', 'mice ran. A mouse followed.'],
      ['child', 'The child grew. Children grow.'],
      ['person', 'The person spoke. People listened.'],
      ['person', 'The person spoke. Persons listened.'],
      ['tooth', 'The tooth ached. Teeth ache.'],
      ['foot', 'The foot moved. Feet move.'],
      ['man', 'The man spoke. Men listened.'],
      ['woman', 'The woman spoke. Women listened.'],
      ['life', 'The life was short. Lives differ.'],
      ['knife', 'The knife is sharp. Knives sharpen.'],
      ['wife', 'The wife spoke. Wives spoke.'],
      ['wolves', 'wolves howled. A wolf watched.'],
      ['die', 'The die is fair. Dice are fair.'],
      ['medium', 'The medium is sterile. Media are sterile.'],
      ['oasis', 'The oasis was green. Oases are rare.'],
      ['stoma', 'The stoma opens. Stomata close.'],
      ['schema', 'The schema is fixed. Schemata differ.'],
      ['alkali', 'The alkali is basic. Alkalis differ.'],
      ['taxi', 'The taxi waits. Taxis wait.'],
      ['matrices', 'matrices differ. The matrix is fixed.'],
      ['focus', 'The focus shifts. Foci differ.'],
      ['emphasis', 'The emphasis changed. Emphases differ.'],
      ['bases', 'bases are alkaline. The base is strong.'],
      ['cell', 'The cell divides. CELLS grow.'],
      ['blood sugar', 'blood sugar rises. Blood-sugar levels matter.'],
      ['blood-sugar', 'blood-sugar levels matter. Blood sugar rises.'],
      ['enzyme activity', 'enzyme activity rises. Enzyme activities differ.'],
    ];

    it.each(mustPrune)('prunes %s when a grammatical variant is visible', (surface, source) => {
      expect(leaks(source, surface), source).toBe(true);
    });

    const mustNotPrune: Array<[string, string]> = [
      ['cell', 'The cell is small. Cellular structures and cellulose fibers differ.'],
      ['cell', 'The cell is small. Cellar and excellent differ.'],
      ['ion', 'The ion moves. Ionization and region differ.'],
      ['acid', 'The acid is strong. Acidic and placidity differ.'],
      ['analysis', 'The analysis is clear. Analytical chemistry differs.'],
      ['enzyme', 'The enzyme is stable. Enzymatic activity differs.'],
      ['enzyme', 'The enzyme is stable. Coenzyme differences matter.'],
      ['gene', 'The gene mutates. General rules and generate differ.'],
      ['leaf', 'A leaf fell. Leaflets differ.'],
      ['mouse', 'A mouse ran. Mousetrap differs.'],
      ['nation', 'The nation grows. National policy differs.'],
      ['act', 'The act was legal. Action and actor differ.'],
      ['use', 'The use is clear. Useful and user differ.'],
      ['region', 'The region is dry. Regional policy differs.'],
      ['cellular', 'cellular structure is complex. A cell and cellulose differ.'],
      ['ionization', 'ionization occurs in water. An ion and a region differ.'],
      ['acidic', 'acidic solutions conduct. An acid and placidity differ.'],
      ['placidity', 'placidity is calm. An acid and placid differ.'],
      ['cellulose', 'cellulose is a polymer. A cell and cellular differ.'],
      ['protein', 'The protein folds. Proteomics differs.'],
      ['species', 'The species is rare. A specimen differs.'],
      ['series', 'The series is long. Serious differences remain.'],
      ['news', 'The news is good. A new result differs.'],
      ['gas', 'The gas expands. Gaseous mixtures differ.'],
      ['bus', 'The bus arrives. A bustle of activity follows.'],
      ['plasma', 'The plasma is warm. The plasmon differs.'],
    ];

    it.each(mustNotPrune)('does not prune %s on a merely related word', (surface, source) => {
      expect(leaks(source, surface), source).toBe(false);
    });

    it('prunes a generated corpus of inflected occurrences in both directions', () => {
      const pairs: Array<[string, string]> = [
        ['enzyme', 'enzymes'],
        ['protein', 'proteins'],
        ['cell', 'cells'],
        ['gene', 'genes'],
        ['membrane', 'membranes'],
        ['pathway', 'pathways'],
        ['reaction', 'reactions'],
        ['substrate', 'substrates'],
        ['study', 'studies'],
        ['bind', 'binding'],
        ['phosphorylate', 'phosphorylated'],
      ];
      for (const [base, inflected] of pairs) {
        for (let i = 0; i < 12; i += 1) {
          const source = `The ${base} appears in section ${i}. ${inflected} remain visible in section ${i}.`;
          expect(leaks(source, base), source).toBe(true);
          expect(leaks(source, inflected), source).toBe(true);
        }
      }
    });
  });

  it('refills a requested guide from safe terms instead of a leaky inflection', () => {
    const source = `${SAMPLE_MARKDOWN}\n\n## Enzymes\n\nEnzymes accelerate reactions. The enzyme binds its substrate.`;
    for (const difficulty of [50, 85]) {
      const response = generateCloze({
        sourceMarkdown: source,
        difficulty,
        options: { targetBlankCount: 12 },
      });
      const surfaces = response.blanks.map((blank) =>
        source.slice(blank.range.start, blank.range.end).toLowerCase(),
      );
      expect(response.blanks, `difficulty ${difficulty}`).toHaveLength(12);
      expect(surfaces.filter((surface) => /^enzymes?$/u.test(surface))).toEqual([]);
      expect(response.warnings.map((warning) => warning.code)).not.toContain('TARGET_CLAMPED');
    }
  });
});
