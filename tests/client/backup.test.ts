// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { backupContents, buildFullBackup, deleteAllData, droppedEntryLabels, formatBytes, ownKeys, parseFullBackup, restoreFullBackup, usedBytes } from '../../src/client/backup';
import { currentSaveProblem, resetSaveHealth, retryUnsaved, unsavedEntries } from '../../src/client/saveHealth';
import { DEFAULT_GOAL, parseSettings, saveSettings, SETTINGS_KEY } from '../../src/client/settings';
import { createQuiz, quizStore, recordQuizOutcomes } from '../../src/client/quizzes';

beforeEach(() => localStorage.clear());

describe('full backup', () => {
  it('round-trips every BlankLearn key and ignores other sites\' keys', async () => {
    localStorage.setItem('blanklearn:recent:v1', '[]');
    localStorage.setItem('blanklearn:set:v1:abcd1234', '{"starred":[]}');
    localStorage.setItem('other-app', 'x');
    const text = buildFullBackup(new Date('2026-12-07T00:00:00Z'));
    const backup = parseFullBackup(text);
    expect(backup?.entries).toEqual({ 'blanklearn:recent:v1': '[]', 'blanklearn:set:v1:abcd1234': '{"starred":[]}' });

    localStorage.setItem('blanklearn:set:v1:ffffffff', 'old');
    expect(await restoreFullBackup(backup!)).toBe(true);
    expect(ownKeys()).toEqual(['blanklearn:recent:v1', 'blanklearn:set:v1:abcd1234']);
    expect(localStorage.getItem('other-app')).toBe('x');
  });

  it('round-trips speech preferences in a full backup', async () => {
    const prefs = JSON.stringify({ termLang: 'fr-FR', definitionLang: 'en-GB', autoplay: true });
    localStorage.setItem('blanklearn:speech:v1', prefs);
    const backup = parseFullBackup(buildFullBackup(new Date('2026-12-07T00:00:00Z')));
    expect(backup?.entries['blanklearn:speech:v1']).toBe(prefs);
    localStorage.clear();
    expect(await restoreFullBackup(backup!)).toBe(true);
    expect(localStorage.getItem('blanklearn:speech:v1')).toBe(prefs);
  });

  it('drops a backup date that is not a date, instead of showing Invalid Date when restoring', () => {
    const junk = parseFullBackup(JSON.stringify({ format: 'blanklearn-backup-v1', exportedAt: 'not-a-date', entries: {} }));
    expect(junk?.exportedAt).toBe('');
    const dated = parseFullBackup(JSON.stringify({ format: 'blanklearn-backup-v1', exportedAt: '2026-12-07T00:00:00.000Z', entries: {} }));
    expect(dated?.exportedAt).toBe('2026-12-07T00:00:00.000Z');
  });

  it('refuses a backup whose entries are an array, which would restore as empty', () => {
    expect(parseFullBackup(JSON.stringify({ format: 'blanklearn-backup-v1', entries: [] }))).toBeNull();
  });

  it('refuses files that are not backups and drops unknown keys', () => {
    expect(parseFullBackup('{"format":"blanklearn-set-v1"}')).toBeNull();
    expect(parseFullBackup('not json')).toBeNull();
    const backup = parseFullBackup(JSON.stringify({ format: 'blanklearn-backup-v1', entries: { 'blanklearn:evil': 'x', 'blanklearn:chat:v1': '[]', 'blanklearn:set:v1:../x': 'y' } }));
    expect(backup?.entries).toEqual({ 'blanklearn:chat:v1': '[]' });
    expect(backup?.dropped).toEqual(['blanklearn:evil', 'blanklearn:set:v1:../x']);
  });

  it('keeps and restores the Ask AI model choice', () => {
    const choice = '{"connectionId":"c1","model":"m"}';
    localStorage.setItem('blanklearn:chat-model:v1', choice);
    const backup = parseFullBackup(buildFullBackup(new Date('2026-12-07T00:00:00Z')));
    expect(backup?.entries['blanklearn:chat-model:v1']).toBe(choice);
    expect(droppedEntryLabels(['blanklearn:chat-model:v1'])).toEqual(['the Ask AI model choice']);
  });

  it('round-trips the library type filter instead of dropping it as unrecognised (#7)', () => {
    localStorage.setItem('blanklearn:library-filter', 'deck');
    const backup = parseFullBackup(buildFullBackup(new Date('2026-12-07T00:00:00Z')));
    expect(backup?.entries['blanklearn:library-filter']).toBe('deck');
    expect(backup?.dropped).toEqual([]);
    expect(droppedEntryLabels(['blanklearn:library-filter'])).toEqual(['the library type filter']);
    localStorage.removeItem('blanklearn:library-filter');
  });

  it('reports oversize entries as dropped, with plain-language labels (#207)', () => {
    const big = 'x'.repeat(3_000_000);
    // Chat and progress ride the library cap, but are still validated as JSON
    // (W3-01): the kept fixtures are readable payloads over the generic cap.
    const bigChat = JSON.stringify([{ id: 'c1', title: big, createdAt: 1, updatedAt: 1, messages: [] }]);
    const bigProgress = JSON.stringify({ starred: [], pad: big });
    const backup = parseFullBackup(
      JSON.stringify({
        format: 'blanklearn-backup-v1',
        entries: {
          'blanklearn:chat:v2': bigChat,
          'blanklearn:speech:v1': big,
          'blanklearn:set:v1:abcd1234': bigProgress,
          'blanklearn:set:v1:ffffffff': bigProgress,
          'blanklearn:future-thing': 'x'
        }
      })
    );
    // Set progress and chat histories ride the library cap (a test draft
    // carries the full notes; chat has no app-side cap either); the speech
    // entry past the generic cap and the unrecognised key are dropped.
    expect(Object.keys(backup?.entries ?? {})).toEqual(['blanklearn:chat:v2', 'blanklearn:set:v1:abcd1234', 'blanklearn:set:v1:ffffffff']);
    expect(droppedEntryLabels(backup?.dropped ?? [])).toEqual(['speech preferences', '1 unrecognised entry']);
    expect(droppedEntryLabels(['blanklearn:set:v1:abcd1234', 'blanklearn:set:v1:ffffffff'])).toEqual(['progress for 2 sets']);
    // Card images are recognised too, not reported as unrecognised entries.
    expect(droppedEntryLabels(['blanklearn:media:v1:abc12345'])).toEqual(['1 card image']);
    expect(droppedEntryLabels(['blanklearn:media:v1:abc12345', 'blanklearn:media:v1:def67890'])).toEqual(['2 card images']);
    // Crafted keys must not read inherited Object.prototype members as labels.
    expect(droppedEntryLabels(['__proto__', 'constructor', 'toString'])).toEqual(['3 unrecognised entries']);
  });

  it('restores a Library index over 2M characters, since the Library has no set cap (#191)', () => {
    const big = 'x'.repeat(3_000_000);
    const bigRecent = JSON.stringify([{ id: 'setaa1234', title: 'Big', sourceMarkdown: big, difficulty: 45, blankCount: 3, updatedAt: 1700000000000, score: null }]);
    const bigChatV1 = JSON.stringify([{ role: 'user', content: big, at: 1 }]);
    const backup = parseFullBackup(
      JSON.stringify({ format: 'blanklearn-backup-v1', entries: { 'blanklearn:recent:v1': bigRecent, 'blanklearn:chat:v1': bigChatV1 } })
    );
    // Chat rides the library cap too (#6): its history has no app-side cap.
    expect(Object.keys(backup?.entries ?? {})).toEqual(['blanklearn:recent:v1', 'blanklearn:chat:v1']);
  });

  it('restores a set progress entry over 2M characters, since a saved test draft carries the full notes (#275)', async () => {
    // A practice-test draft stores the whole source notes, so a set built from
    // 2 MB+ of notes has a progress entry (edits, review, the draft) past the
    // ordinary per-entry cap. Dropping it would lose the learner's card edits.
    const progress = JSON.stringify({ starred: [], known: [], learning: [], mastery: {}, testBest: null, matchBest: null, cardCount: 1, edits: { added: [{ term: 'T', definition: 'D' }] }, review: {}, attempts: [], testDraft: { request: { sourceMarkdown: 'x'.repeat(2_500_000), seed: '1', config: { count: 5, types: ['written'], answerWith: 'term' } }, paper: { testId: 't1', questions: [{ id: 'q1', type: 'written', answerSide: 'definition', prompt: 'p' }], warnings: [] }, answers: {} } });
    expect(progress.length).toBeGreaterThan(2_000_000);
    const backup = parseFullBackup(JSON.stringify({ format: 'blanklearn-backup-v1', entries: { 'blanklearn:set:v1:abc12345': progress } }));
    expect(backup?.entries['blanklearn:set:v1:abc12345']).toBe(progress);
    expect(backup?.dropped).toEqual([]);
    localStorage.clear();
    expect(await restoreFullBackup(backup!)).toBe(true);
    expect(JSON.parse(localStorage.getItem('blanklearn:set:v1:abc12345')!).edits.added).toEqual([{ term: 'T', definition: 'D' }]);
  });

  it('scrubs secrets planted in settings on restore and export', async () => {
    const settings = JSON.stringify({ dailyGoal: 20, ai: { connections: [{ id: 'openai', type: 'openai', apiKey: 'sk-planted', picked: ['gpt-5-mini'] }], active: null } });
    const backup = parseFullBackup(JSON.stringify({ format: 'blanklearn-backup-v1', entries: { 'blanklearn:settings:v1': settings } }));
    expect(JSON.stringify(backup)).not.toContain('sk-planted');
    expect(await restoreFullBackup(backup!)).toBe(true);
    expect(localStorage.getItem('blanklearn:settings:v1')).not.toContain('sk-planted');
    expect(buildFullBackup()).not.toContain('sk-planted');
  });

  it('round-trips quiz review boxes inside the quizzes entry (#281)', async () => {
    const quiz = createQuiz({
      title: 'Cells',
      questions: [{ prompt: 'Which organelle makes ATP?', choices: ['Nucleus', 'Mitochondria'], answer: 1, why: '' }]
    })!;
    recordQuizOutcomes(quiz.id, [{ question: 0, correct: false }], 100, 1000);
    const backup = parseFullBackup(buildFullBackup(new Date('2026-12-07T00:00:00Z')));
    expect(backup?.entries['blanklearn:quizzes:v1']).toContain('"review"');
    localStorage.clear();
    expect(await restoreFullBackup(backup!)).toBe(true);
    expect(quizStore.get(quiz.id)?.review).toEqual({
      '0': {
        box: 1,
        due: 101,
        seen: 1,
        misses: 1,
        fsrs: expect.objectContaining({ stability: 0.212, due: 101, reviews: 1, lapses: 0 })
      }
    });
  });

  it('forgets other tabs’ pending write journals when everything is deleted', () => {
    // A tab that closed mid-write leaves a journal row tagged with its writer.
    // Delete-everything must drop those too, or the next launch replays the
    // row and brings the deleted library back.
    localStorage.setItem('blanklearn:notes:v1', '[]');
    localStorage.setItem('blanklearn-journal:v1:deadtab99:blanklearn%3Anotes%3Av1', JSON.stringify({ v: 1, writer: 'deadtab99', seq: 1, time: 1, op: 'put', key: 'blanklearn:notes:v1', value: '[]' }));
    deleteAllData();
    expect(localStorage.getItem('blanklearn:notes:v1')).toBeNull();
    expect(localStorage.getItem('blanklearn-journal:v1:deadtab99:blanklearn%3Anotes%3Av1')).toBeNull();
  });

  it('deletes only BlankLearn data and reports usage', () => {
    localStorage.setItem('blanklearn:theme', 'light');
    localStorage.setItem('other-app', 'x');
    expect(usedBytes()).toBe(('blanklearn:theme'.length + 5) * 2);
    deleteAllData();
    expect(ownKeys()).toEqual([]);
    expect(localStorage.getItem('other-app')).toBe('x');
    expect(formatBytes(2048)).toBe('2 KB');
  });
});

