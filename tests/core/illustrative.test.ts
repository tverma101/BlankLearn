import { describe, expect, it } from 'vitest';
import { analyzeCandidates, generateCloze } from '../../src/core/index.js';
import { isPointerSentence } from '../../src/core/illustrative.js';
import { parseMarkdownDocument } from '../../src/core/markdown.js';
import type { GenerationInput } from '../../src/core/types.js';

function spansOf(source: string) {
  const parsed = parseMarkdownDocument(source);
  return parsed.illustrativeSpans.map((span) => ({
    ...span,
    text: source.slice(span.range.start, span.range.end),
  }));
}

function covered(source: string, phrase: string): boolean {
  const index = source.indexOf(phrase);
  expect(index).toBeGreaterThanOrEqual(0);
  const end = index + phrase.length;
  return spansOf(source).some(
    (span) => span.range.start <= index && end <= span.range.end,
  );
}

function blanksOf(source: string, difficulty = 90) {
  const generated = generateCloze({ sourceMarkdown: source, difficulty });
  return generated.blanks.map((blank) => source.slice(blank.range.start, blank.range.end));
}

function assertNoBlankTouchesSpan(source: string): void {
  const parsed = parseMarkdownDocument(source);
  const generated = generateCloze({ sourceMarkdown: source, difficulty: 90 });
  for (const blank of generated.blanks) {
    for (const span of parsed.illustrativeSpans) {
      const overlaps = blank.range.start < span.range.end && span.range.start < blank.range.end;
      expect(overlaps, `blank ${JSON.stringify(source.slice(blank.range.start, blank.range.end))} overlaps ${JSON.stringify(source.slice(span.range.start, span.range.end))}`).toBe(false);
    }
  }
}

