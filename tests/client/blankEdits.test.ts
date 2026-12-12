import { describe, expect, it } from 'vitest';
import { addBlank, carryAnswers, findInSource, hasOverrides, removeBlank } from '../../src/client/blankEdits';
import { makeBlank } from './fixtures';

describe('blank edits (UX-1)', () => {
  it('removing then re-adding the same range leaves only the include, since excludes win', () => {
    const r = { start: 10, end: 18 };
    const removed = removeBlank(undefined, r);
    expect(removed).toEqual({ exclude: [{ range: r }] });
    expect(addBlank(removed, r)).toEqual({ include: [{ range: r }] });
    expect(removeBlank(addBlank(undefined, r), r)).toEqual({ exclude: [{ range: r }] });
    expect(hasOverrides(undefined)).toBe(false);
    expect(hasOverrides(removed)).toBe(true);
  });

  it('finds whole words only, skipping occurrences that are already blanked', () => {
    const source = 'ATP synthase makes ATP. ATPase is different. ATP again.';
    expect(findInSource(source, 'ATP')).toEqual({ start: 0, end: 3 });
    expect(findInSource(source, 'ATP', [{ start: 0, end: 3 }])).toEqual({ start: 19, end: 22 });
    expect(findInSource(source, 'ATP', [{ start: 0, end: 3 }, { start: 19, end: 22 }])).toEqual({ start: 45, end: 48 });
    expect(findInSource(source, 'synthase  makes')).toEqual({ start: 4, end: 18 });
    expect(findInSource(source, 'missing')).toBeNull();
    expect(findInSource(source, '  ')).toBeNull();
  });

  it('skips occurrences inside code fences, inline code, math and link destinations', () => {
    const fenced = '```\nreturn value\n```\n\nThe return value matters here.';
    expect(findInSource(fenced, 'return value')).toEqual({ start: fenced.indexOf('The return') + 4, end: fenced.indexOf('The return') + 16 });
    const inline = 'Run `git commit` now. Then git commit again.';
    expect(findInSource(inline, 'git commit')).toEqual({ start: inline.indexOf('Then git') + 5, end: inline.indexOf('Then git') + 15 });
    const math = 'The formula $x + return$ is here. The return of kings.';
    expect(findInSource(math, 'return')).toEqual({ start: math.indexOf('The return') + 4, end: math.indexOf('The return') + 10 });
    const linked = 'See [the guide](https://example.com/photosynthesis).\nPlants use photosynthesis daily.';
    expect(findInSource(linked, 'photosynthesis')).toEqual({ start: linked.indexOf('use photosynthesis') + 4, end: linked.indexOf('use photosynthesis') + 18 });
    expect(findInSource('```\nonly here\n```', 'only')).toBeNull();
  });

  it('keeps typed answers for blanks whose range survives a regenerate', () => {
    const before = [makeBlank('BL1', { range: { start: 0, end: 3 } }), makeBlank('BL2', { range: { start: 10, end: 14 } })];
    const after = [makeBlank('BLx', { range: { start: 10, end: 14 } }), makeBlank('BLy', { range: { start: 20, end: 25 } })];
    expect(carryAnswers(before, { BL1: 'one', BL2: 'two' }, after)).toEqual({ BLx: 'two', BLy: '' });
  });
});
