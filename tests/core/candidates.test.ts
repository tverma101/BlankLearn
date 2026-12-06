import { describe, expect, it } from 'vitest';
import { parseMarkdownDocument } from '../../src/core/markdown.js';
import { extractCandidates } from '../../src/core/candidates.js';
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
    const source = 'The entropy of the system never decreases during this process.';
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

    const withStop = extract('The state of matter changes with temperature steadily.', 90);
    expect(withStop.candidates.some((c) => c.kind === 'phrase' && c.normalizedSurface === 'state of matter')).toBe(true);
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
    const source = 'The café résumé über photosynthesis naïve façade matters.';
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