describe('illustrative content detection', () => {
  it('classifies only main-clause pointer sentences as navigation', () => {
    expect(
      isPointerSentence('When light is available, photosynthesis is discussed in Chapter 2.'),
    ).toBe(true);
    expect(isPointerSentence('After the reaction is complete, it is described in Section 3.')).toBe(
      true,
    );
    expect(
      isPointerSentence(
        'Photosynthesis is defined as the conversion of light, and is discussed in Chapter 2.',
      ),
    ).toBe(false);
    expect(isPointerSentence('The membrane is covered in proteins.')).toBe(false);
  });

  it('protects only an Example table column and keeps later content blankable', () => {
    const source = [
      '# Cell transport',
      '',
      '| Process | Example |',
      '| --- | --- |',
      '| Osmosis | Water crosses a membrane. |',
      '| Diffusion | Dye spreads through water. |',
      '',
      '**Mitochondria** carry out **oxidative phosphorylation**.',
      '**Ribosomes** assemble proteins for **secretion**.',
    ].join('\n');

    expect(covered(source, 'Water crosses a membrane')).toBe(true);
    expect(covered(source, 'Dye spreads through water')).toBe(true);
    expect(covered(source, 'Example')).toBe(true);
    expect(covered(source, 'Osmosis')).toBe(false);
    expect(covered(source, 'Mitochondria')).toBe(false);

    const generated = generateCloze({ sourceMarkdown: source, difficulty: 85 });
    const blankTexts = generated.blanks.map((blank) =>
      source.slice(blank.range.start, blank.range.end),
    );
    expect(blankTexts).toContain('Diffusion');
    expect(blankTexts).not.toContain('Process');
    expect(blankTexts).not.toContain('Example');
    expect(blankTexts).not.toContain('Water crosses a membrane.');
    expect(blankTexts.some((text) => text.includes('oxidative phosphorylation'))).toBe(true);
    expect(
      generated.blanks.some((blank) => blank.range.start > source.indexOf('**Mitochondria**')),
    ).toBe(true);
    expect(generated.clozeMarkdown).toContain('| ⟦BL');
    expect(generated.clozeMarkdown).toContain('Water crosses a membrane.');
    expect(generated.clozeMarkdown).toContain('carry out');
    assertNoBlankTouchesSpan(source);
  });

  it('protects a pointer-only sentence from cloze blanks', () => {
    const source = [
      'Anaerobic regeneration is discussed in a footnote.',
      'When light is available, photosynthesis is discussed in Chapter 2.',
      'After the reaction is complete, photosynthesis is described in Section 3.',
      '',
      'Glycolysis is the breakdown of glucose into two pyruvate molecules.',
    ].join('\n');

    for (const sentence of [
      'Anaerobic regeneration is discussed',
      'When light is available, photosynthesis is discussed',
      'After the reaction is complete, photosynthesis is described',
    ]) {
      expect(spansOf(source).some((span) => span.text.includes(sentence)), sentence).toBe(true);
    }
    const blanks = blanksOf(source, 90);
    expect(blanks).not.toContain('Anaerobic regeneration');
    expect(blanks).not.toContain('photosynthesis');
    expect(blanks).not.toContain('Chapter');
    expect(blanks).not.toContain('Section');
  });

  it('protects structural Step labels in a table that has an Example column', () => {
    const source = [
      '## Laboratory note',
      '',
      '| Step | Example |',
      '| --- | --- |',
      '| 1 | **Hexokinase** adds a phosphate to glucose. |',
      '| 2 | **Phosphofructokinase** adds a second phosphate. |',
    ].join('\n');

    expect(covered(source, '| 1 |')).toBe(true);
    expect(covered(source, '| 2 |')).toBe(true);
    const blankTexts = blanksOf(source, 90);
    expect(blankTexts).not.toContain('1');
    expect(blankTexts).not.toContain('2');

    // A Step column is only structural when the same table identifies an
    // Example column; an ordinary notes table keeps its first column.
    const ordinary = [
      '| Step | Meaning |',
      '| --- | --- |',
      '| 1 | cellular energy currency |',
    ].join('\n');
    expect(spansOf(ordinary).map((span) => span.text.trim())).not.toContain('1');
  });

  it('rejects manual includes inside illustrative content and reports it', () => {
    const source = [
      '## Example: phase changes',
      '',
      'For example, ice melts in a warm room.',
      '',
      '## Key terms',
      '',
      '**Entropy** measures disorder in an isolated system.',
    ].join('\n');

    const generated = generateCloze({
      sourceMarkdown: source,
      difficulty: 85,
      overrides: { include: [{ text: 'ice' }] },
    });
    const parsed = parseMarkdownDocument(source);

    expect(generated.blanks.length).toBeGreaterThan(0);
    expect(
      generated.blanks.some((blank) =>
        parsed.illustrativeSpans.some(
          (span) => blank.range.start < span.range.end && span.range.start < blank.range.end,
        ),
      ),
    ).toBe(false);
    expect(generated.warnings.some((warning) => warning.code === 'MANUAL_OVERRIDE_REJECTED')).toBe(true);
  });

  it('keeps an explicit heading include when the answer is not visible elsewhere', () => {
    const source = '## Spontaneity\n\nA process is spontaneous when Gibbs free energy decreases.';

    const generated = generateCloze({
      sourceMarkdown: source,
      difficulty: 85,
      overrides: { include: [{ text: 'Spontaneity' }] },
    });

    expect(
      generated.blanks.map((blank) => source.slice(blank.range.start, blank.range.end)),
    ).toContain('Spontaneity');
    expect(generated.warnings.some((warning) => warning.code === 'ANSWER_VISIBLE')).toBe(false);
  });

  it('rejects a manual include whose answer remains visible and reports the leak', () => {
    const source = 'Water is H2O and the product is H2O.';

    const generated = generateCloze({
      sourceMarkdown: source,
      difficulty: 85,
      overrides: { include: [{ text: 'H2O' }] },
    });
    const answerSurfaces = generated.blanks.map((blank) =>
      source.slice(blank.range.start, blank.range.end),
    );

    expect(answerSurfaces).not.toContain('H2O');
    expect(generated.clozeMarkdown).toContain('H2O');
    expect(generated.warnings.some((warning) => warning.code === 'ANSWER_VISIBLE')).toBe(true);
    expect(generated.warnings.some((warning) => warning.code === 'MANUAL_OVERRIDE_APPLIED')).toBe(false);
  });

  it('keeps a horizontal-rule-delimited lesson as blankable content', () => {
    const source = [
      '---',
      '',
      '## First law',
      '',
      'Energy is conserved in an isolated system. Entropy measures accessible microstates.',
      '',
      '---',
      '',
      '## Second law',
      '',
      'Entropy increases in a spontaneous process.',
    ].join('\n');

    const parsed = parseMarkdownDocument(source);
    expect(parsed.protectedSpans.some((span) => span.kind === 'frontmatter')).toBe(false);
    expect(parsed.blocks.filter((block) => block.type === 'heading')).toHaveLength(2);

    const generated = generateCloze({ sourceMarkdown: source, difficulty: 85 });
    expect(generated.blanks.length).toBeGreaterThan(0);
    expect(generated.clozeMarkdown).toContain('## First law');
    expect(generated.clozeMarkdown).toContain('## Second law');
    expect(generated.blanks.some((blank) => blank.range.start < source.indexOf('## Second law'))).toBe(true);
    assertNoBlankTouchesSpan(source);
  });

  it('protects a sentence introduced by "For example"', () => {
    const source =
      'Entropy measures disorder in a system. For example, ice melting in a warm room increases entropy because molecules move freely.';
    expect(covered(source, 'For example, ice melting')).toBe(true);
    expect(covered(source, 'Entropy measures disorder')).toBe(false);

    const analysis = analyzeCandidates({ sourceMarkdown: source, difficulty: 90 });
    const ice = analysis.candidates.find((candidate) => candidate.surface === 'ice');
    expect(ice?.eligible).toBe(false);
    expect(ice?.ineligibleReasons).toContain('illustrative-example');

    assertNoBlankTouchesSpan(source);
    expect(blanksOf(source).some((surface) => /disorder|system/.test(surface))).toBe(true);
  });

  it('protects a bold inline example marker', () => {
    const source =
      'Plants convert the light energy, **for example** through chlorophyll, into chemical energy.';
    expect(covered(source, 'for example** through chlorophyll')).toBe(true);
    assertNoBlankTouchesSpan(source);
    // The subject–verb window `Plants convert` is a clause, not a term; the
    // determiner-led noun phrase before the example remains a valid target.
    expect(blanksOf(source)).toContain('light energy');
  });

  it('protects only the e.g. example phrase, not the claim that follows', () => {
    const source = 'Metals, e.g. copper, conduct electricity well in circuits.';
    expect(covered(source, 'e.g. copper')).toBe(true);
    expect(covered(source, 'conduct electricity well')).toBe(false);
    // The verb phrase after the example is not a study term; the noun subject
    // remains blankable and the example stays untouched.
    expect(blanksOf(source)).toContain('Metals');
    expect(blanksOf(source)).not.toContain('conduct');
    assertNoBlankTouchesSpan(source);
  });

  it('protects a such-as list but keeps the claim after it blankable', () => {
    const source =
      'Noble gases such as helium, neon, and argon are unreactive under ordinary conditions.';
    expect(covered(source, 'such as helium, neon, and argon')).toBe(true);
    expect(covered(source, 'are unreactive under ordinary conditions')).toBe(false);
    const claimBlanks = blanksOf(source);
    expect(
      claimBlanks.some(
        (surface) => surface.includes('ordinary conditions') || surface === 'conditions',
      ),
    ).toBe(true);
    // An adjective alone (`unreactive`) is not a noun-phrase term.
    expect(claimBlanks).not.toContain('unreactive');
    assertNoBlankTouchesSpan(source);
  });

  it('protects a parenthetical e.g. example', () => {
    const source =
      'The reaction is exothermic (e.g. combustion) and releases energy quickly.';
    expect(covered(source, 'e.g. combustion')).toBe(true);
    expect(covered(source, 'releases energy quickly')).toBe(false);
    assertNoBlankTouchesSpan(source);
  });

  it('protects a whole Example heading section until the next same-level heading', () => {
    const source = [
      '## Example: calorimetry',
      '',
      'A 50 g sample of water absorbs 200 J and warms by 1 K.',
      '',
      '## Key idea',
      '',
      'Specific heat capacity is the energy needed to raise one gram by one kelvin.',
    ].join('\n');

    expect(covered(source, 'A 50 g sample of water')).toBe(true);
    expect(covered(source, 'Specific heat capacity is the energy')).toBe(false);

    const generated = generateCloze({ sourceMarkdown: source, difficulty: 85 });
    const blankTexts = generated.blanks.map((blank) =>
      source.slice(blank.range.start, blank.range.end),
    );
    expect(blankTexts).not.toContain('sample');
    expect(blankTexts).not.toContain('warms');
    expect(blankTexts.some((text) => text.includes('Specific heat capacity'))).toBe(true);
    expect(generated.clozeMarkdown).toContain('A 50 g sample of water absorbs 200 J');
  });

  it('protects a bare sample-problem label and the block it introduces', () => {
    const source = [
      'Sample problem:',
      '',
      'Calculate the molar mass of water from its formula H2O.',
      '',
      'The molar mass is the sum of atomic masses.',
    ].join('\n');

    expect(covered(source, 'Calculate the molar mass of water')).toBe(true);
    expect(blanksOf(source)).toEqual([]);
    assertNoBlankTouchesSpan(source);
  });

  it('protects a worked-example block and hypothetical setups', () => {
    const worked = 'Worked example: balance the equation for methane combustion.';
    expect(covered(worked, 'balance the equation')).toBe(true);

    const hypothetical =
      'Suppose a gas expands isothermally. Its internal energy does not change.';
    expect(covered(hypothetical, 'Suppose a gas expands isothermally')).toBe(true);
    expect(blanksOf(hypothetical)).toEqual([]);
  });

  it('protects example labels inside list items', () => {
    const source = [
      '- **Enthalpy** is the total heat content of a system.',
      '- Example: combustion of methane releases heat.',
      '- **Entropy** measures accessible microstates.',
    ].join('\n');

    expect(covered(source, 'Example: combustion of methane')).toBe(true);
    expect(covered(source, 'Enthalpy')).toBe(false);
    assertNoBlankTouchesSpan(source);
  });

  it('protects a References section until the next same-level heading', () => {
    const source = [
      '# Cell energy',
      '',
      'Glycolysis splits glucose into two pyruvate molecules.',
      '',
      '## References',
      '',
      'Smith, J. (2020). Energy metabolism. Journal of Cells, 12(3), 45-67.',
      'Doe, A. (2019). Glycolysis. https://example.com/glycolysis',
      '',
      '## Key terms',
      '',
      '**ATP** is the energy currency of the cell.',
    ].join('\n');

    expect(spansOf(source).some((span) => span.kind === 'reference-section')).toBe(true);
    expect(covered(source, '45-67')).toBe(true);
    expect(covered(source, 'Energy metabolism')).toBe(true);
    expect(covered(source, '**ATP**')).toBe(false);

    const generated = generateCloze({ sourceMarkdown: source, difficulty: 90 });
    const blankTexts = generated.blanks.map((blank) =>
      source.slice(blank.range.start, blank.range.end),
    );
    expect(blankTexts).not.toContain('45-67');
    expect(blankTexts).not.toContain('Energy metabolism');
    expect(blankTexts).not.toContain('2019');
    expect(generated.blanks.some((blank) => blank.range.start > source.indexOf('## Key terms'))).toBe(
      true,
    );
    expect(generated.clozeMarkdown).toContain('Journal of Cells, 12(3), 45-67.');
    assertNoBlankTouchesSpan(source);
  });

  it('recognizes the common bibliography heading aliases', () => {
    for (const title of [
      'References',
      'Bibliography',
      'Works cited',
      'Further reading',
      'Citations',
      'Sources',
      'Literature cited',
    ]) {
      const source = [
        '# Notes',
        '',
        `## ${title}`,
        '',
        'Smith, J. (2020). Energy metabolism. Journal of Cells, 12(3), 45-67.',
        '',
        '## Key terms',
        '',
        '**ATP** is the energy currency of the cell.',
      ].join('\n');
      expect(
        spansOf(source).some((span) => span.kind === 'reference-section'),
        title,
      ).toBe(true);
    }
  });

  it('protects a citation footnote but keeps an explanatory footnote studyable', () => {
    const source = [
      '# Notes',
      '',
      'Glycolysis splits glucose into pyruvate.[^cite]',
      '',
      '[^cite]: Smith, J. (2020). Energy metabolism. Journal of Cells, 12(3), 45-67.',
      '',
      'ATP is the energy currency of the cell.[^note]',
      '',
      '[^note]: The enzyme binds ATP with high affinity.',
    ].join('\n');

    const parsed = parseMarkdownDocument(source);
    const citation = parsed.protectedSpans.find((span) => span.kind === 'citation');
    expect(citation?.raw).toContain('Energy metabolism');
    expect(
      parsed.protectedSpans.some(
        (span) => span.kind === 'citation' && span.raw.includes('high affinity'),
      ),
    ).toBe(false);

    const blanks = blanksOf(source, 90);
    expect(blanks).not.toContain('Energy metabolism');
    expect(blanks).not.toContain('45-67');
    expect(blanks.some((blank) => blank.includes('affinity'))).toBe(true);
  });

  it('does not treat a heading that only starts with a bibliography word as one', () => {
    for (const title of ['Reference values', 'Sources of error', 'Notes']) {
      const source = `## ${title}\n\nEnthalpy is the total heat content of a system.`;
      expect(
        spansOf(source).some((span) => span.kind === 'reference-section'),
        title,
      ).toBe(false);
      expect(blanksOf(source, 90).length, title).toBeGreaterThan(0);
    }
  });

  it('does not blank generic structural headings or document titles', () => {
    const source = [
      '# Thermodynamics study guide',
      '',
      '## Key concepts',
      '',
      'Entropy measures the number of accessible microstates.',
      '',
      '## Problem set',
      '',
      'Calculate the entropy change for the reaction.',
      '',
      '## Spontaneity',
      '',
      'A process is spontaneous when Gibbs free energy decreases.',
    ].join('\n');

    const blankTexts = blanksOf(source, 90);
    expect(blankTexts).not.toContain('Thermodynamics study guide');
    expect(blankTexts).not.toContain('Key concepts');
    expect(blankTexts).not.toContain('Problem set');
    expect(blankTexts).not.toContain('Spontaneity');
    expect(blankTexts).not.toContain('Calculate');
    expect(blankTexts.some((text) => /Entropy|entropy|spontaneous|Gibbs free energy/.test(text))).toBe(true);
  });

  it('leaves ordinary explanatory prose fully blankable', () => {
    const source =
      'Photosynthesis converts light energy into chemical energy inside chloroplasts.';
    expect(spansOf(source)).toEqual([]);
    expect(blanksOf(source, 85).length).toBeGreaterThan(0);
  });

  it('is deterministic for identical input', () => {
    const source = [
      '## Example: titration',
      '',
      'A 25 mL sample of acid needs base to reach the endpoint.',
      '',
      '## Key terms',
      '',
      'Molarity is the number of moles per litre of solution.',
    ].join('\n');
    const first = parseMarkdownDocument(source).illustrativeSpans;
    const second = parseMarkdownDocument(source).illustrativeSpans;
    expect(first).toEqual(second);

    const input: GenerationInput = { sourceMarkdown: source, difficulty: 80 };
    expect(generateCloze(input)).toEqual(generateCloze(input));
  });
});
