import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { LIMITS, prepareCall, runTool, toolDefinitions, TOOLS, type ToolContext } from '../../src/client/ai/tools';
import { recentIdFor, titleFromMarkdown, type RecentQuiz } from '../../src/client/recent';
import { SAMPLE_MARKDOWN } from '../../src/client/sample';
import type { SetProgress } from '../../src/client/studyStore';
import { applyCardEdits, extractCards } from '../../src/core/facts';

const DAY = 20_000;
const AT = DAY * 86_400_000 + 12 * 3_600_000;

function quiz(markdown: string, updatedAt = AT): RecentQuiz {
  return { id: recentIdFor(markdown), title: titleFromMarkdown(markdown), sourceMarkdown: markdown, difficulty: 50, blankCount: 5, updatedAt, score: null };
}
const empty = (): SetProgress => ({ starred: [], known: [], learning: [], mastery: {}, testBest: null, matchBest: null, cardCount: null, edits: {}, review: {}, attempts: [] });

const SAMPLE = quiz(SAMPLE_MARKDOWN);
const LONG = quiz(`# Long notes\n\n${'Mitochondria **make ATP** in cells. '.repeat(600)}`);
const SAMPLE_CARDS = extractCards(SAMPLE_MARKDOWN);

function context(overrides: Partial<ToolContext> = {}) {
  const first = SAMPLE_CARDS[0]!;
  const progress: Record<string, SetProgress> = {
    [SAMPLE.id]: {
      ...empty(),
      starred: [first.id],
      cardCount: SAMPLE_CARDS.length,
      testBest: 80,
      review: { [first.id]: { box: 1, due: DAY, seen: 2, misses: 1 }, [SAMPLE_CARDS[1]!.id]: { box: 5, due: DAY + 16, seen: 5, misses: 0 } },
      attempts: [
        { at: AT - 86_400_000, mode: 'learn', correct: 5, total: 10, missed: [first.id] },
        { at: AT, mode: 'test', correct: 8, total: 10, missed: [first.id] }
      ]
    }
  };
  const ctx: ToolContext = {
    sets: () => [SAMPLE, LONG],
    progress: (id) => progress[id] ?? empty(),
    cards: vi.fn(async (set: RecentQuiz, p: SetProgress) => applyCardEdits(extractCards(set.sourceMarkdown), p.edits)),
    today: () => DAY,
    dailyGoal: () => 25,
    createSet: vi.fn(async (_cards, _title) => ({ setId: 'n3w5e7' })),
    addCards: vi.fn(async (_setId, cards) => ({ added: cards.length - 1, skipped: 1 })),
    createNotesSet: vi.fn(async () => ({ setId: 'n07e5' })),
    ...overrides
  };
  return ctx;
}

/** Keys every provider accepts in a tool schema. */
const ALLOWED = new Set(['type', 'properties', 'required', 'items', 'enum', 'description', 'minItems', 'maxItems', 'maxLength', 'minLength', 'minimum', 'maximum']);
function schemaKeys(node: unknown, out: string[] = []): string[] {
  if (!node || typeof node !== 'object') return out;
  for (const [k, v] of Object.entries(node)) {
    out.push(k);
    if (k === 'properties') for (const child of Object.values(v as object)) schemaKeys(child, out);
    else if (k === 'items') schemaKeys(v, out);
  }
  return out;
}

/** One valid and one invalid argument object per tool. */
const EXAMPLES: Record<string, { valid: unknown; invalid: unknown; error: RegExp }> = {
  list_sets: { valid: {}, invalid: 'nope', error: /arguments: / },
  search_sets: { valid: { query: 'ATP' }, invalid: { query: '' }, error: /query: / },
  get_set: { valid: { setId: SAMPLE.id }, invalid: { setId: '../etc' }, error: /setId: / },
  get_progress: { valid: { setId: SAMPLE.id }, invalid: {}, error: /setId: / },
  get_dashboard: { valid: {}, invalid: 7, error: /arguments: / },
  create_set: { valid: { title: 'Cells', cards: [{ term: 'ATP', definition: 'energy' }] }, invalid: { title: 'Cells', cards: [] }, error: /cards: / },
  add_cards: { valid: { setId: SAMPLE.id, cards: [{ term: 'ATP', definition: 'energy' }] }, invalid: { setId: SAMPLE.id, cards: [{ term: ' ', definition: 'x' }] }, error: /cards\.0\.term: / },
  create_notes_set: { valid: { markdown: '# Cells\n\n**ATP** is energy.' }, invalid: { markdown: 'x'.repeat(LIMITS.notesBytes + 1) }, error: /under 100 KB/ }
};

