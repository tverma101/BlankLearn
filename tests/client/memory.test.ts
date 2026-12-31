// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { buildFullBackup, deleteAllData, parseFullBackup, restoreFullBackup } from '../../src/client/backup';
import { systemPrompt } from '../../src/client/ai/chat';
import { parseAiSettings, EMPTY_AI } from '../../src/client/ai/connections';
import { parseConversations } from '../../src/client/ai/conversations';
import type { ChatMessage } from '../../src/client/ai/chat';
import {
  MEMORY_KEY,
  applyMemoryOp,
  buildMemoryPrompt,
  buildMemoryPromptFromSnapshot,
  buildSnapshot,
  clearedMemoryState,
  loadMemoryState,
  matchMemoryEntry,
  parseMemoryState,
  restoreMemoryState,
  saveMemoryState,
  searchPastChats,
  storeUsage,
  type MemoryState
} from '../../src/client/ai/memory';
import { formatMemoryError, visibleTools } from '../../src/client/ai/memoryTools';
import { prepareCall, runTool, TOOLS, type ToolContext } from '../../src/client/ai/tools';

const must = (r: ReturnType<typeof applyMemoryOp>): MemoryState => { if (!r.ok) throw new Error(r.error); return r.state; };

const state = (over: Partial<MemoryState> = {}): MemoryState => ({
  memory: [],
  user: [],
  memoryLimit: 2_200,
  userLimit: 1_375,
  updatedAt: 1,
  ...over
});

beforeEach(() => localStorage.clear());

