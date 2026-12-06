import { describe, expect, it } from 'vitest';
import { generateCloze, gradeAnswers, PLACEHOLDER_PATTERN } from '../../src/core/index.js';
import type { GenerationInput } from '../../src/core/types.js';

function inputFor(sourceMarkdown: string, difficulty = 50): GenerationInput {
  return { sourceMarkdown, difficulty };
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
});
