import { describe, expect, it } from 'vitest';
import {
  diffRecent,
  loadPickUpHidden,
  mergeRecent,
  parseRecent,
  recentIdFor,
  recordRecentScore,
  titleFromMarkdown,
  upsertRecent,
  type RecentQuiz
} from '../../src/client/recent';

const entry = (sourceMarkdown: string, difficulty = 45) => ({ sourceMarkdown, difficulty, blankCount: 3 });

describe('titleFromMarkdown', () => {
  it('uses the first heading as plain text', () => {
    expect(titleFromMarkdown('Intro line\n\n## $\\text{NADH}$ vs. **NADP**')).toBe('NADH vs. NADP');
  });

  it('falls back to the first six words', () => {
    expect(titleFromMarkdown('The Krebs cycle runs in the mitochondrial matrix.')).toBe('The Krebs cycle runs in the…');
  });

  it('ignores headings inside code fences', () => {
    expect(titleFromMarkdown('```\n# not a title\n```\n\n## Real heading\n\nx')).toBe('Real heading');
    expect(titleFromMarkdown('```\n# code only\n```\n\nPlain words follow here.')).toBe('Plain words follow here.');
  });

  it('clips long titles and names empty notes', () => {
    expect(titleFromMarkdown(`# ${'x'.repeat(100)}`)).toHaveLength(60);
    expect(titleFromMarkdown('  \n ')).toBe('Untitled notes');
  });
});

describe('upsertRecent', () => {
  it('moves a repeat to the front without duplicating it, and keeps every set (#191)', () => {
    let list: RecentQuiz[] = [];
    for (let i = 0; i < 52; i += 1) list = upsertRecent(list, entry(`# Notes ${i}`), i);
    expect(list).toHaveLength(52);
    list = upsertRecent(list, entry('# Notes 3'), 100);
    expect(list[0].title).toBe('Notes 3');
    expect(list.filter((r) => r.id === recentIdFor('# Notes 3'))).toHaveLength(1);
  });

  it('drops the kept score when manual blank picks change the blank count', () => {
    let list = upsertRecent([], entry('# A'), 1);
    list = recordRecentScore(list, '# A', { correct: 2, total: 4 }, 2);
    const repicked = { ...entry('# A'), blankCount: 2 };
    expect(upsertRecent(list, repicked, 3)[0].score).toBeNull();
  });

  it('keeps the score at the same difficulty and drops it at a new one', () => {
    let list = upsertRecent([], entry('# A'), 1);
    list = recordRecentScore(list, '# A', { correct: 2, total: 4 }, 2);
    expect(upsertRecent(list, entry('# A'), 3)[0].score).toEqual({ correct: 2, total: 4 });
    expect(upsertRecent(list, entry('# A', 80), 3)[0].score).toBeNull();
  });

  it('ignores scores for notes that are not listed', () => {
    const list = upsertRecent([], entry('# A'), 1);
    expect(recordRecentScore(list, '# B', { correct: 1, total: 1 }, 2)).toEqual(list);
  });
});

describe('diffRecent and mergeRecent (#192)', () => {
  it('applies only this tab\'s upserts and deletions to the stored list', () => {
    const a = upsertRecent([], entry('# A'), 1);
    const ab = upsertRecent(a, entry('# B'), 2);
    // This tab still sees only A and B; another tab has since saved C.
    const stored = upsertRecent(ab, entry('# C'), 3);
    const after = upsertRecent(ab, entry('# D'), 4).filter((r) => r.title !== 'A');
    const { upserts, deletes } = diffRecent(ab, after);
    expect(upserts.map((r) => r.title)).toEqual(['D']);
    expect(deletes).toEqual([recentIdFor('# A')]);
    expect(mergeRecent(stored, upserts, deletes).map((r) => r.title)).toEqual(['D', 'C', 'B']);
  });

  it('replaces a stored row with this tab\'s newer copy', () => {
    const stored = upsertRecent([], entry('# A'), 1);
    const scored = recordRecentScore(stored, '# A', { correct: 1, total: 2 }, 5);
    const { upserts, deletes } = diffRecent(stored, scored);
    expect(mergeRecent(stored, upserts, deletes)).toEqual(scored);
  });
});

describe('parseRecent', () => {
  it('loads a stored Library of more than 50 sets in full (#191)', () => {
    let list: RecentQuiz[] = [];
    for (let i = 0; i < 75; i += 1) list = upsertRecent(list, entry(`# Notes ${i}`), i);
    expect(parseRecent(JSON.stringify(list))).toHaveLength(75);
  });

  it('returns [] for missing or malformed storage', () => {
    expect(parseRecent(null)).toEqual([]);
    expect(parseRecent('{nope')).toEqual([]);
    expect(parseRecent('{"a":1}')).toEqual([]);
  });

  it('drops saved override ranges that no longer fit the notes, keeping valid ones', () => {
    const source = 'Coffee serves energy.';
    const raw = JSON.stringify([
      {
        id: recentIdFor(source),
        title: 'Coffee',
        sourceMarkdown: source,
        difficulty: 50,
        blankCount: 1,
        updatedAt: 1,
        score: null,
        overrides: {
          include: [{ range: { start: 0, end: 6 } }, { range: { start: 999, end: 1002 } }],
          exclude: [{ range: { start: 7, end: 13 } }]
        }
      }
    ]);
    expect(parseRecent(raw)[0]?.overrides).toEqual({
      include: [{ range: { start: 0, end: 6 } }],
      exclude: [{ range: { start: 7, end: 13 } }]
    });
  });

  it('skips entries with numbers JSON overflowed (1e999) and clears impossible scores', () => {
    const overflowing =
      '{"id":"bbbbbbbb","title":"Overflow","sourceMarkdown":"# Overflow","difficulty":45,"blankCount":1e999,"updatedAt":20,"score":null}';
    const impossible = {
      id: 'aaaaaaaa',
      title: 'Impossible',
      sourceMarkdown: '# Impossible',
      difficulty: 45,
      blankCount: 2,
      updatedAt: 10,
      score: { correct: 5, total: 2 }
    };
    const parsed = parseRecent(`[${overflowing},${JSON.stringify(impossible)}]`);
    expect(parsed.map((r) => r.title)).toEqual(['Impossible']);
    expect(parsed[0]?.score).toBeNull();
  });

  it('skips invalid entries, clamps difficulty and sorts newest first', () => {
    const good = upsertRecent([], entry('# Good', 140), 5)[0];
    const older = upsertRecent([], entry('# Older'), 1)[0];
    const raw = JSON.stringify([older, { id: 'x', title: 'Bad' }, { ...good, sourceMarkdown: '  ' }, good]);
    const parsed = parseRecent(raw);
    expect(parsed.map((r) => r.title)).toEqual(['Good', 'Older']);
    expect(parsed[0].difficulty).toBe(100);
  });
});

describe('Pick up hidden list (#216)', () => {
  it('reads stored lists defensively', () => {
    const store = (raw: string | null) => ({ getItem: () => raw, setItem: () => {}, removeItem: () => {} });
    expect(loadPickUpHidden(store(null))).toEqual([]);
    expect(loadPickUpHidden(store('["a","b"]'))).toEqual(['a', 'b']);
    expect(loadPickUpHidden(store('{nope'))).toEqual([]);
    expect(loadPickUpHidden(store('[1,"a"]'))).toEqual(['a']);
    expect(loadPickUpHidden(null)).toEqual([]);
  });
});
