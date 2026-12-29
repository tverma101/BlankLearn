import { describe, expect, it } from 'vitest';
import { OLD_SAMPLE_MARKDOWN, SAMPLE_MARKDOWN } from '../../src/client/sample';
import {
  diffRecent,
  loadPickUpHidden,
  loadRecent,
  mergeRecent,
  parseRecent,
  recentIdFor,
  recordRecentScore,
  savedSample,
  saveRecent,
  titleFromMarkdown,
  upsertRecent,
  type RecentQuiz
} from '../../src/client/recent';

const entry = (sourceMarkdown: string, difficulty = 45) => ({ sourceMarkdown, difficulty, blankCount: 3 });

describe('titleFromMarkdown', () => {
  it('uses the first heading as plain text', () => {
    expect(titleFromMarkdown('Intro line\n\n## $\\text{NADH}$ vs. **NADP**')).toBe('NADH vs. NADP');
  });

  it('keeps a heading-ending # that is not a closing sequence', () => {
    expect(titleFromMarkdown('# C#\n\nBody')).toBe('C#');
    expect(titleFromMarkdown('# Closing ###\n\nBody')).toBe('Closing');
  });

  it('falls back to the first six words', () => {
    expect(titleFromMarkdown('The Krebs cycle runs in the mitochondrial matrix.')).toBe('The Krebs cycle runs in the…');
  });

  it('ignores headings inside code fences', () => {
    expect(titleFromMarkdown('```\n# not a title\n```\n\n## Real heading\n\nx')).toBe('Real heading');
    expect(titleFromMarkdown('```\n# code only\n```\n\nPlain words follow here.')).toBe('Plain words follow here.');
  });

  it('skips YAML and TOML front matter comments when finding the title', () => {
    expect(titleFromMarkdown('---\ntitle: Cells\n# metadata comment\n---\n# Cells\n\nBody.')).toBe('Cells');
    expect(titleFromMarkdown('+++\ntitle = "Cells"\n# metadata comment\n+++\n\nPlain body.')).toBe('Plain body.');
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
    const originalId = list.find((r) => r.title === 'Notes 3')?.id;
    list = upsertRecent(list, entry('# Notes 3'), 100);
    expect(list[0].title).toBe('Notes 3');
    expect(list.filter((r) => r.id === originalId)).toHaveLength(1);
  });

  it('drops the kept score when manual blank picks change the blank count', () => {
    let list = upsertRecent([], entry('# A'), 1);
    list = recordRecentScore(list, list[0].id, { correct: 2, total: 4 }, 2);
    const repicked = { ...entry('# A'), blankCount: 2 };
    expect(upsertRecent(list, repicked, 3)[0].score).toBeNull();
  });

  it('keeps the score at the same difficulty and drops it at a new one', () => {
    let list = upsertRecent([], entry('# A'), 1);
    list = recordRecentScore(list, list[0].id, { correct: 2, total: 4 }, 2);
    expect(upsertRecent(list, entry('# A'), 3)[0].score).toEqual({ correct: 2, total: 4 });
    expect(upsertRecent(list, entry('# A', 80), 3)[0].score).toBeNull();
  });


  it('keeps a random id when notes are edited, while an identical paste reuses its set (#276)', () => {
    const first = upsertRecent([], entry('# A'), 1);
    const id = first[0].id;
    expect(id).not.toBe(recentIdFor('# A'));
    expect(id).toMatch(/^[a-z0-9]{6,24}$/);

    const edited = upsertRecent(first, { ...entry('# A edited'), id }, 2);
    expect(edited).toHaveLength(1);
    expect(edited[0].id).toBe(id);
    expect(edited[0].sourceMarkdown).toBe('# A edited');

    const repasted = upsertRecent(edited, entry('# A edited'), 3);
    expect(repasted).toHaveLength(1);
    expect(repasted[0].id).toBe(id);
  });

  it('migrates hash ids, progress, note links, hidden pickups and stored answers once (#276)', () => {
    const source = '# Legacy';
    const legacy = recentIdFor(source);
    const values = new Map<string, string>([
      [
        'blanklearn:recent:v1',
        JSON.stringify([
          { id: legacy, title: 'Legacy', sourceMarkdown: source, difficulty: 45, blankCount: 2, updatedAt: 1, score: null }
        ])
      ],
      [`blanklearn:set:v1:${legacy}`, '{"starred":[]}'],
      ['blanklearn:pickup-hidden:v1', JSON.stringify([legacy])],
      ['blanklearn:notes:v1', JSON.stringify([{ id: 'note01', setId: legacy }])],
      ['blanklearn:chat:v2', JSON.stringify([{ id: 'chat01', setId: legacy }])],
      [
        'blanklearn:v1',
        JSON.stringify({ version: 1, setId: legacy, answersBySet: { [legacy]: { answers: { BL000001: 'x' }, blanks: [] } } })
      ]
    ]);
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key)
    };

    const migrated = loadRecent(storage);
    const id = migrated[0]?.id;
    expect(id).toBeTruthy();
    expect(id).not.toBe(legacy);
    expect(migrated[0]?.legacyId).toBe(legacy);
    expect(values.get(`blanklearn:set:v1:${id}`)).toBe('{"starred":[]}');
    expect(values.has(`blanklearn:set:v1:${legacy}`)).toBe(false);
    expect(JSON.parse(values.get('blanklearn:pickup-hidden:v1')!)).toEqual([id]);
    expect(JSON.parse(values.get('blanklearn:notes:v1')!)[0].setId).toBe(id);
    expect(JSON.parse(values.get('blanklearn:chat:v2')!)[0].setId).toBe(id);
    const session = JSON.parse(values.get('blanklearn:v1')!);
    expect(session.setId).toBe(id);
    expect(Object.keys(session.answersBySet)).toEqual([id]);

    // The old link can still be resolved after migration, and a companion key
    // restored or refused after the first pass is remapped on a later load.
    expect(migrated.find((row) => row.legacyId === legacy)?.id).toBe(id);
    values.delete(`blanklearn:set:v1:${id}`);
    values.set(`blanklearn:set:v1:${legacy}`, '{"starred":["card_0000000000000001"]}');
    expect(loadRecent(storage)[0]?.id).toBe(id);
    expect(values.get(`blanklearn:set:v1:${id}`)).toBe('{"starred":["card_0000000000000001"]}');
    expect(values.has(`blanklearn:set:v1:${legacy}`)).toBe(false);
  });

  it('merges old and new progress when a migration retry finds both', () => {
    const legacy = recentIdFor('# Legacy');
    const id = 'mxjcp000abcde';
    const values = new Map<string, string>([
      [
        'blanklearn:recent:v1',
        JSON.stringify([
          { id, legacyId: legacy, title: 'Legacy', sourceMarkdown: '# Legacy', difficulty: 45, blankCount: 2, updatedAt: 1, score: null }
        ])
      ],
      [`blanklearn:set:v1:${legacy}`, JSON.stringify({ starred: ['card_0000000000000001'], mastery: { card_0000000000000003: 0 } })],
      [`blanklearn:set:v1:${id}`, JSON.stringify({ starred: ['card_0000000000000002'], mastery: { card_0000000000000003: 3 } })]
    ]);
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key)
    };

    expect(loadRecent(storage)[0]?.id).toBe(id);
    const merged = JSON.parse(values.get(`blanklearn:set:v1:${id}`)!);
    expect(merged.starred).toEqual(['card_0000000000000001', 'card_0000000000000002']);
    // The copy under the new id is newer, so its mastery wins over the stale legacy copy.
    expect(merged.mastery).toEqual({ card_0000000000000003: 3 });
  });

  it('keeps a later review saved under the legacy id by a tab still running old code', () => {
    const legacy = recentIdFor('# Legacy');
    const id = 'mxjcp000abcde';
    const item = (seen: number, due: number, lastReview: number) => ({
      box: 2,
      due,
      seen,
      misses: 0,
      fsrs: { stability: 2, difficulty: 5, due, lastReview, reviews: seen, lapses: 0 }
    });
    const values = new Map<string, string>([
      [
        'blanklearn:recent:v1',
        JSON.stringify([
          { id, legacyId: legacy, title: 'Legacy', sourceMarkdown: '# Legacy', difficulty: 45, blankCount: 2, updatedAt: 1, score: null }
        ])
      ],
      // The old tab answered card 1 on a later day; card 2 was last reviewed later
      // under the new id although the legacy copy counts more reviews; card 3's
      // order is unknown (same day), so the new id's copy stays.
      [
        `blanklearn:set:v1:${legacy}`,
        JSON.stringify({ review: { card_0000000000000001: item(1, 30, 12), card_0000000000000002: item(4, 10, 9), card_0000000000000003: item(5, 40, 11) } })
      ],
      [
        `blanklearn:set:v1:${id}`,
        JSON.stringify({ review: { card_0000000000000001: item(3, 20, 11), card_0000000000000002: item(1, 20, 10), card_0000000000000003: item(1, 15, 11) } })
      ]
    ]);
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key)
    };
    loadRecent(storage);
    const review = JSON.parse(values.get(`blanklearn:set:v1:${id}`)!).review;
    expect(review.card_0000000000000001).toMatchObject({ seen: 1, due: 30 });
    expect(review.card_0000000000000002).toMatchObject({ seen: 1, due: 20 });
    expect(review.card_0000000000000003).toMatchObject({ seen: 1, due: 15 });
    expect(values.has(`blanklearn:set:v1:${legacy}`)).toBe(false);
    expect(values.has(`blanklearn:set:v1:${legacy}`)).toBe(false);
  });

  it('never deletes progress for a row whose legacy id is its own id', () => {
    const legacy = recentIdFor('# Legacy');
    const values = new Map<string, string>([
      [
        'blanklearn:recent:v1',
        JSON.stringify([
          { id: legacy, legacyId: legacy, title: 'Legacy', sourceMarkdown: '# Legacy', difficulty: 45, blankCount: 2, updatedAt: 1, score: null }
        ])
      ],
      [`blanklearn:set:v1:${legacy}`, '{"starred":[]}']
    ]);
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key)
    };
    loadRecent(storage);
    expect(values.get(`blanklearn:set:v1:${legacy}`)).toBe('{"starred":[]}');
  });

  it('never orders reviews by the estimated day of a pre-FSRS schedule', () => {
    const legacy = recentIdFor('# Legacy');
    const id = 'mxjcp000abcde';
    const real = { box: 2, due: 103, seen: 2, misses: 0, fsrs: { stability: 3, difficulty: 5, due: 103, lastReview: 100, reviews: 2, lapses: 0 } };
    const values = new Map<string, string>([
      [
        'blanklearn:recent:v1',
        JSON.stringify([
          { id, legacyId: legacy, title: 'Legacy', sourceMarkdown: '# Legacy', difficulty: 45, blankCount: 2, updatedAt: 1, score: null }
        ])
      ],
      // Card 1: hydrating the box-only row estimates day 101, after the real day-100 review.
      // Card 2: the new copy is the untouched original; the old tab has since missed the card.
      [
        `blanklearn:set:v1:${legacy}`,
        JSON.stringify({ review: { card_0000000000000001: { box: 2, due: 102, seen: 1, misses: 0 }, card_0000000000000002: { box: 1, due: 101, seen: 3, misses: 1 } } })
      ],
      [
        `blanklearn:set:v1:${id}`,
        JSON.stringify({ review: { card_0000000000000001: real, card_0000000000000002: { box: 2, due: 102, seen: 2, misses: 0 } } })
      ]
    ]);
    loadRecent({
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key)
    });
    const review = JSON.parse(values.get(`blanklearn:set:v1:${id}`)!).review;
    expect(review.card_0000000000000001).toMatchObject({ seen: 2, due: 103 });
    expect(review.card_0000000000000002).toMatchObject({ seen: 3, due: 101, misses: 1 });
  });

  it('keeps a legacy sample row when it holds progress that would otherwise be lost', () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key)
    };
    const row = { id: 'abc12345', legacyId: 'deadbeef', title: 'Sample', sourceMarkdown: SAMPLE_MARKDOWN, difficulty: 45, blankCount: 3, updatedAt: 1, score: null };
    saveRecent([row], storage);
    values.set(`blanklearn:set:v1:${row.id}`, JSON.stringify({ starred: ['card_0000000000000001'] }));
    expect(loadRecent(storage).map((item) => item.id)).toEqual([row.id]);
    values.set(`blanklearn:set:v1:${row.id}`, JSON.stringify({}));
    expect(loadRecent(storage)).toEqual([]);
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
    expect(deletes).toEqual([ab.find((r) => r.title === 'A')?.id]);
    expect(mergeRecent(stored, upserts, deletes).map((r) => r.title)).toEqual(['D', 'C', 'B']);
  });

  it('replaces a stored row with this tab\'s newer copy', () => {
    const stored = upsertRecent([], entry('# A'), 1);
    const scored = recordRecentScore(stored, stored[0].id, { correct: 1, total: 2 }, 5);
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

describe('savedSample', () => {
  it('finds a copy started from the sample as it was before it had topics', () => {
    const list = upsertRecent(upsertRecent([], entry('# Mine\n\nNotes.'), 1), entry(OLD_SAMPLE_MARKDOWN), 2);
    expect(savedSample(list)?.sourceMarkdown).toBe(OLD_SAMPLE_MARKDOWN);
    expect(savedSample(upsertRecent(list, entry(SAMPLE_MARKDOWN), 3))?.sourceMarkdown).toBe(SAMPLE_MARKDOWN);
    expect(savedSample([])).toBeUndefined();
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
