import { describe, expect, it } from 'vitest';
import {
  MAX_RECENT,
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

  it('clips long titles and names empty notes', () => {
    expect(titleFromMarkdown(`# ${'x'.repeat(100)}`)).toHaveLength(60);
    expect(titleFromMarkdown('  \n ')).toBe('Untitled notes');
  });
});

describe('upsertRecent', () => {
  it('moves a repeat to the front without duplicating it, capped at MAX_RECENT', () => {
    let list: RecentQuiz[] = [];
    for (let i = 0; i < MAX_RECENT + 2; i += 1) list = upsertRecent(list, entry(`# Notes ${i}`), i);
    expect(list).toHaveLength(MAX_RECENT);
    list = upsertRecent(list, entry('# Notes 3'), 100);
    expect(list[0].title).toBe('Notes 3');
    expect(list.filter((r) => r.id === recentIdFor('# Notes 3'))).toHaveLength(1);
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

describe('parseRecent', () => {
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

  it('skips invalid entries, clamps difficulty and sorts newest first', () => {
    const good = upsertRecent([], entry('# Good', 140), 5)[0];
    const older = upsertRecent([], entry('# Older'), 1)[0];
    const raw = JSON.stringify([older, { id: 'x', title: 'Bad' }, { ...good, sourceMarkdown: '  ' }, good]);
    const parsed = parseRecent(raw);
    expect(parsed.map((r) => r.title)).toEqual(['Good', 'Older']);
    expect(parsed[0].difficulty).toBe(100);
  });
});
