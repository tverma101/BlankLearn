import { describe, expect, it } from 'vitest';
import { parseMarkdownDocument } from '../../src/core/markdown.js';
import { generateCloze } from '../../src/core/generate.js';

describe('currency demotion must not break later math', () => {
  it('keeps $x+1$ intact after a demoted currency amount', () => {
    const source =
      'The price is $5 and the formula $x+1$ balances the equation. Glucose concentration rose today.';
    const parsed = parseMarkdownDocument(source);
    expect(parsed.protectedSpans.some((span) => span.kind === 'inline-math' && span.raw === '$x+1$')).toBe(true);

    const generated = generateCloze({ sourceMarkdown: source, difficulty: 65 });
    const answers = generated.blanks.map((blank) => source.slice(blank.range.start, blank.range.end));
    // No fragment of the formula may be blanked: the whole span is protected
    // math, so a placeholder can never sit between its dollar delimiters.
    expect(answers).not.toContain('x+');
    expect(generated.clozeMarkdown).not.toMatch(/\$\u27e6BL\d+\u27e7/);
  });

  it('still protects a digit-led math span', () => {
    const source = 'The sum $5 + 3$ equals eight in arithmetic.';
    const parsed = parseMarkdownDocument(source);
    expect(parsed.protectedSpans.some((span) => span.kind === 'inline-math' && span.raw === '$5 + 3$')).toBe(true);
  });
});
