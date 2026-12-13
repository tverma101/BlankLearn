import { describe, expect, it } from 'vitest';
import { parseMarkdownDocument } from '../../src/core/markdown.js';
import { extractCandidates } from '../../src/core/candidates.js';
import { stableCandidateId } from '../../src/core/candidate-utils.js';
import { candidateIdFor } from '../../src/core/hash.js';
import { ALGORITHM_VERSION } from '../../src/core/constants.js';
import type { GenerationInput } from '../../src/core/types.js';

function extract(sourceMarkdown: string, difficulty = 50, options?: GenerationInput['options']) {
  const parsed = parseMarkdownDocument(sourceMarkdown);
  const input: GenerationInput = { sourceMarkdown, difficulty, options };
  return extractCandidates(parsed, input);
}

function find(sourceMarkdown: string, surface: string, difficulty = 50, options?: GenerationInput['options']) {
  return extract(sourceMarkdown, difficulty, options).candidates.find((c) => c.surface === surface);
}

describe('extractCandidates', () => {
  it('keeps stable candidate ids identical to the general canonical descriptor', () => {
    const extraction = extract(
      'Photosynthesis converts light energy. Mitochondria produce ATP in aerobic cells.',
      85,
    );
    expect(extraction.candidates.length).toBeGreaterThan(0);
    for (const candidate of extraction.candidates) {
      expect(stableCandidateId(candidate)).toBe(
        candidateIdFor({
          algorithmVersion: ALGORITHM_VERSION,
          surface: candidate.surface ?? null,
          normalizedSurface: candidate.normalizedSurface ?? null,
          kind: candidate.kind ?? null,
          range: candidate.range ?? null,
          blockId: candidate.blockId ?? null,
          occurrence: candidate.occurrence ?? null,
        }),
      );
    }
  });

  it('scores strong terms above plain terms', () => {
    const bold = find('The **photosynthesis** process happens daily.', 'photosynthesis');
    const plain = find('The photosynthesis process happens daily.', 'photosynthesis');
    expect(bold?.reasons).toContain('strong-context');
    expect(bold!.score).toBeGreaterThan(plain!.score);
  });

  it('gives heading terms a heading bonus', () => {
    const source = '# Photosynthesis\n\nPhotosynthesis is the process plants use.';
    const extraction = extract(source);
    const [heading, body] = extraction.candidates.filter((c) => c.surface === 'Photosynthesis');
    expect(heading?.reasons).toContain('heading-context');
    expect(heading!.score).toBeGreaterThan(body!.score);
  });

  it('filters stopwords as ineligible but keeps content words eligible', () => {
    const source = 'The entropy decreases during the process.';
    const extraction = extract(source);
    const the = extraction.candidates.find((c) => c.surface === 'the');
    const entropy = extraction.candidates.find((c) => c.surface === 'entropy');
    expect(the?.eligible).toBe(false);
    expect(the?.ineligibleReasons).toContain('stopword');
    expect(entropy?.eligible).toBe(true);
    expect(entropy?.ineligibleReasons).toEqual([]);
  });

  it('marks too-short non-acronym words ineligible', () => {
    const go = find('Go now and learn quickly.', 'Go');
    expect(go?.eligible).toBe(false);
    expect(go?.ineligibleReasons).toContain('too-short');
  });

  it('bonuses repeated terms and records their occurrence numbers', () => {
    const repeated = 'Enzymes catalyze reactions in cells. Enzymes work quickly. Enzymes are proteins.';
    const single = 'Enzymes catalyze reactions in cells.';
    const firstRepeated = find(repeated, 'Enzymes');
    const firstSingle = find(single, 'Enzymes');
    expect(firstRepeated?.reasons).toContain('repeated-term');
    expect(firstRepeated!.score).toBeGreaterThan(firstSingle!.score);

    const extraction = extract('DNA carries data. DNA replicates daily. DNA repairs damage.');
    const dnas = extraction.candidates.filter((c) => c.surface === 'DNA');
    expect(dnas.map((c) => c.occurrence)).toEqual([0, 1, 2]);
  });

  it('bonuses acronyms and capitalised mid-sentence terms, not sentence starts', () => {
    const dna = find('DNA stores genetic information.', 'DNA');
    expect(dna?.reasons).toContain('acronym');
    expect(dna?.eligible).toBe(true);

    const source = 'The scientist Marie Curie studied radioactivity.';
    const marie = find(source, 'Marie');
    expect(marie?.reasons).toContain('capitalized-term');

    const start = find('Photosynthesis occurs daily in leaves.', 'Photosynthesis');
    expect(start?.reasons).not.toContain('capitalized-term');
  });

  it('detects definition and colon context', () => {
    const fluorescence = find('Fluorescence is defined as the emission of light.', 'Fluorescence');
    expect(fluorescence?.reasons).toContain('definition-context');

    const evaporation = find('Key term: evaporation happens steadily.', 'evaporation');
    expect(evaporation?.reasons).toContain('colon-context');
  });

  it('extracts numbers and number-with-unit candidates', () => {
    const source = 'The metal heated to 36°C and grew by 50% over 10 cm in 3.14 seconds.';
    const extraction = extract(source);
    const surfaces = extraction.candidates.map((c) => c.surface);
    expect(extraction.candidates.find((c) => c.surface === '36')?.kind).toBe('number');
    expect(surfaces).toContain('36°C');
    expect(extraction.candidates.find((c) => c.surface === '36°C')?.kind).toBe('unit');
    expect(surfaces).toContain('50%');
    expect(surfaces).toContain('10 cm');
    expect(surfaces).toContain('3.14 seconds');
    expect(extraction.candidates.find((c) => c.surface === '3.14')?.kind).toBe('number');
  });

  it('keeps fractions as one number token', () => {
    const source = 'Mix 1/2 mole of carbon with 3/4 volume of oxygen at 25 °C.';
    const extraction = extract(source);
    const surfaces = extraction.candidates.map((candidate) => candidate.surface);
    expect(extraction.candidates.find((candidate) => candidate.surface === '1/2')?.kind).toBe(
      'number',
    );
    expect(extraction.candidates.find((candidate) => candidate.surface === '3/4')?.kind).toBe(
      'number',
    );
    expect(surfaces).not.toContain('1');
    expect(surfaces).not.toContain('2');
    expect(surfaces).not.toContain('3');
    expect(surfaces).not.toContain('4');
  });

  it('extracts conservative chemistry formulas only', () => {
    const source = 'Water is H2O, carbon dioxide is CO2, and Ca(OH)2 is calcium hydroxide.';
    const extraction = extract(source);
    for (const formula of ['H2O', 'CO2', 'Ca(OH)2']) {
      const c = extraction.candidates.find((x) => x.surface === formula);
      expect(c?.kind).toBe('chemistry');
      expect(c?.eligible).toBe(true);
    }
    const word2 = find('The Word2 token appears here.', 'Word2');
    expect(word2?.kind).not.toBe('chemistry');
    expect(word2?.eligible).toBe(false);
    expect(word2?.ineligibleReasons).toContain('mixed-alphanumeric');
  });

  it('builds phrases only within the resolved length and one text node', () => {
    const source = 'The water cycle drives weather patterns across the planet every day.';
    const high = extract(source, 90);
    expect(high.candidates.some((c) => c.kind === 'phrase' && c.normalizedSurface === 'water cycle')).toBe(true);
    const low = extract(source, 0);
    expect(low.candidates.some((c) => c.kind === 'phrase')).toBe(false);
    const noPhrases = extract(source, 90, { allowPhrases: false });
    expect(noPhrases.candidates.some((c) => c.kind === 'phrase')).toBe(false);

    const split = extract('The water **cycle** drives weather patterns every day.', 90);
    expect(split.candidates.some((c) => c.kind === 'phrase' && c.normalizedSurface === 'water cycle')).toBe(false);

    const withStop = extract('The state of matter changes slowly.', 90);
    expect(withStop.candidates.some((c) => c.kind === 'phrase' && c.normalizedSurface === 'state of matter')).toBe(true);
  });

  it('stops phrases at a relative clause instead of swallowing its predicate', () => {
    const extraction = extract(
      'A state function that measures disorder is useful in thermodynamics.',
      85,
    );
    expect(
      extraction.candidates.some(
        (candidate) =>
          candidate.kind === 'phrase' && candidate.normalizedSurface === 'state function',
      ),
    ).toBe(true);
    expect(
      extraction.candidates.some(
        (candidate) => candidate.normalizedSurface === 'state function that measures',
      ),
    ).toBe(false);
  });

  it('closes phrases at complete terms instead of connector fragments', () => {
    const phrases = (source: string) =>
      extract(source, 70)
        .candidates.filter((candidate) => candidate.kind === 'phrase')
        .map((candidate) => candidate.normalizedSurface);

    const site = phrases('The site of aerobic respiration supplies useful energy.');
    expect(site).toContain('aerobic respiration');
    expect(site).not.toContain('site of aerobic');

    const atp = phrases('ATP through oxidative phosphorylation drives energy transfer.');
    expect(atp).toContain('oxidative phosphorylation');
    expect(atp).not.toContain('atp through oxidative');

    const heat = phrases('The change in internal energy equals heat added minus work done.');
    // `added` is a non-finite participle: `heat added` is not a closed noun
    // phrase and `heat` alone is only a fragment of it.
    expect(heat).not.toContain('heat added');
    expect(heat).not.toContain('heat');
    expect(heat).not.toContain('energy equals');
    expect(heat.some((phrase) => phrase.endsWith(' minus'))).toBe(false);

    const apparatus = phrases('The Golgi apparatus modifies and packages proteins.');
    expect(apparatus).toContain('golgi apparatus');
    expect(apparatus).not.toContain('apparatus modifies');

    const imperative = phrases('Incubate lysate with protease inhibitors.');
    expect(imperative).not.toContain('incubate lysate');

    // `B cells` ends in a word that could be a third-person predicate and no
    // determiner or provably adjectival modifier proves it nominal at that
    // occurrence, so the disambiguation rule makes it ineligible. The required
    // safety property is that neither half is blanked alone.
    const subjectPredicate = phrases('B cells mediate immunity.');
    expect(subjectPredicate).not.toContain('cells');
    expect(subjectPredicate).not.toContain('mediate immunity');

    const finite = phrases('The gradient dissipates after inhibition.');
    expect(finite).not.toContain('gradient dissipates');

    const resides = phrases('The enzyme resides in the lysosome.');
    expect(resides).not.toContain('enzyme resides');

    // `enzyme inhibitors` ends in a word that could be a third-person predicate
    // and no determiner or provably adjectival modifier proves it nominal, so
    // the v15 disambiguation rule makes it ineligible. Neither half leaks.
    const objectClause = phrases('The enzyme inhibitors in the cell block glycolysis.');
    expect(objectClause).not.toContain('inhibitors');
    expect(objectClause).not.toContain('block glycolysis');

    expect(
      phrases('The site of aerobic respiration supplies useful energy.').every(
        (phrase) => !/\b(?:of|and|or|but|with|without|through|via|minus|to|for|from|by|in|on|at|as|the|a|an)$/.test(phrase),
      ),
    ).toBe(true);
  });

  it('never emits predicate clauses or leading particles as phrases', () => {
    const phrases = extract(
      'Rubisco fixes carbon dioxide. Lysosomes digest worn organelles. Peroxisomes break down fatty acids. ' +
        'Diffusion moves particles down gradients. Tight junctions seal epithelial sheets.',
      85,
    ).candidates
      .filter((candidate) => candidate.kind === 'phrase')
      .map((candidate) => candidate.normalizedSurface);

    expect(phrases).toContain('carbon dioxide');
    // `worn` is a non-finite participle, so the noun after it is not a
    // standalone term under the closed noun-phrase rule.
    expect(phrases).not.toContain('worn organelles');
    expect(phrases).not.toContain('organelles');
    expect(phrases).toContain('fatty acids');
    expect(phrases).toContain('tight junctions');
    for (const fragment of [
      'rubisco fixes carbon dioxide',
      'fixes carbon dioxide',
      'lysosomes digest worn organelles',
      'digest worn organelles',
      'peroxisomes break down fatty acids',
      'break down fatty acids',
      'down fatty acids',
      'particles down gradients',
      'junctions seal epithelial sheets',
    ]) {
      expect(phrases, fragment).not.toContain(fragment);
    }
    expect(phrases.every((phrase) => !/^(?:down|up|off|away|back|forth)\b/.test(phrase))).toBe(true);
  });

  it('never marks image alt text or HTML entities as eligible blanks', () => {
    const source =
      '![photosynthesis chloroplast diagram](pic.png) and use &amp; carefully with entropy here.';
    const extraction = extract(source, 100);
    const altStart = source.indexOf('photosynthesis');
    const altEnd = source.indexOf(']');
    const altCandidates = extraction.candidates.filter(
      (candidate) => candidate.range.start >= altStart && candidate.range.end <= altEnd,
    );
    expect(altCandidates.length).toBeGreaterThan(0);
    expect(altCandidates.every((candidate) => candidate.eligible === false)).toBe(true);
    expect(
      altCandidates.every((candidate) => candidate.ineligibleReasons.includes('protected-overlap')),
    ).toBe(true);

    const amp = extraction.candidates.find((candidate) => candidate.surface === 'amp');
    expect(amp?.eligible).toBe(false);
    expect(amp?.ineligibleReasons).toContain('protected-overlap');
  });

  it('never emits candidates from code, link destinations, or math interiors as words', () => {
    const source = 'The value `secretcode` and $x=2$ appear in text about entropy.';
    const extraction = extract(source, 80);
    expect(extraction.candidates.some((c) => c.surface === 'secretcode')).toBe(false);
    expect(extraction.candidates.some((c) => c.kind === 'word' && c.surface === 'x')).toBe(false);
    const math = extraction.candidates.find((c) => c.kind === 'math');
    expect(math?.surface).toBe('$x=2$');
    expect(math?.eligible).toBe(true);
  });

  it('gates atomic math candidates by difficulty', () => {
    const source = 'The variable $x=2$ determines the final answer.';
    const low = extract(source, 0).candidates.find((c) => c.kind === 'math');
    expect(low?.eligible).toBe(false);
    expect(low?.ineligibleReasons).toContain('math-disabled-by-difficulty');
    const high = extract(source, 80).candidates.find((c) => c.kind === 'math');
    expect(high?.eligible).toBe(true);
    const optedOut = extract(source, 80, { includeMathExpressions: false }).candidates.find((c) => c.kind === 'math');
    expect(optedOut?.eligible).toBe(false);
  });

  it('marks complex LaTeX math ineligible', () => {
    const source = 'The fraction $\\frac{1}{2}$ appears here today.';
    const math = extract(source, 100).candidates.find((c) => c.kind === 'math');
    expect(math?.eligible).toBe(false);
    expect(math?.ineligibleReasons).toContain('math-not-simple');
  });

  it('marks words after an unclosed math delimiter protected-overlap', () => {
    const source = 'Entropy increases when $value = entropy here steadily';
    const extraction = extract(source, 100);
    const second = extraction.candidates.filter((c) => c.surface === 'entropy');
    expect(second.some((c) => c.ineligibleReasons.includes('protected-overlap'))).toBe(true);
    const math = extraction.candidates.find((c) => c.kind === 'math');
    expect(math?.eligible).toBe(false);
    expect(math?.ineligibleReasons).toContain('unclosed-math');
    expect(extraction.candidates.some((c) => c.eligible && c.surface === 'Entropy')).toBe(true);
  });

  it('preserves Unicode words', () => {
    const source =
      'The café matters. The résumé helps. The über helps. The naïve helps. The façade helps.';
    const extraction = extract(source);
    for (const word of ['café', 'résumé', 'über', 'naïve', 'façade']) {
      const c = extraction.candidates.find((x) => x.surface === word);
      expect(c?.eligible).toBe(true);
      expect(c?.reasons).toContain('content-word');
    }
  });

  it('records link and table context bonuses', () => {
    const linked = find('[entropy](https://example.com) increases over time steadily.', 'entropy');
    expect(linked?.reasons).toContain('link-context');
    const source = '| Entropy |\n|---|\n| rises |';
    const header = extract(source).candidates.find((c) => c.surface === 'Entropy');
    expect(header?.reasons).toContain('table-context');
  });

  it('assigns deterministic candidate ids in reading order', () => {
    const source = 'Photosynthesis happens in chloroplasts during daylight hours.';
    const a = extract(source).candidates;
    const b = extract(source).candidates;
    expect(a.map((c) => c.candidateId)).toEqual(b.map((c) => c.candidateId));
    for (const c of a) expect(c.candidateId).toMatch(/^c\d{6}$/);
    const starts = a.map((c) => c.range.start);
    expect(starts).toEqual([...starts].sort((x, y) => x - y));
  });

  it('marks spaceless CJK clauses ineligible instead of blanking a whole clause', () => {
    const source = '光合作用是植物通过叶绿体将阳光转化为化学能的过程，线粒体负责呼吸作用，细胞产生能量。';
    const clause = find(source, '光合作用是植物通过叶绿体将阳光转化为化学能的过程', 85);
    expect(clause?.eligible).toBe(false);
    expect(clause?.ineligibleReasons).toContain('overlong-token');
    expect(extract(source, 85).candidates.some((c) => c.eligible && c.surface.length > 12)).toBe(false);
  });

  it('keeps every candidate surface equal to its source slice', () => {
    const source =
      '# Title words\n\nThe **water cycle** uses H2O at 36°C while $x=2$ and `code` appear near https://example.com today.';
    const parsed = parseMarkdownDocument(source);
    const extraction = extractCandidates(parsed, { sourceMarkdown: source, difficulty: 90 });
    for (const c of extraction.candidates) {
      expect(c.surface).toBe(source.slice(c.range.start, c.range.end));
    }
  });
});
