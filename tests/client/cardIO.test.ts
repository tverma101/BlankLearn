import { describe, expect, it } from 'vitest';
import {
  addCards,
  BACKUP_FORMAT,
  buildBackup,
  editCard,
  editProblem,
  fileStem,
  notesFromCards,
  parseBackup,
  parseCsv,
  parseImport,
  toCsv,
  toTsv,
  undoDelete
} from '../../src/client/cardIO';
import { addedCardId, applyCardEdits, extractCards } from '../../src/core/facts';
import { buildTest, learnRound } from '../../src/core/study';

describe('parseCsv', () => {
  it('handles quoted commas, doubled quotes, newlines inside quotes and CRLF', () => {
    const rows = parseCsv('a,"b, c"\r\n"say ""hi""","line one\nline two"\n');
    expect(rows).toEqual([
      ['a', 'b, c'],
      ['say "hi"', 'line one\nline two']
    ]);
  });
});

describe('parseImport', () => {
  it('reads tab-separated lines (spreadsheet or Quizlet export) and counts skipped lines', () => {
    const { cards, skipped } = parseImport('ATP\tenergy currency\nNADH\telectron carrier\nno definition here\n\n', { term: 'tab', card: 'newline' });
    expect(cards).toEqual([
      { term: 'ATP', definition: 'energy currency' },
      { term: 'NADH', definition: 'electron carrier' }
    ]);
    expect(skipped).toBe(1);
  });

  it('skips a CSV header row', () => {
    const { cards } = parseImport('term,definition\nATP,"energy, mostly"\n', { term: 'comma', card: 'newline' });
    expect(cards).toEqual([{ term: 'ATP', definition: 'energy, mostly' }]);
  });

  it('supports custom separators between term and definition and between cards', () => {
    const { cards } = parseImport('ATP - energy; NADH - carrier;', { term: 'custom', customTerm: ' - ', card: 'semicolon' });
    expect(cards).toEqual([
      { term: 'ATP', definition: 'energy' },
      { term: 'NADH', definition: 'carrier' }
    ]);
  });

  it('round-trips through CSV and TSV export', () => {
    const pairs = [
      { term: 'Krebs, cycle', definition: 'Makes "NADH" and FADH2' },
      { term: 'ATP', definition: 'energy' }
    ];
    expect(parseImport(toCsv(pairs), { term: 'comma', card: 'newline' }).cards).toEqual(pairs);
    expect(parseImport(toTsv(pairs), { term: 'tab', card: 'newline' }).cards).toEqual(pairs);
  });
});

describe('notesFromCards', () => {
  it('writes a heading and one bold-term item per card that extraction turns back into the same cards', () => {
    const pairs = [
      { term: 'Glycolysis', definition: 'Splits glucose into pyruvate.' },
      { term: 'Osmosis', definition: 'Water moving across a membrane.' }
    ];
    const notes = notesFromCards('Bio 101', pairs);
    expect(notes.startsWith('# Bio 101\n')).toBe(true);
    const terms = extractCards(notes).map((c) => c.term.replace(/\*\*/g, ''));
    expect(terms).toEqual(expect.arrayContaining(['Glycolysis', 'Osmosis']));
  });

  it('round-trips long explicit cards unchanged and still studies them', () => {
    const pairs = [
      {
        term: 'Explain how the sodium-potassium pump maintains the resting membrane potential',
        definition: 'It moves three sodium ions out and two potassium ions in per ATP.'
      },
      { term: 'L'.repeat(800), definition: 'D'.repeat(900) },
      {
        term: 'Sodium-potassium adenosine triphosphatase membrane transport pump',
        definition: 'Moves sodium out; moves potassium in, and uses ATP.'
      }
    ];
    const notes = notesFromCards('Long cards', pairs);
    const cards = extractCards(notes);
    expect(cards.map((c) => ({ term: c.term, definition: c.definition }))).toEqual(pairs);

    expect(
      buildTest(cards.slice(0, 1), { count: 1, types: ['written'], answerWith: 'term' }, 'long')
        .questions,
    ).toHaveLength(1);
    expect(learnRound(cards.slice(0, 1), { mastery: {} }, 'long').questions).toHaveLength(1);
    expect(
      buildTest(cards, { count: 3, types: ['matching'], answerWith: 'term' }, 'long')
        .questions,
    ).toHaveLength(1);
  });
});

