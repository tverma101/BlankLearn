// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { CLOZE_GAP } from '../../src/core/facts';
import Md from '../../src/client/components/Md';
import { breakLines, crossing, fitLine, pieces, tileCards } from '../../src/client/tileWords';

afterEach(cleanup);

const card = (term: string, definition = 'what it means') => ({ term, definition });

describe('words on the mode tiles', () => {
  it('takes the first plain cards, skipping math, code, pictures, blanks and long terms', () => {
    const cards = [card('$E = mc^2$'), card('`let x`'), card('Osmosis', 'water ____ a membrane'), card('a term far too long for a tile'), card('**ATP**', 'cell *energy*'), card('Lipid'), card('Enzyme'), card('Ion'), card('Gene')];
    expect(tileCards(cards)).toEqual([card('ATP', 'cell energy'), card('Lipid'), card('Enzyme'), card('Ion')]);
  });

  it('shows the sample when the set has fewer than three plain cards', () => {
    expect(tileCards([card('Ion'), card('Gene')])[0]!.term).toBe('ATP');
  });

  it('cuts between words, and inside one only when it has to', () => {
    expect(fitLine('a blueprint that objects are made from', 16)).toBe('a blueprint that');
    expect(fitLine('electroencephalogram', 8)).toBe('electro…');
    expect(breakLines('a blueprint that objects are made from', 16, 2)).toEqual(['a blueprint that', 'objects are made']);
    // Wide letters take two places each.
    expect(fitLine('光合作用と呼吸', 8)).toBe('光合作…');
  });

  it('crosses two terms on a letter they share', () => {
    const { across, down, at } = crossing([card('object'), card('class')]);
    expect(across[at![0]]).toBe(down[at![1]]);
    expect(crossing([card('abc'), card('xyz')]).at).toBeNull();
  });

  it('cuts a term into pieces that spell it', () => {
    expect(pieces([card('Ion'), card('constructor')]).join('')).toBe('constructor');
  });
});

it('keeps the punctuation after a blank on its line', () => {
  const { container } = render(<Md>{`Java runs on the ${CLOZE_GAP}, which turns bytecode into code.`}</Md>);
  expect(container.querySelector('.gap-word')?.textContent).toBe(',');
  expect(container.textContent).toContain('which turns bytecode');
});