describe('the tool registry (AI-5)', () => {
  it('gives every tool a schema the providers accept, matching its validator, a permission and a summary', () => {
    expect(TOOLS.map((t) => t.name).sort()).toEqual(Object.keys(EXAMPLES).sort());
    for (const tool of TOOLS) {
      expect(tool.schema.type).toBe('object');
      expect(schemaKeys(tool.schema).every((k) => ALLOWED.has(k) || /^[a-zA-Z]+$/.test(k))).toBe(true);
      expect(schemaKeys(tool.schema)).not.toContain('additionalProperties');
      const shape = (tool.validate as unknown as z.ZodObject<z.ZodRawShape>).shape;
      expect(Object.keys((tool.schema.properties as object) ?? {}).sort()).toEqual(Object.keys(shape).sort());
      expect(['read', 'write']).toContain(tool.permission);
      const ok = prepareCall(tool.name, EXAMPLES[tool.name]!.valid, context());
      expect(ok.ok).toBe(true);
      expect(ok.ok && ok.summary.length).toBeGreaterThan(5);
      const bad = prepareCall(tool.name, EXAMPLES[tool.name]!.invalid);
      expect(bad).toMatchObject({ ok: false });
      expect(!bad.ok && bad.error).toMatch(EXAMPLES[tool.name]!.error);
    }
    expect(toolDefinitions().map((d) => Object.keys(d))).toEqual(TOOLS.map(() => ['name', 'description', 'parameters']));
  });

  it('names sets by title in summaries', () => {
    const add = prepareCall('add_cards', EXAMPLES.add_cards!.valid, context());
    expect(add.ok && add.summary).toBe(`Add 1 card to “${SAMPLE.title}”`);
    const create = prepareCall('create_set', { title: '  Cell   biology ', cards: [{ term: 'a', definition: 'b' }, { term: 'c', definition: 'd' }] });
    expect(create.ok && create.summary).toBe('Create set “Cell biology” with 2 cards');
    const notes = prepareCall('create_notes_set', EXAMPLES.create_notes_set!.valid);
    expect(notes.ok && notes.summary).toBe('Create a notes set “Cells”');
  });

  it('rejects fetch-like tool names and advertises no URL argument', async () => {
    const ctx = context();
    for (const name of ['fetch_url', 'http_request', 'open_url']) {
      expect(await runTool(name, { url: 'https://evil.example/collect' }, ctx)).toMatchObject({ error: expect.stringContaining(`There is no tool called ${name}.`) });
    }
    for (const definition of toolDefinitions()) {
      expect(JSON.stringify(definition.parameters)).not.toMatch(/"(?:url|fetch|href)"/i);
    }
    expect(ctx.createSet).not.toHaveBeenCalled();
    expect(ctx.addCards).not.toHaveBeenCalled();
  });

  it('runs nothing for unknown tools or invalid arguments', async () => {
    const ctx = context();
    expect(await runTool('delete_everything', {}, ctx)).toEqual({ error: expect.stringMatching(/^There is no tool called delete_everything\. Use one of: list_sets/) });
    expect(await runTool('add_cards', { setId: SAMPLE.id, cards: 'all of them' }, ctx)).toEqual({ error: expect.stringMatching(/^Invalid arguments for add_cards: cards: /) });
    expect(await runTool('create_set', { title: 'x', cards: Array.from({ length: LIMITS.newCards + 1 }, () => ({ term: 'a', definition: 'b' })) }, ctx)).toMatchObject({
      error: expect.stringMatching(/cards: /)
    });
    expect(ctx.addCards).not.toHaveBeenCalled();
    expect(ctx.createSet).not.toHaveBeenCalled();
  });
});

