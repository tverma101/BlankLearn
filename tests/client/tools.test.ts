import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { coerceToolArguments, describeIssues, findTool, LIMITS, prepareCall, runTool, toolDefinitions, TOOLS, type ToolContext } from '../../src/client/ai/tools';
import { SET_MODE_IDS } from '../../src/client/modes';
import { TOOLS_PROMPT } from '../../src/client/ai/chat';
import { recentIdFor, titleFromMarkdown, type RecentQuiz } from '../../src/client/recent';
import { FEEDBACK_MARKDOWN as SAMPLE_MARKDOWN } from '../fixtures/feedbackNotes';
import type { Folder } from '../../src/client/folders';
import type { Note } from '../../src/client/notes';
import type { Quiz, QuizQuestion } from '../../src/client/quizzes';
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
    moveSet: vi.fn(async () => true),
    folders: (): Folder[] => [{ id: 'folder001', name: 'Biology', parentId: null, createdAt: AT, updatedAt: AT, color: 'cobalt' }],
    notes: (): Note[] => [{ id: 'note00001', title: 'Cells', body: '# Cells\n\nATP is **energy** for the cell.', folderId: 'folder001', createdAt: AT, updatedAt: AT, setId: null }],
    quizzes: (): Quiz[] => [
      { id: 'quiz00001', title: 'Cells quiz', questions: [{ prompt: 'What makes ATP?', choices: ['Mitochondria', 'Nucleus'], answer: 0, why: '' }], folderId: null, createdAt: AT, updatedAt: AT, best: null, last: null }
    ],
    createFolder: vi.fn((name: string, parentId?: string | null): Folder => ({ id: 'folder002', name, parentId: parentId ?? null, createdAt: AT, updatedAt: AT, color: 'cobalt' })),
    createNote: vi.fn((input: { title: string; markdown: string; folderId?: string | null }): Note => ({
      id: 'note00002',
      title: input.title,
      body: input.markdown,
      folderId: input.folderId ?? null,
      createdAt: AT,
      updatedAt: AT,
      setId: null
    })),
    createQuiz: vi.fn((input: { title: string; questions: QuizQuestion[]; folderId?: string | null }): Quiz => ({
      id: 'quiz00002',
      title: input.title,
      questions: input.questions,
      folderId: input.folderId ?? null,
      createdAt: AT,
      updatedAt: AT,
      best: null,
      last: null
    })),
    moveItem: vi.fn(() => true),
    undoItem: vi.fn(() => true),
    setStarred: vi.fn(() => true),
    openRoute: vi.fn(() => true),
    offerChoices: vi.fn(() => true),
    setExamSettings: vi.fn(() => true),
    setDifficulty: vi.fn(() => true),
    appendQuizQuestions: vi.fn((quizId: string, questions: QuizQuestion[]) => ({
      quizId,
      title: 'Cells quiz',
      added: questions.length,
      total: 1 + questions.length,
      appended: questions.map((q) => ({ ...q, choices: [...q.choices] }))
    })),
    undoAppendQuizQuestions: vi.fn(() => true),
    setDailyGoal: vi.fn(() => true),
    linkNoteToSet: vi.fn(),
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
  create_notes_set: { valid: { markdown: '# Cells\n\n**ATP** is energy.' }, invalid: { markdown: 'x'.repeat(LIMITS.notesBytes + 1) }, error: /under 100 KB/ },
  list_library: { valid: {}, invalid: 'nope', error: /arguments: / },
  read_note: { valid: { noteId: 'note00001' }, invalid: { noteId: '../etc' }, error: /noteId: / },
  search: { valid: { query: 'energy' }, invalid: { query: '' }, error: /query: / },
  create_folder: { valid: { name: 'Chemistry' }, invalid: { name: '' }, error: /name: / },
  create_note: { valid: { title: 'Cells', markdown: '# Cells\n\nNotes.' }, invalid: { title: 'Cells' }, error: /markdown: / },
  create_quiz: {
    valid: { title: 'Cells quiz', questions: [{ prompt: 'What makes ATP?', choices: ['Mitochondria', 'Nucleus'], answer: 0 }] },
    invalid: { title: 'Cells quiz', questions: [{ prompt: 'Q?', choices: ['only one'], answer: 0 }] },
    error: /questions/
  },
  create_study_packs: {
    valid: {
      packs: [
        {
          folder: { name: 'Chapter 1' },
          note: { title: 'Chapter 1 notes', markdown: '# Chapter 1\n\nNotes.' },
          set: { title: 'Chapter 1 cards', cards: [{ term: 'ATP', definition: 'energy' }] },
          quiz: { title: 'Chapter 1 quiz', questions: [{ prompt: 'What makes ATP?', choices: ['Mitochondria', 'Nucleus'], answer: 0 }] }
        }
      ]
    },
    invalid: { packs: [] },
    error: /packs: /
  },
  move_to_folder: { valid: { kind: 'note', id: 'note00001', folderId: null }, invalid: { kind: 'set', id: 'nope/../x', folderId: null }, error: /id: / },
  list_cards: { valid: { setId: SAMPLE.id }, invalid: { setId: '../etc' }, error: /setId: / },
  read_quiz: { valid: { quizId: 'quiz00001' }, invalid: { quizId: '../etc' }, error: /quizId: / },
  list_due: { valid: {}, invalid: 'nope', error: /arguments: / },
  get_weak_spots: { valid: {}, invalid: { limit: 0 }, error: /limit: / },
  create_set_from_note: { valid: { noteId: 'note00001' }, invalid: { noteId: '../etc' }, error: /noteId: / },
  add_quiz_questions: {
    valid: { quizId: 'quiz00001', questions: [{ prompt: 'What makes ATP?', choices: ['Mitochondria', 'Nucleus'], answer: 0 }] },
    invalid: { quizId: 'quiz00001', questions: [{ prompt: 'Q?', choices: ['only one'], answer: 0 }] },
    error: /questions/
  },
  open_screen: { valid: { destination: '#/review' }, invalid: { destination: 'https://evil.example' }, error: /destination: / },
  offer_choices: {
    valid: { choices: [{ label: 'Quiz me' }, { label: 'Make flashcards', send: 'Make 10 flashcards' }] },
    invalid: { choices: [{ label: 'Only one' }] },
    error: /choices: /
  },
  star_cards: { valid: { setId: SAMPLE.id, cardIds: [SAMPLE_CARDS[0]!.id], starred: true }, invalid: { setId: SAMPLE.id, cardIds: ['nope'], starred: true }, error: /cardIds\.0: / },
  set_exam_plan: { valid: { kind: 'set', id: SAMPLE.id, examDate: '2027-01-15' }, invalid: { kind: 'set', id: SAMPLE.id, examCapacity: 0 }, error: /examCapacity: / },
  set_difficulty: { valid: { setId: SAMPLE.id, level: 'expert' }, invalid: { setId: SAMPLE.id, level: 'hard' }, error: /level: / },
  set_daily_goal: { valid: { goal: 30 }, invalid: { goal: 0 }, error: /goal: / },
  merge_sets: { valid: { setIds: [SAMPLE.id, LONG.id] }, invalid: { setIds: [SAMPLE.id] }, error: /setIds: / },
  duplicate_item: { valid: { kind: 'quiz', id: 'quiz00001' }, invalid: { kind: 'folder', id: 'quiz00001' }, error: /kind: / },
  memory: { valid: { action: 'add', target: 'user', content: 'Exam on 12 June' }, invalid: { action: 'add', target: 'user' }, error: /content/ },
  search_past_chats: { valid: { query: 'cells' }, invalid: { query: ' ' }, error: /query/ },
  create_presentation: { valid: { title: 'Cells', slides: [{ title: 'Mitochondria', bullets: ['Make ATP'] }] }, invalid: { title: 'Cells', slides: [] }, error: /slides: / },
  read_presentation: { valid: { deckId: 'deck0001' }, invalid: { deckId: '../x' }, error: /deckId: / }
};