describe('memory store', () => {
  it('parses defaults, clamps budgets to sane limits, dedupes and normalizes entries', () => {
    expect(parseMemoryState(null)).toMatchObject({ memory: [], user: [], memoryLimit: 2_200, userLimit: 1_375 });
    const parsed = parseMemoryState(
      JSON.stringify({ memory: ['  Exam   on\n12 June ', 'exam on 12 june', '', 7], user: ['Call me Sam'], memoryLimit: 99_999, userLimit: 5 })
    );
    expect(parsed.memory).toEqual(['Exam on 12 June']);
    expect(parsed.memoryLimit).toBe(6_000);
    expect(parsed.userLimit).toBe(300);
  });

  it('adds, replaces and removes by short unique substring', () => {
    let s = state();
    s = must(applyMemoryOp(s, { action: 'add', target: 'user', content: 'Call me Sam' }));
    s = must(applyMemoryOp(s, { action: 'add', target: 'memory', content: 'Prefers worked examples before definitions' }));
    const replaced = applyMemoryOp(s, { action: 'replace', target: 'memory', oldText: 'worked examples', content: 'Likes diagrams before text' });
    expect(replaced.ok).toBe(true);
    if (replaced.ok) s = replaced.state;
    expect(s.memory).toEqual(['Likes diagrams before text']);
    const removed = applyMemoryOp(s, { action: 'remove', target: 'user', oldText: 'call me' });
    expect(removed.ok).toBe(true);
    expect(must(removed).user).toEqual([]);
  });

  it('keeps size limits changed after an action when Undo restores memory', () => {
    const before = state({ memory: ['Existing note'] });
    saveMemoryState(before);
    const after = must(applyMemoryOp(before, { action: 'add', target: 'memory', content: 'Exam on 12 June' }, 10));
    saveMemoryState(after);
    saveMemoryState({ ...loadMemoryState(), memoryLimit: 4_000, userLimit: 2_000 });
    expect(restoreMemoryState(before, after, 20)).toBe(true);
    expect(loadMemoryState()).toMatchObject({ memory: ['Existing note'], memoryLimit: 4_000, userLimit: 2_000 });
  });

  it('treats an exact duplicate add as a no-op success', () => {
    const s = state({ user: ['Exam on 12 June'] });
    const result = applyMemoryOp(s, { action: 'add', target: 'user', content: 'exam on 12 june' });
    expect(result).toMatchObject({ ok: true, duplicate: true });
    expect(must(result)).toBe(s);
  });

  it('refuses a replace that would duplicate another entry', () => {
    const s = state({ memory: ['alpha', 'beta'] });
    const result = applyMemoryOp(s, { action: 'replace', target: 'memory', oldText: 'alpha', content: 'BETA' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('Another entry already contains that text');
    expect(s.memory).toEqual(['alpha', 'beta']);
    const parsed = parseMemoryState(JSON.stringify({ ...s, memory: ['alpha', 'BETA'] }));
    expect(parsed.memory).toEqual(['alpha', 'BETA']);
  });

  it('refuses ambiguous and unknown matches, naming the closest entries', () => {
    const s = state({ memory: ['Likes diagrams first', 'Likes diagrams with labels'] });
    const ambiguous = applyMemoryOp(s, { action: 'remove', target: 'memory', oldText: 'diagrams' });
    expect(ambiguous.ok).toBe(false);
    if (!ambiguous.ok) expect(ambiguous.error).toContain('matches 2 entries');
    const missing = applyMemoryOp(s, { action: 'remove', target: 'memory', oldText: 'photographs of cells' });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error).toContain('No entry contains');
    // An exact whole entry wins over substring hits in other entries.
    expect(matchMemoryEntry(s.memory, 'Likes diagrams first')).toEqual({ ok: true, index: 0 });
  });

  it('fails a write over budget whole, telling the model to consolidate first', () => {
    const s = state({ user: ['x'.repeat(200)], userLimit: 300 });
    const result = applyMemoryOp(s, { action: 'add', target: 'user', content: 'y'.repeat(150) });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('Consolidate first');
      expect(result.error).toContain('300');
      expect(formatMemoryError(result)).toContain('x'.repeat(20));
    }
    expect(s.user).toEqual(['x'.repeat(200)]);
    // A replace that lengthens past the limit fails too; a shorter one fits.
    expect(applyMemoryOp(s, { action: 'replace', target: 'user', oldText: 'xxx', content: 'z'.repeat(400) }).ok).toBe(false);
    expect(applyMemoryOp(s, { action: 'replace', target: 'user', oldText: 'xxx', content: 'short' }).ok).toBe(true);
  });

  it('refuses credential-shaped entries', () => {
    const s = state();
    for (const content of ['api key = abcdef123456', 'my password: hunter22', 'sk-live-1234567890abcd', 'Token Bearer abcdefghijklmnop']) {
      const result = applyMemoryOp(s, { action: 'add', target: 'memory', content });
      expect(result.ok, content).toBe(false);
    }
    // Other providers' key shapes (made-up values), bare or in a sentence.
    const fakeKeys = [
      'AIza' + 'FakeKeyForTests0000000000000000000',
      'my groq key gsk_' + 'FAKE0000000000000000test',
      'xai-' + 'FAKE0000000000000000test',
      'csk-' + 'fake0000000000000000test',
      'fw_' + 'FAKE0000000000000000',
      'Mistral: ' + 'aB3dE5gH7jK9mN1pQ3sT5vX7zA9cE1gI',
      'key ' + '0123456789abcdef0123456789abcdef'
    ];
    for (const content of fakeKeys) expect(applyMemoryOp(s, { action: 'add', target: 'memory', content }).ok, content).toBe(false);
    // Ordinary words about keys are fine, and so are long ordinary words.
    expect(applyMemoryOp(s, { action: 'add', target: 'memory', content: 'Key rotation happens monthly' }).ok).toBe(true);
    expect(applyMemoryOp(s, { action: 'add', target: 'memory', content: 'Learning pneumonoultramicroscopicsilicovolcanoconiosis' }).ok).toBe(true);
    expect(applyMemoryOp(s, { action: 'add', target: 'memory', content: 'Uses the Henderson-Hasselbalch equation in BIOCHEM-2401' }).ok).toBe(true);
  });

  it('round-trips through storage, backups and delete-everything', async () => {
    const saved = state({ memory: ['Studying cells'], user: ['Exam on 12 June'] });
    saveMemoryState(saved);
    expect(loadMemoryState()).toMatchObject({ memory: ['Studying cells'], user: ['Exam on 12 June'] });

    const backup = parseFullBackup(buildFullBackup(new Date('2026-12-12T00:00:00Z')));
    expect(JSON.parse(backup!.entries[MEMORY_KEY]!)).toMatchObject({ memory: ['Studying cells'] });
    localStorage.clear();
    expect(await restoreFullBackup(backup!)).toBe(true);
    expect(loadMemoryState().user).toEqual(['Exam on 12 June']);

    deleteAllData();
    expect(localStorage.getItem(MEMORY_KEY)).toBeNull();
    expect(loadMemoryState()).toMatchObject({ memory: [], user: [] });
  });

  it('clears both stores but keeps the budgets', () => {
    const cleared = clearedMemoryState(state({ memory: ['a'], user: ['b'], userLimit: 900 }));
    expect(cleared).toMatchObject({ memory: [], user: [], userLimit: 900 });
    expect(storeUsage([])).toBe(0);
  });
});

