// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { canonical, mergeRow } from '../../../src/client/sync/merge';
import { mergeText } from '../../../src/client/textMerge';

describe('merging one text', () => {
  it.each([
    ['different lines', 'a\nb\nc', 'A\nb\nc', 'a\nb\nC', 'A\nb\nC'],
    ['neighbouring lines', 'a\nb', 'A\nb', 'a\nB', 'A\nB'],
    ['both adding at the end', 'one', 'one two', 'one\nthree', 'one two\nthree'],
    ['both adding a line', 'a\n', 'a\nmine\n', 'a\ntheirs\n', 'a\nmine\ntheirs\n'],
    ['the same addition once', 'one', 'one two three', 'one two', 'one two three'],
    ['different words of a line', 'The cat sat', 'The dog sat', 'The cat sat down', 'The dog sat down'],
    ['a deletion beside an addition', 'a\nb\nc', 'a\nc', 'a\nb\nc\nd', 'a\nc\nd'],
    ['starting from an empty note', '', 'mine', 'theirs', 'mine\ntheirs'],
    ['two words in one place', 'one', 'one two', 'one three', 'one two three'],
    ['one that already has part of the other', 'One ', 'One\nb0\nb1\na0', 'One \nb0\nb1\nb2', 'One\nb0\nb1\na0\nb2'],
    ['the same word changed, then more', 'The cat sat', 'The dog ran sat', 'The dog hid sat', 'The dog ran hid sat'],
    ['one side only', 'a', 'a', 'b', 'b']
  ])('keeps both: %s', (_what, base, local, remote, both) => {
    expect(mergeText(base, local, remote)).toBe(both);
  });

  it.each([
    ['spacing against an edit', 'one two', 'one  two ', 'two one', 'two one'],
    ['a text the other one still holds', 'one two', 'one', 'one 2 three', 'one 2 three'],
    ['a note emptied while it was edited', 'one', '', 'one!', 'one!']
  ])('needs no second note: %s', (_what, base, local, remote, one) => {
    expect([mergeText(base, local, remote), mergeText(base, remote, local)]).toEqual([one, one]);
  });

  it.each([
    ['the same word', 'The cat sat', 'The dog sat', 'The bird sat'],
    ['a rewrite over an edit', 'a b c d', 'x', 'a B c d'],
    ['a deletion over an edit', 'a b c', 'a c', 'a B c']
  ])('leaves the choice to the learner: %s', (_what, base, local, remote) => {
    expect(mergeText(base, local, remote)).toBeNull();
  });
});