describe('backup contents', () => {
  it('counts sets, notes, quizzes and folders, and is empty for an empty backup', () => {
    const set = (id: string) => ({ id, title: 'Bio', sourceMarkdown: '# Bio\n\ntext', difficulty: 45, blankCount: 3, updatedAt: 1700000000000, score: null });
    const entries = {
      'blanklearn:recent:v1': JSON.stringify([set('setaa1234'), set('setbb1234'), set('setcc1234')]),
      'blanklearn:set:v1:abc123': '{}',
      'blanklearn:notes:v1': JSON.stringify([{ id: 'noteaa1234', title: 'N', body: 'hello', folderId: null, createdAt: 1, updatedAt: 2, setId: null }]),
      'blanklearn:folders:v1': 'not json'
    };
    expect(backupContents({ entries })).toBe('3 sets, 1 note');
    expect(backupContents({ entries: {} })).toBe('');
  });

  it('counts only the rows a collection parser would keep', () => {
    const entries = {
      'blanklearn:notes:v1': JSON.stringify([
        { id: 'noteaa1234', title: 'N', body: 'hello', folderId: null, createdAt: 1, updatedAt: 2, setId: null },
        { nope: true },
        { id: 42, body: 7 }
      ])
    };
    expect(backupContents({ entries })).toBe('1 note');
  });
});

