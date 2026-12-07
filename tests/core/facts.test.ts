import { describe, expect, it } from 'vitest';
import { addedCardId, applyCardEdits, CLOZE_GAP, extractCards, MAX_CARDS } from '../../src/core/facts';
import { SAMPLE_MARKDOWN } from '../../src/client/sample';

describe('extractCards', () => {
  it('is deterministic: same notes, same cards, same order and ids', () => {
    const a = extractCards(SAMPLE_MARKDOWN);
    const b = extractCards(SAMPLE_MARKDOWN);
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(5);
    expect(new Set(a.map((c) => c.id)).size).toBe(a.length);
    for (const card of a) expect(card.id).toMatch(/^card_[0-9a-f]{16}$/);
  });

  it('turns "**Term** means X" into a definition card', () => {
    const cards = extractCards('- **Exergonic** means energy is released.\n- **Endergonic** means energy enters the process.');
    expect(cards.map((c) => [c.kind, c.term, c.definition])).toEqual([
      ['definition', 'Exergonic', 'energy is released'],
      ['definition', 'Endergonic', 'energy enters the process']
    ]);
    expect(cards[0]?.line).toBe(1);
    expect(cards[1]?.line).toBe(2);
  });

  it('reads "Term: definition" list items and two-column tables', () => {
    const cards = extractCards(
      ['- Mitosis: division into two identical cells', '', '| Term | Meaning |', '|---|---|', '| Osmosis | water moving across a membrane |'].join('\n')
    );
    expect(cards.map((c) => [c.term, c.definition])).toEqual([
      ['Mitosis', 'division into two identical cells'],
      ['Osmosis', 'water moving across a membrane']
    ]);
  });

  it('hides a bold key term in its sentence for cloze cards', () => {
    const [card] = extractCards('Glycolysis splits glucose in half and makes about **2 ATP** in the cytoplasm.');
    expect(card?.kind).toBe('cloze');
    expect(card?.term).toBe('2 ATP');
    expect(card?.definition).toContain(CLOZE_GAP);
    expect(card?.definition).not.toContain('2 ATP');
  });

  it('never takes cards from code, math blocks, headings or front matter', () => {
    const notes = [
      '---',
      'title: **Secret** means hidden value',
      '---',
      '# **Heading** means nothing here',
      '```',
      '**Code** means this is code',
      '```',
      '$$',
      '**Math** means x',
      '$$',
      '**Real** means a card from prose.'
    ].join('\n');
    expect(extractCards(notes).map((c) => c.term)).toEqual(['Real']);
  });

  it('keeps one card per term and caps the total', () => {
    const repeated = extractCards('- **Atom** means a small unit.\n- **Atom** means something else.');
    expect(repeated).toHaveLength(1);
    const many = Array.from({ length: MAX_CARDS + 20 }, (_v, i) => `- **Term${i}x** means definition number ${i}.`).join('\n');
    expect(extractCards(many)).toHaveLength(MAX_CARDS);
  });

  it('returns no cards for notes without facts', () => {
    expect(extractCards('just some words without any structure at all')).toEqual([]);
  });
});

describe('applyCardEdits', () => {
  const cards = extractCards(SAMPLE_MARKDOWN);
  const [a, b] = cards as [(typeof cards)[0], (typeof cards)[0]];

  it('returns the cards unchanged without edits', () => {
    expect(applyCardEdits(cards, undefined)).toEqual(cards);
    expect(applyCardEdits(cards, {})).toEqual(cards);
  });

  it('changes text but keeps the id, so progress follows the card', () => {
    const out = applyCardEdits(cards, { changed: { [a.id]: { term: 'New term', definition: 'New definition' } } });
    expect(out[0]).toMatchObject({ id: a.id, term: 'New term', definition: 'New definition', line: a.line });
    expect(out).toHaveLength(cards.length);
  });

  it('drops deleted cards and appends added ones with stable ids', () => {
    const out = applyCardEdits(cards, { deleted: [b.id], added: [{ term: 'Glycolysis', definition: 'Splits glucose into pyruvate.' }] });
    expect(out.find((c) => c.id === b.id)).toBeUndefined();
    const added = out[out.length - 1]!;
    expect(added).toEqual({
      id: addedCardId('Glycolysis', 'Splits glucose into pyruvate.'),
      kind: 'definition',
      term: 'Glycolysis',
      definition: 'Splits glucose into pyruvate.',
      context: '',
      line: 0
    });
    expect(added.id).toMatch(/^card_[0-9a-f]{16}$/);
  });

  it('skips an added card whose term already exists, and blank text', () => {
    const out = applyCardEdits(cards, {
      added: [
        { term: a.term.replace(/\*\*/g, '').toUpperCase(), definition: 'dup' },
        { term: '  ', definition: 'x' }
      ]
    });
    expect(out).toHaveLength(cards.length);
  });

  it('never goes past MAX_CARDS', () => {
    const added = Array.from({ length: MAX_CARDS + 5 }, (_v, i) => ({ term: `Term ${i}`, definition: `Def ${i}` }));
    expect(applyCardEdits([], { added })).toHaveLength(MAX_CARDS);
  });
});