describe('markup cards', () => {
  it('round-trips explicit cards with protected Markdown and keeps them usable', () => {
    const pairs = [
      { term: '$x^2$', definition: 'The square of x.' },
      { term: '`ATP`', definition: 'The energy currency of the cell.' },
      { term: 'Chemiosmosis', definition: 'Uses the molecule `ATP` to carry energy.' },
      { term: '[mitochondria](https://example.com)', definition: 'The powerhouse of the cell.' },
      { term: 'Mitochondrion', definition: 'See [the cell](https://example.com) for its role.' },
      { term: 'LinkOnly', definition: '[cell](https://example.com)' },
      { term: 'LinkAtEnd', definition: 'See [the cell](https://example.com)' },
      { term: 'CodeOnly', definition: '`ATP`' },
      { term: 'MathOnly', definition: '$x$' },
      {
        term: 'Quadratic formula',
        definition: 'The roots are given by $x = (-b \\pm \\sqrt{b^2-4ac})/2a$.',
      },
      { term: 'A and B', definition: 'This card uses &amp; in its definition.' },
      { term: 'Identity', definition: '$x = x$' },
    ];
    const notes = notesFromCards('Markup cards', pairs);
    const cards = extractCards(notes);
    expect(cards.map((c) => ({ term: c.term, definition: c.definition }))).toEqual(pairs);

    expect(
      buildTest(cards, { count: cards.length, types: ['written'], answerWith: 'term' }, 'markup')
        .questions,
    ).toHaveLength(cards.length);
    expect(learnRound(cards, { mastery: {} }, 'markup').questions).toHaveLength(7);
    const matching = buildTest(
      cards,
      { count: 3, types: ['matching'], answerWith: 'term' },
      'markup',
    ).questions;
    expect(matching).toHaveLength(3);
    expect(matching.every((question) => question.type === 'matching')).toBe(true);
  });

  it('keeps a markup card inside an example-titled set', () => {
    const pairs = [{ term: 'Chemiosmosis', definition: 'Uses the molecule `ATP` to carry energy.' }];
    const cards = extractCards(notesFromCards('Worked example: chemiosmosis', pairs));
    expect(cards.map((c) => ({ term: c.term, definition: c.definition }))).toEqual(pairs);
  });
});

describe('set backups', () => {
  it('round-trips and rejects other JSON', () => {
    const text = buildBackup({ title: 'T', sourceMarkdown: '# T\n', difficulty: 60, edits: { deleted: [] }, cards: [] });
    expect(parseBackup(text)).toEqual({ format: BACKUP_FORMAT, title: 'T', sourceMarkdown: '# T\n', difficulty: 60, edits: { deleted: [] }, cards: [] });
    expect(parseBackup('{"format":"other","sourceMarkdown":"x"}')).toBeNull();
    expect(parseBackup('not json')).toBeNull();
  });
});

describe('card edits', () => {
  const notes = '# Bio\n\n- **Glycolysis**: Splits glucose.\n- **Osmosis**: Water moving.\n';
  const cards = extractCards(notes);
  const [first] = cards as [(typeof cards)[0]];

  it('changes and deletes extracted cards, and undo brings a deleted one back with its change', () => {
    const changed = editCard({}, first, { term: 'Glycolysis', definition: 'Splits glucose in two.' });
    expect(changed.changed?.[first.id]).toEqual({ term: 'Glycolysis', definition: 'Splits glucose in two.' });
    const deleted = editCard(changed, first, null);
    expect(deleted.deleted).toEqual([first.id]);
    expect(deleted.changed?.[first.id]).toBeUndefined();
    const back = undoDelete(deleted, first, changed);
    expect(applyCardEdits(cards, back).find((c) => c.id === first.id)?.definition).toBe('Splits glucose in two.');
  });

  it('edits and deletes added cards inside the added list', () => {
    const edits = addCards({}, [{ term: 'ATP', definition: 'energy' }]);
    const added = applyCardEdits(cards, edits).find((c) => c.term === 'ATP')!;
    expect(added.id).toBe(addedCardId('ATP', 'energy'));
    const renamed = editCard(edits, added, { term: 'ATP', definition: 'energy currency' });
    expect(renamed.added).toEqual([{ term: 'ATP', definition: 'energy currency' }]);
    const removed = editCard(edits, added, null);
    expect(removed.added).toEqual([]);
    expect(undoDelete(removed, added, edits).added).toEqual([{ term: 'ATP', definition: 'energy' }]);
  });

  it('refuses edits that the set rules would drop, and allows safe ones', () => {
    const second = cards[1]!;
    const saved = (next: { term: string; definition: string }) => applyCardEdits(cards, editCard({}, first, next));
    // The definition spells out the term: saving it would remove the card.
    const leak = { term: 'Glycolysis', definition: 'Glycolysis splits glucose.' };
    expect(saved(leak).some((c) => c.id === first.id)).toBe(false);
    expect(editProblem(cards, first, leak)).toBe('The definition gives away the term.');
    // The term repeats another card's: one of the two would disappear.
    const sameTerm = { term: 'osmosis', definition: 'Splits glucose.' };
    expect(saved(sameTerm)).toHaveLength(cards.length - 1);
    expect(editProblem(cards, first, sameTerm)).toBe('Another card already uses this term.');
    expect(editProblem(cards, second, { term: 'Diffusion', definition: 'splits  glucose.' })).toBe('Another card already uses this definition.');
    // Ordinary edits, including a no-op, are fine.
    expect(editProblem(cards, first, { term: 'Glycolysis', definition: 'Splits glucose in two.' })).toBeNull();
    expect(editProblem(cards, first, { term: first.term, definition: first.definition })).toBeNull();
  });

  it('makes safe file names', () => {
    expect(fileStem('Cellular respiration: feedback!')).toBe('cellular-respiration-feedback');
    expect(fileStem('***')).toBe('blanklearn-set');
  });
});