describe('frozen snapshot and guidance', () => {
  it('shows usage in the snapshot headers', () => {
    const s = state({ memory: ['Studying cells', 'Draws before reading'], user: ['Sam'] });
    const snapshot = buildSnapshot(s);
    expect(snapshot).toContain('MEMORY (your personal notes)');
    expect(snapshot).toContain('ABOUT YOU (what the learner told you)');
    expect(snapshot).toContain('§');
  });

  it('stays frozen while the live store moves on', () => {
    const s0 = state({ user: ['Exam on 12 June'] });
    const frozen = buildSnapshot(s0);
    const s1 = must(applyMemoryOp(s0, { action: 'add', target: 'user', content: 'Goal: 20 cards a day' }));
    expect(buildMemoryPromptFromSnapshot(frozen, true)).not.toContain('20 cards a day');
    expect(buildMemoryPrompt(s1, true)).toContain('20 cards a day');
  });

  it('guidance covers when to save and never saving sensitive inferences, with no forbidden word', () => {
    const prompt = buildMemoryPrompt(state({ user: ['Sam'] }), true).toLowerCase();
    expect(prompt).not.toContain('adhd');
    expect(prompt).toContain('health conditions');
    expect(prompt).toContain('diagnoses');
    expect(prompt).toContain('explicitly asks you to remember that exact thing');
    expect(prompt).toContain('consolidate');
    expect(prompt).not.toContain('password='); // guidance names secrets to refuse, never stores one
  });

  it('the base system prompt (Ask AI makes, recall, grading) carries no memory', () => {
    expect(systemPrompt(null, [], true, true, true)).not.toContain('Exam on 12 June');
    expect(buildMemoryPrompt(state({ user: ['Exam on 12 June'] }), true)).toContain('Exam on 12 June');
  });

  it('keeps an empty frozen snapshot and the per-chat off flag through a save', () => {
    const raw = JSON.stringify([
      { id: 'ctest1', title: 'Cells', createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000, messages: [], memoryOff: true, memorySnapshot: '' }
    ]);
    const [c] = parseConversations(raw, null);
    expect(c?.memoryOff).toBe(true);
    expect(c?.memorySnapshot).toBe('');
  });
});