describe('backup inner-payload validation', () => {
  const goodNote = { id: 'noteaa1234', title: 'Keep me', body: 'precious', folderId: null, createdAt: 1, updatedAt: 2, setId: null };
  const goodSet = { id: 'setaa1234', title: 'Bio', sourceMarkdown: '# Bio\n\ntext', difficulty: 45, blankCount: 3, updatedAt: 1700000000000, score: null };

  it('reports a truncated collection entry as dropped instead of restoring it silently', async () => {
    const file = JSON.stringify({
      format: 'blanklearn-backup-v1',
      exportedAt: '2026-01-01T00:00:00.000Z',
      entries: {
        'blanklearn:recent:v1': JSON.stringify([goodSet]),
        'blanklearn:notes:v1': '[{"id":"noteaa1234","title":"Keep me","body":"precious"'
      }
    });
    const parsed = parseFullBackup(file)!;
    expect(parsed.dropped).toContain('blanklearn:notes:v1');
    expect(parsed.entries['blanklearn:notes:v1']).toBeUndefined();
    expect(backupContents(parsed)).toBe('1 set');
    expect(droppedEntryLabels(parsed.dropped)).toContain('notes');
  });

  it('keeps the readable rows of a partly malformed entry and reports the rest as partial', async () => {
    const file = JSON.stringify({
      format: 'blanklearn-backup-v1',
      exportedAt: '2026-01-01T00:00:00.000Z',
      entries: {
        'blanklearn:notes:v1': JSON.stringify([goodNote, { nope: true }, { id: 42, body: 7 }])
      }
    });
    const parsed = parseFullBackup(file)!;
    expect(parsed.partial).toEqual(['blanklearn:notes:v1']);
    expect(parsed.dropped).toEqual([]);
    expect(JSON.parse(parsed.entries['blanklearn:notes:v1']!)).toEqual([goodNote]);
    expect(backupContents(parsed)).toBe('1 note');
    localStorage.clear();
    expect(await restoreFullBackup(parsed)).toBe(true);
    expect(JSON.parse(localStorage.getItem('blanklearn:notes:v1')!)).toEqual([goodNote]);
  });

  it('refuses a hand-built backup with a malformed collection entry without touching storage', async () => {
    localStorage.setItem('blanklearn:notes:v1', JSON.stringify([goodNote]));
    const existing = localStorage.getItem('blanklearn:notes:v1');
    const handBuilt = {
      format: 'blanklearn-backup-v1' as const,
      exportedAt: '',
      entries: { 'blanklearn:notes:v1': '[{"id":"noteaa1234","title":"x"' },
      dropped: []
    };
    expect(await restoreFullBackup(handBuilt)).toBe(false);
    expect(localStorage.getItem('blanklearn:notes:v1')).toBe(existing);
    // Partly malformed rows are refused too: a restore is all-or-nothing.
    const partial = {
      format: 'blanklearn-backup-v1' as const,
      exportedAt: '',
      entries: { 'blanklearn:notes:v1': JSON.stringify([goodNote, { nope: true }]) },
      dropped: []
    };
    expect(await restoreFullBackup(partial)).toBe(false);
    expect(localStorage.getItem('blanklearn:notes:v1')).toBe(existing);
  });
});