describe('merging one item', () => {
  const row = { id: 'aaaaaa', title: 'T', body: 'x', folderId: null, updatedAt: 1 };

  it('takes each field from the side that changed it', () => {
    const { row: merged, copy } = mergeRow('notes', row, { ...row, title: 'Renamed', updatedAt: 2 }, { ...row, folderId: 'foldr1', updatedAt: 3 });
    expect(merged).toEqual({ ...row, title: 'Renamed', folderId: 'foldr1', updatedAt: 3 });
    expect(copy).toBeNull();
  });

  it('needs no copy of an old version restored from a backup when the account’s holds all of it', () => {
    const { row: merged, copy } = mergeRow('notes', null, { ...row, updatedAt: 9 }, { ...row, body: 'x\nmore' });
    expect([merged.body, copy]).toEqual(['x\nmore', null]);
  });

  it('makes the same choice, and the same copy, on either device', () => {
    const one = { ...row, body: 'one', updatedAt: 5 };
    const two = { ...row, body: 'two', updatedAt: 5 };
    const here = mergeRow('notes', row, one, two);
    const there = mergeRow('notes', row, two, one);
    expect(canonical(here)).toBe(canonical(there));
    expect([here.row.body, here.copy!.body].sort()).toEqual(['one', 'two']);
  });

  it('keeps a set’s blanks and score with the text they were made for', () => {
    const set = { id: 'set001', title: 'Old', sourceMarkdown: 'old', difficulty: 50, blankCount: 3, updatedAt: 1, score: { correct: 1, total: 3 }, overrides: { include: ['x'] } };
    const edited = { id: 'set001', title: 'New', sourceMarkdown: 'new', difficulty: 50, blankCount: 9, updatedAt: 2, score: null };
    const { row: merged } = mergeRow('sets', set, { ...set, score: { correct: 3, total: 3 }, examDate: '2027-01-01', updatedAt: 9 }, edited);
    expect(merged).toEqual({ ...edited, examDate: '2027-01-01', updatedAt: 9 });
  });

  it('keeps picked blanks on their own words when two edits of the notes are combined', () => {
    const set = { id: 'set001', title: 'Cells', sourceMarkdown: 'The wall is rigid.\n\nThe nucleus holds DNA.\n', difficulty: 50, blankCount: 2, updatedAt: 1, score: null };
    const picked = `${set.sourceMarkdown}\nRibosomes make proteins.\n`;
    const place = (text: string, word: string) => ({ range: { start: text.indexOf(word), end: text.indexOf(word) + word.length } });
    const here = { ...set, sourceMarkdown: picked, overrides: { include: [place(picked, 'nucleus'), place(picked, 'rigid')], exclude: [place(picked, 'proteins')] }, updatedAt: 3 };
    const there = { ...set, sourceMarkdown: set.sourceMarkdown.replace('rigid', 'stiff and thick'), updatedAt: 2 };
    for (const { row: merged } of [mergeRow('sets', set, here, there), mergeRow('sets', set, there, here)]) {
      const text = String(merged.sourceMarkdown);
      expect(text).toContain('stiff and thick');
      expect(merged.overrides).toEqual({ include: [place(text, 'nucleus')], exclude: [place(text, 'proteins')] });
    }
  });

  it('never moves two picks onto the same words of a repeated line', () => {
    const line = '- Mitochondria make ATP.\n';
    const set = { id: 'set001', title: 'Cells', sourceMarkdown: `${line}${line}- Ribosomes make proteins.\n`, difficulty: 50, blankCount: 2, updatedAt: 1, score: null };
    const here = { ...set, sourceMarkdown: `${set.sourceMarkdown}- The nucleus holds DNA.\n`, overrides: { include: [{ range: { start: 20, end: 23 } }], exclude: [{ range: { start: 45, end: 48 } }] }, updatedAt: 3 };
    const { row: merged } = mergeRow('sets', set, here, { ...set, sourceMarkdown: `${line}- Ribosomes make proteins.\n`, updatedAt: 2 });
    expect(merged.overrides).toEqual({ include: [{ range: { start: 20, end: 23 } }] });
  });

  it('reads picks neither side changed against the text both started from', () => {
    const text = 'The wall is rigid.\n\nThe nucleus holds DNA.\n';
    const start = text.indexOf('nucleus');
    const set = { id: 'set001', title: 'Cells', sourceMarkdown: text, difficulty: 50, blankCount: 2, updatedAt: 1, score: null, overrides: { include: [{ range: { start, end: start + 7 } }] } };
    const here = { ...set, sourceMarkdown: `Cells.\n\n${text}`, updatedAt: 3 };
    const { row: merged } = mergeRow('sets', set, here, { ...set, sourceMarkdown: text.replace('rigid', 'stiff'), updatedAt: 2 });
    expect(merged.overrides).toEqual({ include: [{ range: { start: start + 8, end: start + 15 } }] });
  });

  it('keeps a pick between two edits, below a line that starts like its own, and out of a changed word', () => {
    const text = '- The wall is rigid.\n- Mitochondria make ATP.\n';
    const picked = (notes: string, word = 'Mitochondria') => ({ include: [{ range: { start: notes.indexOf(word), end: notes.indexOf(word) + word.length } }] });
    const set = { id: 'set001', title: 'Cells', sourceMarkdown: text, difficulty: 50, blankCount: 2, updatedAt: 1, score: null, overrides: picked(text) };
    const merge = (base: object, here: string, there: string) =>
      mergeRow('sets', base as never, { ...base, sourceMarkdown: here, updatedAt: 3 } as never, { ...base, sourceMarkdown: there, updatedAt: 2 } as never).row;
    const between = merge(set, `${text}- Ribosomes make proteins.\n`, text.replace('rigid', 'stiff'));
    expect(between.overrides).toEqual(picked(String(between.sourceMarkdown)));
    // The same picks when the device that holds them made the older edit.
    const moved = `Cells.\n\n${text}`;
    const mine = { ...set, sourceMarkdown: moved, overrides: picked(moved, 'wall'), updatedAt: 2 };
    const older = mergeRow('sets', set, mine, { ...set, sourceMarkdown: `${text}- Ribosomes make proteins.\n`, updatedAt: 3 }).row;
    expect(older.overrides).toEqual(picked(String(older.sourceMarkdown), 'wall'));
    const above = merge(set, text.replace('- Mito', '- Mitosis makes two cells.\n- Mito'), `${text}- Ribosomes make proteins.\n`);
    expect(above.sourceMarkdown).toContain('Mitosis');
    expect(above.overrides).toEqual(picked(String(above.sourceMarkdown)));
    const changed = merge({ ...set, overrides: picked(text, 'wall') }, text.replace('wall', 'wall-like layer'), `${text}- Ribosomes make proteins.\n`);
    expect(changed.overrides).toBeUndefined();
  });

  it('takes a set out of its folder when either side did', () => {
    const { folderId: _was, ...out } = { ...row, updatedAt: 2 };
    const { row: merged } = mergeRow('sets', { ...row, folderId: 'foldr1' }, out, { ...row, folderId: 'foldr1', title: 'Renamed', updatedAt: 3 });
    expect(merged).toEqual({ ...out, title: 'Renamed', updatedAt: 3 });
  });

  it('keeps both versions of a rewritten quiz, each with its own results', () => {
    const quiz = { id: 'quiz01', title: 'Quiz', questions: [{ prompt: 'a' }], best: null, updatedAt: 1 };
    const { row: merged, copy } = mergeRow('quizzes', quiz, { ...quiz, questions: [{ prompt: 'b' }], best: { correct: 1 }, updatedAt: 3 }, { ...quiz, questions: [{ prompt: 'c' }], updatedAt: 2 });
    expect([merged.questions, merged.best]).toEqual([[{ prompt: 'b' }], { correct: 1 }]);
    expect([copy!.questions, copy!.best]).toEqual([[{ prompt: 'c' }], null]);
  });
});
