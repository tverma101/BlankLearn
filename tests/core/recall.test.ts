import { describe, expect, it } from 'vitest';
import type { StudyCard } from '../../src/core/facts';
import { checkRecall } from '../../src/core/recall';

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

  it('forgives one slip in a long word, but not in short ones', () => {
    expect(checkRecall(CARDS, 'endoplasmic reticulim').recalled).toEqual(['f']);
    expect(checkRecall([card('g', 'Lipid')], 'lipod').recalled).toEqual([]);
  });

  it('needs the whole term, in order, and word boundaries', () => {
    expect(checkRecall(CARDS, 'phosphorylation that is oxidative').recalled).toEqual([]);
    expect(checkRecall([card('h', 'ion')], 'mitochondrion').recalled).toEqual([]);
  });

  it('recalls nothing from empty text and is deterministic', () => {
    expect(checkRecall(CARDS, '   ')).toEqual({ recalled: [], missed: ['a', 'b', 'c', 'd', 'e', 'f'] });
    const text = 'Enzymes and mitochondria';
    expect(checkRecall(CARDS, text)).toEqual(checkRecall(CARDS, text));
  });
});