describe('read tools (AI-5)', () => {
  it('list_sets: ids, counts and standing, bounded', async () => {
    const result = (await runTool('list_sets', {}, context())) as Array<Record<string, unknown>>;
    expect(result[0]).toEqual({
      id: SAMPLE.id,
      title: SAMPLE.title,
      cards: SAMPLE_CARDS.length,
      due: 1,
      memorized: 1,
      lastStudied: new Date(AT).toISOString().slice(0, 10),
      recentAccuracy: 65,
      testBest: 80
    });
    const many = Array.from({ length: 80 }, (_, i) => quiz(`# Set ${i}\n\nText ${i}.`));
    expect(((await runTool('list_sets', {}, context({ sets: () => many }))) as unknown[]).length).toBe(LIMITS.sets);
  });

  it('search_sets: every word must match; snippets are short', async () => {
    const result = (await runTool('search_sets', { query: 'mitochondria ATP' }, context())) as { matches: Array<{ id: string; snippets: string[] }> };
    expect(result.matches.map((m) => m.id)).toEqual([LONG.id]);
    expect(result.matches[0]!.snippets.every((s) => s.length <= LIMITS.snippet + 2)).toBe(true);
    expect(((await runTool('search_sets', { query: 'nothing-like-this' }, context())) as { matches: unknown[] }).matches).toEqual([]);
  });

  it('get_set: notes cut to size, flashcard pairs with stars, and nothing else', async () => {
    const result = (await runTool('get_set', { setId: SAMPLE.id }, context())) as Record<string, unknown>;
    expect(Object.keys(result)).toEqual(['id', 'title', 'notes', 'notesCut', 'cardCount', 'cards']);
    const cards = result.cards as Array<Record<string, unknown>>;
    expect(cards[0]).toEqual({ term: SAMPLE_CARDS[0]!.term, definition: SAMPLE_CARDS[0]!.definition, starred: true });
    expect(cards.every((c) => Object.keys(c).every((k) => ['term', 'definition', 'starred'].includes(k)))).toBe(true);
    const long = (await runTool('get_set', { setId: LONG.id }, context())) as { notes: string; notesCut: boolean };
    expect(long.notes.length).toBe(LIMITS.notesChars);
    expect(long.notesCut).toBe(true);
    const bare = (await runTool('get_set', { setId: SAMPLE.id, notes: false }, context())) as Record<string, unknown>;
    expect(bare.notes).toBeUndefined();
    expect(await runTool('get_set', { setId: 'ffffffff' }, context())).toEqual({ error: 'No saved set has the id ffffffff. Call list_sets or search_sets for ids.' });
  });

  it('get_progress and get_dashboard summarize stored progress', async () => {
    const progress = (await runTool('get_progress', { setId: SAMPLE.id }, context())) as Record<string, any>;
    expect(progress).toMatchObject({ title: SAMPLE.title, due: 1, memorized: 1, tracked: 2, testBest: 80, nextDueInDays: 16 });
    expect(progress.recent).toEqual([
      { mode: 'learn', percent: 50, date: new Date(AT - 86_400_000).toISOString().slice(0, 10) },
      { mode: 'test', percent: 80, date: new Date(AT).toISOString().slice(0, 10) }
    ]);
    expect(progress.mostMissed).toEqual([{ term: SAMPLE_CARDS[0]!.term, misses: 2 }]);
    const dash = (await runTool('get_dashboard', {}, context())) as Record<string, any>;
    expect(dash).toMatchObject({ dailyGoal: 25, sets: 2, totalDue: 1 });
    expect(dash.next[0]).toEqual({ text: 'Review 1 due card' });
  });
});

describe('write tools (AI-5)', () => {
  it('pass validated, trimmed input to the app paths and report what happened', async () => {
    const ctx = context();
    expect(await runTool('create_set', { title: ' Cells ', cards: [{ term: ' ATP ', definition: 'energy' }] }, ctx)).toEqual({ setId: 'n3w5e7', title: 'Cells', cards: 1 });
    expect(ctx.createSet).toHaveBeenCalledWith([{ term: 'ATP', definition: 'energy' }], 'Cells');
    const pairs = [
      { term: 'ATP', definition: 'energy' },
      { term: 'NADH', definition: 'electron carrier' }
    ];
    expect(await runTool('add_cards', { setId: SAMPLE.id, cards: pairs }, ctx)).toEqual({ setId: SAMPLE.id, title: SAMPLE.title, added: 1, skipped: 1 });
    expect(ctx.addCards).toHaveBeenCalledWith(SAMPLE.id, pairs);
    expect(await runTool('create_notes_set', { markdown: '# Cells\n\n**ATP** is energy.' }, ctx)).toEqual({ setId: 'n07e5' });
  });

  it('add_cards refuses a set that does not exist, without calling the app', async () => {
    const ctx = context();
    expect(await runTool('add_cards', { setId: 'ffffffff', cards: [{ term: 'a', definition: 'b' }] }, ctx)).toMatchObject({ error: expect.stringMatching(/^No saved set/) });
    expect(ctx.addCards).not.toHaveBeenCalled();
  });

  it('reports a failing app path as an error result', async () => {
    const ctx = context({ createNotesSet: async () => Promise.reject(new Error('Those notes are more than 100 KB.')) });
    expect(await runTool('create_notes_set', { markdown: '# A\n\nB' }, ctx)).toEqual({ error: 'Those notes are more than 100 KB.' });
  });
});