describe('the tool registry (AI-5)', () => {
  it('gives every tool a schema the providers accept, matching its validator, a permission and a summary', () => {
    expect(TOOLS.map((t) => t.name).sort()).toEqual(Object.keys(EXAMPLES).sort());
    for (const tool of TOOLS) {
      expect(tool.schema.type).toBe('object');
      expect(schemaKeys(tool.schema).every((k) => ALLOWED.has(k) || /^[a-zA-Z]+$/.test(k))).toBe(true);
      expect(schemaKeys(tool.schema)).not.toContain('additionalProperties');
      const rawValidate = tool.validate as unknown as { shape?: z.ZodRawShape; _def?: { innerType?: unknown } };
      const shape = ((): z.ZodRawShape => {
        let current: unknown = rawValidate;
        while (current && typeof current === 'object') {
          const s = (current as { shape?: z.ZodRawShape }).shape;
          if (s) return s;
          current = (current as { _def?: { innerType?: unknown } })._def?.innerType;
        }
        return {};
      })();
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
    expect(await runTool('add_cards', { setId: SAMPLE.id, cards: 'all of them' }, ctx)).toEqual({
      error: expect.stringMatching(/^Invalid arguments for add_cards: cards must be a JSON array of objects, not a string/)
    });
    expect(await runTool('create_set', { title: 'x', cards: Array.from({ length: LIMITS.newCards + 1 }, () => ({ term: 'a', definition: 'b' })) }, ctx)).toMatchObject({
      error: expect.stringMatching(/cards: /)
    });
    // Past the cap the model is told to split the list, never silently trimmed.
    expect(await runTool('create_set', { title: 'x', cards: Array.from({ length: LIMITS.newCards + 1 }, () => ({ term: 'a', definition: 'b' })) }, ctx)).toMatchObject({
      error: expect.stringMatching(/200 cards.*split/i)
    });
    expect(ctx.addCards).not.toHaveBeenCalled();
    expect(ctx.createSet).not.toHaveBeenCalled();
  });
});

describe('lenient argument shapes', () => {
  const questions = [
    { prompt: 'Which is spelt right?', choices: ['separate', 'seperate'], answer: 0 },
    { prompt: 'Which is spelt right?', choices: ['occured', 'occurred'], answer: '1' }
  ];

  it('coerceToolArguments unwraps JSON strings by schema: whole object, nested arrays and choices, numbers and booleans', () => {
    const schema = findTool('create_quiz')!.schema;
    const whole = coerceToolArguments(JSON.stringify({ title: 'Spelling', questions }), schema) as { title: string; questions: unknown[] };
    expect(whole.title).toBe('Spelling');
    expect(Array.isArray(whole.questions)).toBe(true);
    const nested = coerceToolArguments(
      { title: 'Spelling', questions: JSON.stringify([{ prompt: 'p?', choices: JSON.stringify(['a', 'b']), answer: '1' }]) },
      schema
    ) as { questions: Array<{ choices: string[]; answer: number }> };
    expect(nested.questions[0]).toEqual({ prompt: 'p?', choices: ['a', 'b'], answer: '1' });
    const withNumbers = coerceToolArguments(
      { goal: '30' },
      findTool('set_daily_goal')!.schema
    ) as { goal: number };
    expect(withNumbers.goal).toBe(30);
    const withBoolean = coerceToolArguments(
      { setId: SAMPLE.id, notes: 'false' },
      findTool('get_set')!.schema
    ) as { notes: boolean };
    expect(withBoolean.notes).toBe(false);
  });

  it('coerceToolArguments leaves everything else alone and never invents fields', () => {
    const schema = findTool('create_quiz')!.schema;
    expect(coerceToolArguments({ questions: 'all of them' }, schema)).toEqual({ questions: 'all of them' });
    expect(coerceToolArguments({ goal: 'thirty' }, findTool('set_daily_goal')!.schema)).toEqual({ goal: 'thirty' });
    expect(coerceToolArguments({ goal: '30 things' }, findTool('set_daily_goal')!.schema)).toEqual({ goal: '30 things' });
    expect(coerceToolArguments({ setId: SAMPLE.id, notes: 'yes' }, findTool('get_set')!.schema)).toEqual({ setId: SAMPLE.id, notes: 'yes' });
    expect(coerceToolArguments({ title: 'Only a title' }, schema)).toEqual({ title: 'Only a title' });
    // A JSON object string where an array belongs is not coerced either.
    expect(coerceToolArguments({ questions: '{"prompt":"p?"}' }, schema)).toEqual({ questions: '{"prompt":"p?"}' });
    // The input is not mutated.
    const input = { title: 'Spelling', questions: JSON.stringify(questions) };
    coerceToolArguments(input, schema);
    expect(input.questions).toBe(JSON.stringify(questions));
  });

  it('prepareCall and runTool accept the shapes providers actually send', async () => {
    const prepared = prepareCall('create_quiz', JSON.stringify({ title: 'Spelling', questions }));
    expect(prepared.ok).toBe(true);
    const ctx = context();
    const saved = (await runTool('create_quiz', { title: 'Spelling', questions: JSON.stringify(questions) }, ctx)) as { questions: number };
    expect(saved.questions).toBe(2);
    expect(ctx.createQuiz).toHaveBeenCalledTimes(1);
    const goal = (await runTool('set_daily_goal', { goal: '12' }, ctx)) as { dailyGoal: number };
    expect(goal.dailyGoal).toBe(12);
    expect(ctx.setDailyGoal).toHaveBeenCalledWith(12);
  });

  it('describeIssues reports each path once, type before size, naming the shape to send', () => {
    const tool = findTool('create_quiz')!;
    const bad = { title: 'Spelling', questions: 'x'.repeat(150) };
    const failed = tool.validate.safeParse(bad);
    expect(failed.success).toBe(false);
    if (failed.success) return;
    const text = describeIssues(failed.error, tool.schema, bad);
    expect(text).toBe('questions must be a JSON array of objects, not a string');
    expect(text).not.toMatch(/too big/i);
    expect(text).not.toMatch(/shrink|drop/i);
    // Without the value, the received type still comes from the validator message.
    expect(describeIssues(failed.error, tool.schema)).toBe('questions must be a JSON array of objects, not a string');
    // A missing field names what to send.
    const missing = findTool('get_progress')!.validate.safeParse({});
    expect(missing.success).toBe(false);
    if (missing.success) return;
    expect(describeIssues(missing.error, findTool('get_progress')!.schema, {})).toMatch(/^setId: is required — send a string$/);
  });
});

describe('read tools (AI-5)', () => {
  it('list_sets: ids, counts and standing, bounded', async () => {
    const result = (await runTool('list_sets', {}, context())) as Array<Record<string, unknown>>;
    expect(result[0]).toEqual({
      id: SAMPLE.id,
      title: SAMPLE.title,
      folderId: null,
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
    expect(await runTool('create_set', { title: ' Cells ', cards: [{ term: ' ATP ', definition: 'energy' }] }, ctx)).toEqual({
      setId: 'n3w5e7',
      title: 'Cells',
      cards: 1,
      folderId: null,
      modesReady: []
    });
    expect(ctx.createSet).toHaveBeenCalledWith([{ term: 'ATP', definition: 'energy' }], 'Cells', null);
    const pairs = [
      { term: 'ATP', definition: 'energy' },
      { term: 'NADH', definition: 'electron carrier' }
    ];
    expect(await runTool('add_cards', { setId: SAMPLE.id, cards: pairs }, ctx)).toEqual({ setId: SAMPLE.id, title: SAMPLE.title, added: 1, skipped: 1 });
    expect(ctx.addCards).toHaveBeenCalledWith(SAMPLE.id, pairs);
    expect(await runTool('create_notes_set', { markdown: '# Cells\n\n**ATP** is energy.' }, ctx)).toEqual({ setId: 'n07e5', folderId: null, modesReady: [] });
    expect(ctx.createNotesSet).toHaveBeenCalledWith('# Cells\n\n**ATP** is energy.', null);
  });

  it('keeps the usable decoys a card came with, and never refuses a card over a bad one', async () => {
    const ctx = context({ addCards: vi.fn(async () => ({ added: 0, skipped: 1, decoys: 1 })) });
    const card = { term: 'Catabolism', definition: 'breaks molecules down' };
    const saved = [{ ...card, decoys: ['Anabolism', 'Metabolism'] }];
    await runTool('create_set', { title: 'Cells', cards: [{ ...card, decoys: ['Anabolism', 'catabolism', 5, '', 'Metabolism'] }] }, ctx);
    expect(ctx.createSet).toHaveBeenLastCalledWith(saved, 'Cells', null);
    for (const decoys of ['Anabolism', null, {}, []]) {
      expect(await runTool('create_set', { title: 'Cells', cards: [{ ...card, decoys }] }, ctx)).not.toHaveProperty('error');
      expect(ctx.createSet).toHaveBeenLastCalledWith([card], 'Cells', null);
    }
    // Sent again for a card the set has, only its decoys are new.
    expect(await runTool('add_cards', { setId: SAMPLE.id, cards: saved }, ctx)).toEqual({ setId: SAMPLE.id, title: SAMPLE.title, added: 0, skipped: 1, decoys: 1 });
    expect(ctx.addCards).toHaveBeenLastCalledWith(SAMPLE.id, saved);
    await runTool('create_study_packs', { packs: [{ set: { title: 'Cells', cards: saved } }] }, ctx);
    expect(ctx.createSet).toHaveBeenLastCalledWith(saved, 'Cells', null);
  });

  it('keeps a card\u2019s topic, and drops one that cannot be a group\u2019s name', async () => {
    const ctx = context();
    const card = { term: 'field', definition: 'a variable declared in a class' };
    for (const [topic, kept] of [[' Parts of a  class ', 'Parts of a class'], ['', undefined], [7, undefined], ['x'.repeat(61), undefined]] as const) {
      await runTool('create_set', { title: 'Java', cards: [{ ...card, topic }] }, ctx);
      expect(ctx.createSet).toHaveBeenLastCalledWith([kept ? { ...card, topic: kept } : card], 'Java', null);
    }
  });

  it('asks for decoys and a topic with every card, in each tool that makes cards', () => {
    for (const name of ['create_set', 'add_cards', 'create_study_packs']) {
      expect(JSON.stringify(findTool(name)!.schema)).toContain('"required":["term","definition","decoys","topic"]');
    }
  });

  it('passes a folder through, and refuses an unknown folder id', async () => {
    const ctx = context();
    expect(await runTool('create_set', { title: 'Cells', cards: [{ term: 'ATP', definition: 'energy' }], folderId: 'folder001' }, ctx)).toMatchObject({ folderId: 'folder001' });
    expect(ctx.createSet).toHaveBeenCalledWith([{ term: 'ATP', definition: 'energy' }], 'Cells', 'folder001');
    expect(await runTool('create_note', { title: 'X', markdown: 'Y', folderId: 'folder999' }, ctx)).toEqual({
      error: 'No folder has the id folder999. Call list_library for folder ids, or leave folderId out.'
    });
    expect(ctx.createNote).not.toHaveBeenCalled();
  });

  it('add_cards refuses a set that does not exist, without calling the app', async () => {
    const ctx = context();
    expect(await runTool('add_cards', { setId: 'ffffffff', cards: [{ term: 'a', definition: 'b' }] }, ctx)).toMatchObject({ error: expect.stringMatching(/^No saved set/) });
    expect(ctx.addCards).not.toHaveBeenCalled();
  });

  it('bounds a single note like the notes-set and study-pack note tools', async () => {
    const ctx = context();
    const huge = 'x'.repeat(500_000);
    expect(await runTool('create_note', { title: 'Big', markdown: huge }, ctx)).toMatchObject({ error: expect.stringMatching(/markdown/) });
    expect(ctx.createNote).not.toHaveBeenCalled();
    expect(await runTool('create_note', { title: 'Ok', markdown: '# Cells\n\nShort.' }, ctx)).toMatchObject({ title: 'Ok' });
  });

  it('reports a failing app path as an error result', async () => {
    const ctx = context({ createNotesSet: async () => Promise.reject(new Error('Those notes are more than 100 KB.')) });
    expect(await runTool('create_notes_set', { markdown: '# A\n\nB' }, ctx)).toEqual({ error: 'Those notes are more than 100 KB.' });
  });
});

describe('library tools', () => {
  it('list_library: folders, notes, sets and quizzes with ids and folder ids', async () => {
    const out = (await runTool('list_library', {}, context())) as Record<string, unknown>;
    expect(out.folders).toEqual([{ id: 'folder001', name: 'Biology', parentId: null }]);
    expect(out.notes).toEqual([{ id: 'note00001', title: 'Cells', folderId: 'folder001' }]);
    expect(out.quizzes).toEqual([{ id: 'quiz00001', title: 'Cells quiz', folderId: null, questions: 1 }]);
    const sets = out.sets as Array<Record<string, unknown>>;
    expect(sets[0]).toMatchObject({ id: SAMPLE.id, folderId: null });
  });

  it('read_note returns the note as data, and refuses an unknown id', async () => {
    const out = (await runTool('read_note', { noteId: 'note00001' }, context())) as Record<string, unknown>;
    expect(out).toMatchObject({ id: 'note00001', title: 'Cells', folderId: 'folder001', markdownCut: false });
    expect(String(out.markdown)).toContain('ATP is **energy**');
    expect(await runTool('read_note', { noteId: 'note99999' }, context())).toEqual({ error: 'No saved note has the id note99999. Call list_library for ids.' });
  });

  it('search finds sets, notes and quizzes', async () => {
    const out = (await runTool('search', { query: 'ATP' }, context())) as Record<string, any>;
    expect(out.notes).toEqual([expect.objectContaining({ id: 'note00001' })]);
    expect(out.quizzes).toEqual([expect.objectContaining({ id: 'quiz00001' })]);
    expect(out.sets.length).toBeGreaterThan(0);
    const none = (await runTool('search', { query: 'zzzqqq' }, context())) as Record<string, unknown[]>;
    expect(none.notes).toEqual([]);
    expect(none.quizzes).toEqual([]);
  });

  it('create_folder, create_note and create_quiz save through the library paths', async () => {
    const ctx = context();
    expect(await runTool('create_folder', { name: 'Chemistry' }, ctx)).toEqual({ id: 'folder002', name: 'Chemistry', parentId: null });
    expect(ctx.createFolder).toHaveBeenCalledWith('Chemistry', null);
    expect(await runTool('create_note', { title: 'Cells', markdown: '# Cells\n\nBody.', folderId: 'folder001' }, ctx)).toEqual({ id: 'note00002', title: 'Cells', folderId: 'folder001' });
    expect(ctx.createNote).toHaveBeenCalledWith({ title: 'Cells', markdown: '# Cells\n\nBody.', folderId: 'folder001' });
    const questions = [{ prompt: 'Where is ATP made?', choices: ['Mitochondria', 'Nucleus'], answer: 0 }];
    expect(await runTool('create_quiz', { title: 'Cells quiz', questions }, ctx)).toEqual({ id: 'quiz00002', title: 'Cells quiz', questions: 1, folderId: null });
    expect(ctx.createQuiz).toHaveBeenCalledWith({ title: 'Cells quiz', questions: [{ ...questions[0], why: '' }], folderId: null });
  });

  it('takes the right choice by its text, so a miscounted position cannot mark a wrong answer as right', async () => {
    const ctx = context();
    const ask = async (right: unknown, choices = ['`super`', '`this`', '`self`']) => {
      const made = await runTool('create_quiz', { title: 'Q', questions: [{ prompt: 'P?', choices, right, answer: 0, why: 'W.' }] }, ctx);
      return 'error' in (made as object) ? made : (ctx.createQuiz as any).mock.calls.at(-1)[0].questions[0].answer;
    };
    expect(await ask('`this`')).toBe(1);
    expect(await ask('This')).toBe(1);
    expect(await ask('B')).toBe(1);
    expect(await ask('c', ['N', 'C', 'O'])).toBe(1);
    // A number is what the choice says, not where it is.
    expect(await ask(2, ['4', '2', '8'])).toBe(1);
    expect(await ask(true, ['False', 'True'])).toBe(1);
    for (const wrong of ['`current`', '1', '', 7]) expect(await ask(wrong)).toMatchObject({ error: expect.stringContaining('copied word for word from choices') });
    expect(await ask('CLASS', ['class', 'Class'])).toMatchObject({ error: expect.stringContaining('copied word for word') });
    // Checked again after the learner confirms, the position already found is kept.
    const checked = prepareCall('create_quiz', { title: 'Q', questions: [{ prompt: 'P?', choices: ['4', '2', '8'], right: '8' }] });
    if (!checked.ok) throw new Error(checked.error);
    expect(prepareCall('create_quiz', checked.input)).toMatchObject({ ok: true, input: checked.input });
  });

  it('create_quiz refuses a bad answer index and repeated choices', async () => {
    const ctx = context();
    expect(await runTool('create_quiz', { title: 'Q', questions: [{ prompt: 'P?', choices: ['a', 'b'], answer: 5 }] }, ctx)).toMatchObject({ error: expect.stringContaining('is not one of its 2 choices') });
    expect(await runTool('create_quiz', { title: 'Q', questions: [{ prompt: 'P?', choices: ['a', 'A'], answer: 0 }] }, ctx)).toMatchObject({ error: expect.stringContaining('must all be different') });
    expect(ctx.createQuiz).not.toHaveBeenCalled();
  });


  it('create_study_packs creates folders, notes, sets and quizzes in order and reports progress', async () => {
    const progress: string[] = [];
    const ctx = context({ reportProgress: (text) => progress.push(text) });
    const input = {
      packs: Array.from({ length: 5 }, (_, i) => ({
        folder: { name: `Chapter ${i + 1}` },
        note: { title: `Chapter ${i + 1} notes`, markdown: `# Chapter ${i + 1}

Notes.` },
        set: { title: `Chapter ${i + 1} cards`, cards: [{ term: `Term ${i + 1}`, definition: `Definition ${i + 1}` }] },
        quiz: { title: `Chapter ${i + 1} quiz`, questions: [{ prompt: `Question ${i + 1}?`, choices: ['Yes', 'No'], answer: 0 }] }
      }))
    };
    const out = (await runTool('create_study_packs', input, ctx)) as Record<string, any>;
    expect(out.errors).toEqual([]);
    expect(out.created).toEqual({ folders: 5, notes: 5, sets: 5, quizzes: 5 });
    expect(out.packs).toHaveLength(5);
    expect(ctx.createFolder).toHaveBeenCalledTimes(5);
    expect(ctx.createNote).toHaveBeenCalledTimes(5);
    expect(ctx.createSet).toHaveBeenCalledTimes(5);
    expect(ctx.createQuiz).toHaveBeenCalledTimes(5);
    expect(ctx.createNote).toHaveBeenLastCalledWith({ title: 'Chapter 5 notes', markdown: `# Chapter 5\n\nNotes.`, folderId: 'folder002' });
    expect(ctx.createSet).toHaveBeenLastCalledWith([{ term: 'Term 5', definition: 'Definition 5' }], 'Chapter 5 cards', 'folder002');
    expect(progress.length).toBeGreaterThanOrEqual(5);
    expect(progress.at(-1)).toMatch(/Chapter 5/);
  });


  it('an aborted batch stops before making anything', async () => {
    const controller = new AbortController();
    controller.abort();
    const ctx = context({ signal: controller.signal });
    const prepared = prepareCall(
      'create_study_packs',
      { packs: [{ folder: { name: 'Chapter 1' }, note: { title: 'Notes', markdown: 'Body' } }] },
      ctx
    );
    if (!prepared.ok) throw new Error(prepared.error);
    await expect(prepared.tool.handler(prepared.input, ctx)).rejects.toMatchObject({ name: 'AbortError' });
    expect(ctx.createFolder).not.toHaveBeenCalled();
    expect(ctx.createNote).not.toHaveBeenCalled();
  });

  it('create_study_packs keeps partial successes and item failures visible instead of silently dropping them', async () => {
    const ctx = context({
      createQuiz: vi.fn(() => {
        throw new Error('quiz path failed');
      })
    });
    const out = (await runTool(
      'create_study_packs',
      {
        packs: [
          {
            folder: { name: 'Chapter 1' },
            note: { title: 'Notes', markdown: 'Body' },
            set: { title: 'Cards', cards: [{ term: 'a', definition: 'b' }] },
            quiz: { title: 'Quiz', questions: [{ prompt: 'Q?', choices: ['a', 'b'], answer: 0 }] }
          }
        ]
      },
      ctx
    )) as Record<string, any>;
    expect(out.created).toMatchObject({ folders: 1, notes: 1, sets: 1, quizzes: 0 });
    expect(out.errors).toHaveLength(1);
    expect(out.errors[0].error).toContain('quiz path failed');
  });

  it('move_to_folder moves sets, notes and quizzes, and refuses unknown ids', async () => {
    const ctx = context();
    expect(await runTool('move_to_folder', { kind: 'note', id: 'note00001', folderId: 'folder001' }, ctx)).toEqual({ kind: 'note', id: 'note00001', folderId: 'folder001' });
    expect(ctx.moveItem).toHaveBeenCalledWith('note', 'note00001', 'folder001');
    expect(await runTool('move_to_folder', { kind: 'set', id: SAMPLE.id, folderId: null }, ctx)).toEqual({ kind: 'set', id: SAMPLE.id, folderId: null });
    expect(ctx.moveSet).toHaveBeenCalledWith(SAMPLE.id, null);
    expect(await runTool('move_to_folder', { kind: 'quiz', id: 'quiz99999', folderId: null }, ctx)).toMatchObject({ error: expect.stringContaining('No saved quiz') });
    expect(await runTool('move_to_folder', { kind: 'note', id: 'note00001', folderId: 'folder999' }, ctx)).toMatchObject({ error: expect.stringContaining('No folder has the id folder999') });
  });
});

describe('study tools (screen parity)', () => {
  it('list_cards returns ids, terms and stars; read_quiz returns the saved questions', async () => {
    const ctx = context();
    const cards = (await runTool('list_cards', { setId: SAMPLE.id }, ctx)) as Record<string, any>;
    expect(cards.cards[0]).toMatchObject({ id: SAMPLE_CARDS[0]!.id, term: SAMPLE_CARDS[0]!.term, starred: true });
    expect(cards.cardCount).toBe(SAMPLE_CARDS.length);
    const quizOut = (await runTool('read_quiz', { quizId: 'quiz00001' }, ctx)) as Record<string, any>;
    expect(quizOut).toMatchObject({ id: 'quiz00001', title: 'Cells quiz', questionCount: 1 });
    expect(quizOut.questions[0]).toMatchObject({ prompt: 'What makes ATP?', choices: ['Mitochondria', 'Nucleus'], right: 'Mitochondria' });
    expect(await runTool('read_quiz', { quizId: 'quiz99999' }, ctx)).toMatchObject({ error: expect.stringContaining('No saved quiz') });
  });

  it('list_due reports due cards with terms', async () => {
    const out = (await runTool('list_due', {}, context())) as Record<string, any>;
    expect(out.totalDue).toBeGreaterThanOrEqual(1);
    expect(out.sets[0]).toMatchObject({ setId: SAMPLE.id, due: 1 });
    expect(out.sets[0].cards[0]).toMatchObject({ cardId: SAMPLE_CARDS[0]!.id, term: SAMPLE_CARDS[0]!.term });
  });

  it('create_set_from_note makes an engine set from the saved note and an existing set comes back', async () => {
    const ctx = context();
    const out = (await runTool('create_set_from_note', { noteId: 'note00001' }, ctx)) as Record<string, any>;
    expect(out).toMatchObject({ setId: 'n07e5', existing: false, folderId: 'folder001' });
    expect(ctx.createNotesSet).toHaveBeenCalledWith(expect.stringContaining('ATP is **energy**'), 'folder001');
    const existingRow = quiz('# Cells\n\n# Cells\n\nATP is **energy** for the cell.');
    const ctx2 = context({ sets: () => [existingRow] });
    const again = (await runTool('create_set_from_note', { noteId: 'note00001' }, ctx2)) as Record<string, any>;
    expect(again).toMatchObject({ setId: existingRow.id, existing: true });
    expect(ctx2.createNotesSet).not.toHaveBeenCalled();
  });

  it('open_screen opens only known in-app addresses', async () => {
    const ctx = context();
    expect(await runTool('open_screen', { destination: '#/review' }, ctx)).toEqual({ href: '#/review' });
    expect(ctx.openRoute).toHaveBeenCalledWith('#/review');
    expect(await runTool('open_screen', { destination: `#/set/${SAMPLE.id}/learn` }, ctx)).toMatchObject({ href: `#/set/${SAMPLE.id}/learn` });
    expect(await runTool('open_screen', { destination: '#/set/ffffffff/learn' }, ctx)).toMatchObject({ error: expect.stringContaining('Nothing saved has the id ffffffff') });
  });

  it('open_screen to a game mode reports the shortfall instead of opening, until the set can field it', async () => {
    const twoCards = SAMPLE_CARDS.slice(0, 2);
    const thin = context({ cards: vi.fn(async () => twoCards), openRoute: vi.fn(() => true) });
    const refused = (await runTool('open_screen', { destination: `#/set/${SAMPLE.id}/truefalse` }, thin)) as Record<string, any>;
    expect(refused.error).toContain('True or false needs 4 cards with different terms and definitions; this set has 2');
    expect(refused.error).toContain('add_cards');
    expect(thin.openRoute).not.toHaveBeenCalled();
    // Ungated modes still open on the same thin set.
    expect(await runTool('open_screen', { destination: `#/set/${SAMPLE.id}/learn` }, thin)).toMatchObject({ href: `#/set/${SAMPLE.id}/learn` });
    // And match, which needs only 2 pairs, opens too.
    expect(await runTool('open_screen', { destination: `#/set/${SAMPLE.id}/match` }, thin)).toMatchObject({ href: `#/set/${SAMPLE.id}/match` });
    // Once the set can field the game, it opens; so does the old Memory address (Match, tiles face down).
    const rich = context({ openRoute: vi.fn(() => true) });
    expect(await runTool('open_screen', { destination: `#/set/${SAMPLE.id}/truefalse` }, rich)).toMatchObject({ href: `#/set/${SAMPLE.id}/truefalse` });
    expect(await runTool('open_screen', { destination: `#/set/${SAMPLE.id}/memory` }, rich)).toMatchObject({ href: `#/set/${SAMPLE.id}/memory` });
  });

  it('create_set and create_notes_set report which game modes the new set is ready for', async () => {
    const ctx = context();
    const small = (await runTool(
      'create_set',
      { title: 'Pets', cards: [{ term: 'Cat', definition: 'a pet' }, { term: 'Dog', definition: 'loyal animal' }] },
      ctx
    )) as Record<string, any>;
    expect(small.modesReady).toEqual(['match']);
    const big = (await runTool(
      'create_set',
      {
        title: 'Animals',
        cards: [
          { term: 'Cat', definition: 'a pet' },
          { term: 'Dog', definition: 'loyal animal' },
          { term: 'Fish', definition: 'swims' },
          { term: 'Bird', definition: 'flies' }
        ]
      },
      ctx
    )) as Record<string, any>;
    expect(big.modesReady).toEqual(expect.arrayContaining(['match', 'crossword', 'truefalse', 'assemble']));
    const fromNotes = (await runTool('create_notes_set', { markdown: SAMPLE_MARKDOWN }, ctx)) as Record<string, any>;
    expect(fromNotes.setId).toBe('n07e5');
    expect(fromNotes.modesReady).toContain('match');
  });

  it('create_note returns the existing note for an identical save instead of a duplicate', async () => {
    const ctx = context();
    // The fake library already holds this note (title Cells, body below).
    const again = (await runTool('create_note', { title: 'Cells', markdown: '# Cells\n\nATP is **energy** for the cell.' }, ctx)) as Record<string, any>;
    expect(again).toMatchObject({ id: 'note00001', existing: true });
    expect(ctx.createNote).not.toHaveBeenCalled();
    const sameBody = (await runTool('create_note', { title: 'Cells', markdown: 'ATP is **energy** for the cell.' }, ctx)) as Record<string, any>;
    expect(sameBody).toMatchObject({ id: 'note00001', existing: true });
    const different = (await runTool('create_note', { title: 'Cells', markdown: '# Cells\n\nSomething new.' }, ctx)) as Record<string, any>;
    expect(different.existing).toBeUndefined();
    expect(ctx.createNote).toHaveBeenCalledTimes(1);
  });

  it('create_note finds the saved copy when the title ends in #', async () => {
    // Saving strips the "# C#" heading, so only the body is stored.
    const saved: Note = { id: 'note00001', title: 'C#', body: 'C# basics', folderId: null, createdAt: AT, updatedAt: AT, setId: null };
    const ctx = context({ notes: () => [saved] });
    for (const markdown of ['# C#\nC# basics', '# C#\n\n\nC# basics', '# C# #\nC# basics']) {
      expect(await runTool('create_note', { title: 'C#', markdown }, ctx)).toMatchObject({ id: 'note00001', existing: true });
    }
    expect(ctx.createNote).not.toHaveBeenCalled();
  });

  it('create_quiz returns the existing quiz for identical title and questions', async () => {
    const ctx = context();
    const again = (await runTool(
      'create_quiz',
      { title: 'Cells quiz', questions: [{ prompt: 'What makes ATP?', choices: ['Mitochondria', 'Nucleus'], answer: 0 }] },
      ctx
    )) as Record<string, any>;
    expect(again).toMatchObject({ id: 'quiz00001', existing: true });
    expect(ctx.createQuiz).not.toHaveBeenCalled();
    const changed = (await runTool(
      'create_quiz',
      { title: 'Cells quiz', questions: [{ prompt: 'What makes ATP?', choices: ['Mitochondria', 'Nucleus'], answer: 1 }] },
      ctx
    )) as Record<string, any>;
    expect(changed.existing).toBeUndefined();
    expect(ctx.createQuiz).toHaveBeenCalledTimes(1);
  });

  it('offer_choices shows checked choices and rejects unknown launch targets', async () => {
    const ctx = context();
    const shown = (await runTool(
      'offer_choices',
      { choices: [{ label: 'Quiz me' }, { label: 'Start quiz', open: '#/quiz/quiz00001' }] },
      ctx
    )) as Record<string, any>;
    expect(shown.choices).toEqual(['Quiz me', 'Start quiz']);
    expect(ctx.offerChoices).toHaveBeenCalledWith([
      { label: 'Quiz me' },
      { label: 'Start quiz', href: '#/quiz/quiz00001' }
    ]);
    const bad = (await runTool('offer_choices', { choices: [{ label: 'Go' }, { label: 'Start', open: '#/quiz/nope0001' }] }, ctx)) as Record<
      string,
      any
    >;
    expect(bad.error).toContain('points at nothing saved');
  });

  it('star_cards verifies card ids before starring; set_exam_plan and set_difficulty pass settings through', async () => {
    const ctx = context();
    const starred = (await runTool('star_cards', { setId: SAMPLE.id, cardIds: [SAMPLE_CARDS[1]!.id], starred: true }, ctx)) as Record<string, any>;
    expect(starred.cards).toEqual([{ cardId: SAMPLE_CARDS[1]!.id, term: SAMPLE_CARDS[1]!.term }]);
    expect(ctx.setStarred).toHaveBeenCalledWith(SAMPLE.id, [SAMPLE_CARDS[1]!.id], true);
    const bad = 'card_0000000000000000';
    expect(await runTool('star_cards', { setId: SAMPLE.id, cardIds: [bad], starred: true }, ctx)).toMatchObject({ error: expect.stringContaining('No card has the id') });
    expect(await runTool('set_exam_plan', { kind: 'folder', id: 'folder001', examDate: '2027-01-15', examCapacity: 30 }, ctx)).toMatchObject({ examDate: '2027-01-15', examCapacity: 30 });
    expect(ctx.setExamSettings).toHaveBeenCalledWith('folder', 'folder001', { examDate: '2027-01-15', examCapacity: 30 });
    expect(await runTool('set_exam_plan', { kind: 'set', id: SAMPLE.id, examDate: '2027-02-30' }, ctx)).toMatchObject({ error: expect.stringContaining('not a real calendar date') });
    expect(await runTool('set_difficulty', { setId: SAMPLE.id, level: 'expert' }, ctx)).toMatchObject({ level: 'expert', difficulty: 90 });
    expect(ctx.setDifficulty).toHaveBeenCalledWith(SAMPLE.id, 90);
  });

  it('merge_sets and duplicate_item only add new items', async () => {
    const ctx = context();
    const merged = (await runTool('merge_sets', { setIds: [SAMPLE.id, LONG.id] }, ctx)) as Record<string, any>;
    expect(merged).toMatchObject({ setId: 'n07e5', existing: false });
    const markdown = (ctx.createNotesSet as any).mock.calls[0][0] as string;
    expect(markdown).toContain(SAMPLE.sourceMarkdown.trim());
    expect(markdown).toContain('Mitochondria');
    // The same merge saved before parts got their own headings comes back instead of a second copy.
    const parts = [{ ...SAMPLE, sourceMarkdown: '## Rocks\n\nBasalt is cooled lava.' }, { ...LONG, sourceMarkdown: 'Mitosis splits a cell.' }];
    const older = { ...SAMPLE, id: 'older0001', sourceMarkdown: `# ${parts.map((s) => s.title).join(' + ')}\n\n${parts.map((s) => s.sourceMarkdown).join('\n\n')}` };
    expect(await runTool('merge_sets', { setIds: [SAMPLE.id, LONG.id] }, context({ sets: () => [...parts, older] }))).toMatchObject({ setId: 'older0001', existing: true });
    expect(await runTool('merge_sets', { setIds: [SAMPLE.id, SAMPLE.id] }, ctx)).toMatchObject({ error: expect.stringContaining('only once') });
    const dupQuiz = (await runTool('duplicate_item', { kind: 'quiz', id: 'quiz00001' }, ctx)) as Record<string, any>;
    expect(dupQuiz).toMatchObject({ kind: 'quiz', title: 'Cells quiz (copy)' });
    expect(ctx.createQuiz).toHaveBeenCalledWith(expect.objectContaining({ title: 'Cells quiz (copy)' }));
    const dupNote = (await runTool('duplicate_item', { kind: 'note', id: 'note00001' }, ctx)) as Record<string, any>;
    expect(dupNote).toMatchObject({ kind: 'note', title: 'Cells (copy)', folderId: 'folder001' });
    const dupSet = (await runTool('duplicate_item', { kind: 'set', id: SAMPLE.id }, ctx)) as Record<string, any>;
    expect(dupSet.kind).toBe('set');
    const copyMarkdown = (ctx.createNotesSet as any).mock.calls.at(-1)[0] as string;
    expect(copyMarkdown).toContain('(copy)');
    expect(copyMarkdown).not.toBe(SAMPLE.sourceMarkdown);
  });

  it('merged and copied sets keep the decoys and topics of the sets they came from, and list_cards only counts them', async () => {
    const cells = [{ term: SAMPLE_CARDS[0]!.term, wrong: ['Lysosome', 'Peroxisome'] }];
    const long = [{ term: 'ATP', wrong: ['ADP'] }];
    const topics = [{ term: SAMPLE_CARDS[0]!.term, topic: 'Energy' }];
    const ctx = context({ progress: (id) => ({ ...empty(), edits: { decoys: id === SAMPLE.id ? cells : long, topics: id === SAMPLE.id ? topics : undefined } }) });
    await runTool('merge_sets', { setIds: [SAMPLE.id, LONG.id] }, ctx);
    expect(ctx.createNotesSet).toHaveBeenLastCalledWith(expect.any(String), null, { decoys: [...cells, ...long], topics });
    await runTool('duplicate_item', { kind: 'set', id: SAMPLE.id }, ctx);
    expect(ctx.createNotesSet).toHaveBeenLastCalledWith(expect.any(String), null, { decoys: cells, topics });
    const listed = (await runTool('list_cards', { setId: SAMPLE.id }, ctx)) as { cards: Array<{ decoys?: number }> };
    expect(listed.cards.map((c) => c.decoys)).toEqual([2, ...SAMPLE_CARDS.slice(1).map(() => undefined)]);
  });

  it('set tools report where an identical set already is, not the folder asked for', async () => {
    const saved = { ...SAMPLE, folderId: 'folder009' };
    const made = async () => ({ setId: saved.id, created: false });
    const ctx = context({ sets: () => [saved], createSet: made, createNotesSet: made });
    const inOwnFolder = { folderId: 'folder009', existing: true };
    expect(await runTool('create_set', { title: 'Cells', cards: [{ term: 'ATP', definition: 'energy' }], folderId: 'folder001' }, ctx)).toMatchObject(inOwnFolder);
    expect(await runTool('create_notes_set', { markdown: '# Cells\n\n**ATP** is energy.', folderId: 'folder001' }, ctx)).toMatchObject(inOwnFolder);
    expect(await runTool('duplicate_item', { kind: 'set', id: saved.id, folderId: 'folder001' }, ctx)).toMatchObject(inOwnFolder);
    const packs = [{ folderId: 'folder001', set: { title: 'Cells', cards: [{ term: 'ATP', definition: 'energy' }] } }];
    expect(await runTool('create_study_packs', { packs }, ctx)).toMatchObject({ created: { sets: 0 }, packs: [{ setId: saved.id, existingSetFolderId: 'folder009' }] });
  });

  it('duplicate_item never mistakes a comment inside fenced code for the set heading', async () => {
    const source = '```js\n# comment in code\n```\n\nBody text.';
    const fenced = quiz(source);
    const ctx = context({ sets: () => [fenced] });
    await runTool('duplicate_item', { kind: 'set', id: fenced.id }, ctx);
    const markdown = (ctx.createNotesSet as any).mock.calls[0][0] as string;
    expect(markdown).toMatch(/^# .*\(copy\)\n\n```js\n# comment in code\n```\n\nBody text\.$/);
  });

  it('duplicate_item keeps the heading line break and blank lines exactly when renaming', async () => {
    const tight = quiz('# Cells\nMitochondria make ATP.');
    const tightCtx = context({ sets: () => [tight] });
    await runTool('duplicate_item', { kind: 'set', id: tight.id }, tightCtx);
    expect((tightCtx.createNotesSet as any).mock.calls[0][0]).toBe('# Cells (copy)\nMitochondria make ATP.');

    const crlf = quiz('# Cells\r\n\r\nMitochondria make ATP.');
    const crlfCtx = context({ sets: () => [crlf] });
    await runTool('duplicate_item', { kind: 'set', id: crlf.id }, crlfCtx);
    expect((crlfCtx.createNotesSet as any).mock.calls[0][0]).toBe('# Cells (copy)\r\n\r\nMitochondria make ATP.');
  });

  it('duplicate_item skips YAML and TOML front matter and keeps it above the copied heading', async () => {
    const yaml = quiz('---\ntitle: Cells\n# metadata comment\n---\n# Cells\n\nMitochondria make ATP.');
    const yamlCtx = context({ sets: () => [yaml] });
    await runTool('duplicate_item', { kind: 'set', id: yaml.id }, yamlCtx);
    expect((yamlCtx.createNotesSet as any).mock.calls[0][0]).toBe('---\ntitle: Cells\n# metadata comment\n---\n# Cells (copy)\n\nMitochondria make ATP.');

    const toml = quiz('+++\ntitle = "Cells"\n# metadata comment\n+++\n# Cells\n\nMitochondria make ATP.');
    const tomlCtx = context({ sets: () => [toml] });
    await runTool('duplicate_item', { kind: 'set', id: toml.id }, tomlCtx);
    expect((tomlCtx.createNotesSet as any).mock.calls[0][0]).toBe('+++\ntitle = "Cells"\n# metadata comment\n+++\n# Cells (copy)\n\nMitochondria make ATP.');
  });
});

describe('more AI tools', () => {
  const weakQuiz = (): Quiz => ({
    id: 'quiz00003',
    title: 'Hard quiz',
    folderId: 'folder001',
    questions: [
      { prompt: 'Hardest question?', choices: ['a', 'b'], answer: 1, why: 'because' },
      { prompt: 'Easy question?', choices: ['a', 'b'], answer: 0, why: '' }
    ],
    createdAt: AT,
    updatedAt: AT,
    best: { correct: 1, total: 2, at: AT },
    last: { correct: 0, total: 2, at: AT },
    review: {
      '0': { box: 1, due: DAY, seen: 4, misses: 4, fsrs: { stability: 0.4, difficulty: 6, due: DAY, lastReview: DAY - 1, reviews: 4, lapses: 4 } }
    }
  });

  it('get_weak_spots ranks missed cards and quiz questions, hardest first, with no answer key', async () => {
    const out = (await runTool('get_weak_spots', {}, context({ quizzes: () => [weakQuiz()] }))) as Record<string, any>;
    // Quiz question (4 review misses) outranks the card (1 review miss + 2 sitting misses).
    expect(out.total).toBe(2);
    expect(out.quizQuestions).toHaveLength(1);
    expect(out.quizQuestions[0]).toMatchObject({
      quizId: 'quiz00003',
      questionIndex: 0,
      prompt: 'Hardest question?',
      misses: 4,
      lapses: 4,
      stability: 0.4,
      quizBest: { correct: 1, total: 2 },
      quizLast: { correct: 0, total: 2 }
    });
    expect(out.quizQuestions[0]).not.toHaveProperty('answer');
    expect(out.quizQuestions[0]).not.toHaveProperty('choices');
    expect(out.cards).toEqual([
      expect.objectContaining({ cardId: SAMPLE_CARDS[0]!.id, term: SAMPLE_CARDS[0]!.term, misses: 3, box: 1, dueInDays: 0 })
    ]);

    const limited = (await runTool('get_weak_spots', { limit: 1 }, context({ quizzes: () => [weakQuiz()] }))) as Record<string, any>;
    expect(limited.total).toBe(1);
    expect(limited.quizQuestions).toHaveLength(1);
    expect(limited.cards).toEqual([]);
  });

  it('get_weak_spots narrows by setId or quizId and refuses unknown ids', async () => {
    const bySet = (await runTool('get_weak_spots', { setId: SAMPLE.id }, context({ quizzes: () => [weakQuiz()] }))) as Record<string, any>;
    expect(bySet.quizQuestions).toEqual([]);
    expect(bySet.cards).toHaveLength(1);
    const byQuiz = (await runTool('get_weak_spots', { quizId: 'quiz00003' }, context({ quizzes: () => [weakQuiz()] }))) as Record<string, any>;
    expect(byQuiz.cards).toEqual([]);
    expect(byQuiz.quizQuestions).toHaveLength(1);
    expect(await runTool('get_weak_spots', { setId: 'ffffffff' }, context())).toMatchObject({ error: expect.stringContaining('No saved set has the id ffffffff') });
    expect(await runTool('get_weak_spots', { quizId: 'quiz99999' }, context())).toMatchObject({ error: expect.stringContaining('No saved quiz has the id quiz99999') });
  });

  it('add_quiz_questions validates like create_quiz, respects the 100 cap and reports the count', async () => {
    const ctx = context();
    const added = (await runTool(
      'add_quiz_questions',
      { quizId: 'quiz00001', questions: [{ prompt: 'New?', choices: ['a', 'b'], answer: 1 }] },
      ctx
    )) as Record<string, any>;
    expect(added).toEqual({ quizId: 'quiz00001', title: 'Cells quiz', added: 1, total: 2 });
    expect(ctx.appendQuizQuestions).toHaveBeenCalledWith('quiz00001', [{ prompt: 'New?', choices: ['a', 'b'], answer: 1, why: '' }]);

    expect(await runTool('add_quiz_questions', { quizId: 'quiz99999', questions: [{ prompt: 'New?', choices: ['a', 'b'], answer: 0 }] }, ctx)).toMatchObject({
      error: expect.stringContaining('No saved quiz has the id quiz99999')
    });
    expect(await runTool('add_quiz_questions', { quizId: 'quiz00001', questions: [{ prompt: 'New?', choices: ['a', 'b'], answer: 5 }] }, ctx)).toMatchObject({
      error: expect.stringContaining('is not one of its 2 choices')
    });
    expect(ctx.appendQuizQuestions).toHaveBeenCalledTimes(1);

    const full: Quiz = {
      ...weakQuiz(),
      id: 'quiz00001',
      questions: Array.from({ length: 99 }, (_, i) => ({ prompt: `Q${i}?`, choices: ['a', 'b'], answer: 0, why: '' })),
      review: {}
    };
    const ctx2 = context({ quizzes: () => [full] });
    expect(
      await runTool(
        'add_quiz_questions',
        { quizId: 'quiz00001', questions: [{ prompt: 'One?', choices: ['a', 'b'], answer: 0 }, { prompt: 'Two?', choices: ['a', 'b'], answer: 0 }] },
        ctx2
      )
    ).toMatchObject({ error: expect.stringContaining('can take 1 more') });
    expect(ctx2.appendQuizQuestions).not.toHaveBeenCalled();
  });

  it('set_daily_goal passes the goal through and reports the previous one', async () => {
    const ctx = context();
    expect(await runTool('set_daily_goal', { goal: 30 }, ctx)).toEqual({ dailyGoal: 30, previousDailyGoal: 25 });
    expect(ctx.setDailyGoal).toHaveBeenCalledWith(30);
    const noGoal = context({ setDailyGoal: undefined });
    expect(await runTool('set_daily_goal', { goal: 30 }, noGoal)).toMatchObject({ error: expect.stringContaining('not available here') });
  });

  it('TOOLS_PROMPT names the new tools and stays short', () => {
    for (const name of ['get_weak_spots', 'add_quiz_questions', 'set_daily_goal']) expect(TOOLS_PROMPT).toContain(name);
    expect(TOOLS_PROMPT.length).toBeLessThan(2_400);
  });

  it('TOOLS_PROMPT tells the model to create then open a game in the same reply, in plain words', () => {
    // Asked for a game: make enough cards, then open the mode in one reply.
    expect(TOOLS_PROMPT).toContain('open_screen to #/set/<id>/<mode> in the same reply');
    expect(TOOLS_PROMPT).toContain('8+ distinct term/definition pairs');
    // Plain-word mappings name every game mode, and the Memory game is kept
    // apart from the memory notebook tool.
    for (const words of ['"memory game"', '"matching game"', '"crossword"', '"true or false"', '"unscramble or build the formula"'])
      expect(TOOLS_PROMPT).toContain(words);
    for (const mode of ['match', 'memory', 'crossword', 'truefalse', 'assemble']) expect(TOOLS_PROMPT).toContain(mode);
    expect(TOOLS_PROMPT).toContain('not the memory notebook tool');
  });

  it('open_screen names every set mode and the deck address', () => {
    const tool = findTool('open_screen');
    expect(tool).toBeDefined();
    for (const mode of SET_MODE_IDS) expect(tool!.description).toContain(`#/set/<id>/${mode}`);
    expect(tool!.description).toContain('#/deck/<id>');
    expect(tool!.description).toContain("#/set/<id> is the set's notes and cards");
  });
});