describe('past-chat search', () => {
  const conv = (id: string, title: string, at: number, contents: string[]) => ({
    id,
    title,
    createdAt: at,
    updatedAt: at,
    messages: contents.map((content, i) => ({ role: 'user' as const, content, at: at + i })) as ChatMessage[]
  });

  it('ranks by occurrences and title, requires every word, and caps results', () => {
    const chats = [
      conv('a1', 'Cells revision', 1_700_000_000_000, ['mitochondria mitochondria mitochondria power', 'unrelated words here']),
      conv('b2', 'Other', 1_700_100_000_000, ['the mitochondria organelle', 'mitochondria alone'])
    ];
    const hits = searchPastChats(chats, 'mitochondria power');
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ conversationId: 'a1', title: 'Cells revision', role: 'user' });
    expect(hits[0]!.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const many = searchPastChats(chats, 'mitochondria', 1);
    expect(many).toHaveLength(1);
    expect(many[0]!.conversationId).toBe('a1'); // most occurrences first

    const titled = searchPastChats(chats, 'mitochondria');
    expect(titled.map((h) => h.conversationId)).toContain('a1');
    for (const hit of titled) expect(hit.snippet.length).toBeLessThanOrEqual(230);
  });

  it('finds words written in any script, accents included', () => {
    const chats = [
      conv('es', 'Biología', 1_700_000_000_000, ['La fotosíntesis ocurre en el cloroplasto', 'la fotos del viaje']),
      conv('zh', '生物', 1_700_100_000_000, ['光合作用 发生在 叶绿体'])
    ];
    expect(searchPastChats(chats, 'fotosíntesis').map((h) => h.snippet)).toEqual(['La fotosíntesis ocurre en el cloroplasto']);
    expect(searchPastChats(chats, '光合作用').map((h) => h.conversationId)).toEqual(['zh']);
  });

  it('stays fast and bounded on thousands of messages', () => {
    const big = Array.from({ length: 40 }, (_, i) =>
      conv(`c${i}`, `Chat ${i}`, 1_700_000_000_000 + i * 1000, Array.from({ length: 100 }, (_, j) => `filler text ${j} about rivers and mountains`))
    );
    big[39]!.messages.push({ role: 'assistant', content: 'the mitochondria answer', at: 1_700_000_099_000 });
    const hits = searchPastChats(big, 'mitochondria');
    expect(hits).toHaveLength(1);
    expect(hits[0]!.conversationId).toBe('c39');
  });
});

describe('tool wiring', () => {
  it('offers each memory tool only when its switch allows', () => {
    const names = (offer: { memory: boolean; search: boolean }) => visibleTools(TOOLS, offer).map((t) => t.name);
    expect(names({ memory: true, search: true })).toContain('memory');
    expect(names({ memory: true, search: true })).toContain('search_past_chats');
    expect(names({ memory: false, search: true })).not.toContain('memory');
    expect(names({ memory: true, search: false })).not.toContain('search_past_chats');
    expect(names({ memory: false, search: false })).toContain('create_set'); // base tools stay
  });

  it('checks memory calls and summarizes them for the learner', () => {
    const added = prepareCall('memory', { action: 'add', target: 'user', content: 'Exam on 12 June' });
    expect(added.ok).toBe(true);
    if (added.ok) expect(added.summary).toContain('Remembered:');
    const removed = prepareCall('memory', { action: 'remove', target: 'memory', oldText: 'cells' });
    if (removed.ok) expect(removed.summary).toContain('Forgot:');
    expect(prepareCall('memory', { action: 'add', target: 'memory' }).ok).toBe(false);
    expect(prepareCall('search_past_chats', { query: 'cells' }).ok).toBe(true);
  });

  it('runs a memory write through the registry and reports usage', async () => {
    const context = { sets: () => [], folders: () => [], notes: () => [], quizzes: () => [] } as unknown as ToolContext;
    const result = (await runTool('memory', { action: 'add', target: 'user', content: 'Exam on 12 June' }, context)) as { usage?: number; entries?: string[] };
    expect(result.entries).toEqual(['Exam on 12 June']);
    expect(loadMemoryState().user).toEqual(['Exam on 12 June']);
  });
});

describe('AI settings switches', () => {
  it('default on and survive a settings round-trip', () => {
    expect(EMPTY_AI.memoryEnabled).toBe(true);
    const parsed = parseAiSettings({ connections: [], active: null, memoryEnabled: false, memoryWriteEnabled: false });
    expect(parsed).toMatchObject({ memoryEnabled: false, memoryWriteEnabled: false, memorySearchEnabled: true });
    expect(parseAiSettings(null)).toMatchObject({ memoryEnabled: true, memoryWriteEnabled: true, memorySearchEnabled: true });
  });
});
