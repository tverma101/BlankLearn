import { describe, expect, it } from 'vitest';
import { createAnswerVisibility } from '../../src/core/leaks.js';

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

describe('answer visibility', () => {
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
});