describe('settings', () => {
  it('keeps a refused settings save pending for the banner, backup and retry', () => {
    resetSaveHealth();
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    saveSettings({ ...parseSettings(null), dailyGoal: 7 });
    spy.mockRestore();
    expect(currentSaveProblem()).toBe('quota');
    expect(unsavedEntries()[SETTINGS_KEY]).toContain('"dailyGoal":7');
    expect(retryUnsaved()).toBe(true);
    expect(localStorage.getItem(SETTINGS_KEY)).toContain('"dailyGoal":7');
    expect(currentSaveProblem()).toBeNull();
  });

  it('falls back field by field and clamps the daily goal', () => {
    expect(parseSettings(null).dailyGoal).toBe(DEFAULT_GOAL);
    const s = parseSettings(JSON.stringify({ dailyGoal: 9999, ai: { provider: 'nope', models: { openai: 'gpt-x', evil: 1 }, customBaseUrl: 'javascript:alert(1)' } }));
    expect(s.dailyGoal).toBe(500);
    expect(s.ai).toEqual({ connections: [], active: null, explainerEnabled: true, memoryEnabled: true, memoryWriteEnabled: true, memorySearchEnabled: true }); // an unknown provider sets nothing up
    const old = parseSettings(JSON.stringify({ ai: { provider: 'openai', models: { openai: 'gpt-x', evil: 1 } } }));
    expect(old.ai.connections.map((c) => [c.id, c.defaultModel])).toEqual([['openai', 'gpt-x']]);
  });
});
