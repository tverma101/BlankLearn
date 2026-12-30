// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BACKUP_ALL_FORMAT, backupContents, buildFullBackup, deleteAllData, droppedEntryLabels, formatBytes, ownKeys, parseFullBackup, restoreFullBackup, usedBytes, type FullBackup } from '../../src/client/backup';
import { getChatImage, putChatAudio, putChatImage } from '../../src/client/ai/chatImages';
import { currentSaveProblem, resetSaveHealth, retryUnsaved, unsavedEntries } from '../../src/client/saveHealth';
import { DEFAULT_GOAL, parseSettings, saveSettings, SETTINGS_KEY } from '../../src/client/settings';
import { createQuiz, quizStore, recordQuiz, recordQuizOutcomes } from '../../src/client/quizzes';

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

  it('frees chat media the restored backup no longer references (#382)', async () => {
    const conversationId = 'cwarm1234';
    const kept = await putChatImage({ conversationId, name: 'kept' }, { blob: new Blob(['a']), mime: 'image/png', width: 1, height: 1 });
    const keptAudio = await putChatAudio({ conversationId, name: 'kept audio' }, { blob: new Blob(['w']), seconds: 1 });
    const unreferenced = await putChatImage({ conversationId, name: 'unreferenced' }, { blob: new Blob(['x']), mime: 'image/png', width: 1, height: 1 });
    const orphan = await putChatImage({ conversationId: 'ccold1234', name: 'orphan' }, { blob: new Blob(['b']), mime: 'image/png', width: 1, height: 1 });
    const conversation = {
      id: conversationId,
      title: 'Chat',
      createdAt: 1,
      updatedAt: 2,
      messages: [{ role: 'user', content: 'look and listen', at: 2, images: [kept], audio: [keptAudio] }]
    };
    const backup: FullBackup = {
      format: BACKUP_ALL_FORMAT,
      exportedAt: '',
      entries: { 'blanklearn:chat:v2': JSON.stringify([conversation]) },
      dropped: []
    };
    expect(await restoreFullBackup(backup)).toBe(true);
    expect(await getChatImage(orphan.id)).toBeNull();
    expect(await getChatImage(unreferenced.id)).toBeNull();
    expect(await getChatImage(kept.id)).not.toBeNull();
    expect(await getChatImage(keptAudio.id)).not.toBeNull();
    // A backup with no chats at all leaves no media behind.
    expect(await restoreFullBackup({ ...backup, entries: {} })).toBe(true);
    expect(await getChatImage(kept.id)).toBeNull();
    expect(await getChatImage(keptAudio.id)).toBeNull();

    // A legacy chat keeps only the media its restored messages reference.
    const legacyImage = await putChatImage({ conversationId: 'legacy', name: 'legacy' }, { blob: new Blob(['c']), mime: 'image/png', width: 1, height: 1 });
    const legacyUnreferenced = await putChatImage({ conversationId: 'legacy', name: 'legacy extra' }, { blob: new Blob(['e']), mime: 'image/png', width: 1, height: 1 });
    const otherImage = await putChatImage({ conversationId: 'cother1234', name: 'other' }, { blob: new Blob(['d']), mime: 'image/png', width: 1, height: 1 });
    const legacy = JSON.stringify([{ role: 'user', content: 'hi', at: 1, images: [legacyImage] }]);
    expect(await restoreFullBackup({ ...backup, entries: { 'blanklearn:chat:v1': legacy } })).toBe(true);
    expect(await getChatImage(otherImage.id)).toBeNull();
    expect(await getChatImage(legacyUnreferenced.id)).toBeNull();
    expect(await getChatImage(legacyImage.id)).not.toBeNull();
    expect(await restoreFullBackup({ ...backup, entries: {} })).toBe(true);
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

  it('brings game and quiz options back (#641)', async () => {
    const options = {
      'blanklearn:game-settings:v1': '{"timer":true,"seconds":15,"roundSize":10,"breaks":true,"faceDown":false}',
      'blanklearn:quiz-settings:v1': '{"exam":true,"shuffle":false}'
    };
    for (const [key, value] of Object.entries(options)) localStorage.setItem(key, value);
    const backup = parseFullBackup(buildFullBackup(new Date('2026-12-07T00:00:00Z')))!;
    localStorage.clear();
    expect(await restoreFullBackup(backup)).toBe(true);
    for (const [key, value] of Object.entries(options)) expect(localStorage.getItem(key)).toBe(value);
  });

  it('leaves out the old sidebar setting without asking about it', () => {
    const text = JSON.stringify({ format: 'blanklearn-backup-v1', exportedAt: '2026-12-07T00:00:00Z', entries: { 'blanklearn:rail': 'closed', 'blanklearn:nonsense': 'x' } });
    const backup = parseFullBackup(text);
    expect(backup?.entries).toEqual({});
    expect(backup?.dropped).toEqual(['blanklearn:nonsense']);
  });

  it('accepts the type filter older versions saved, instead of calling it unrecognised (#7)', () => {
    localStorage.setItem('blanklearn:library-filter', 'deck');
    const backup = parseFullBackup(buildFullBackup(new Date('2026-12-07T00:00:00Z')));
    expect(backup?.entries['blanklearn:library-filter']).toBe('deck');
    expect(backup?.dropped).toEqual([]);
    expect(droppedEntryLabels(['blanklearn:library-filter'])).toEqual(['the type filter']);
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
    expect(droppedEntryLabels(['blanklearn:media:v1:abc12345'])).toEqual(['1 image']);
    expect(droppedEntryLabels(['blanklearn:media:v1:abc12345', 'blanklearn:media:v1:def67890'])).toEqual(['2 images']);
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

  it('round-trips recent quiz sittings independent of best and last', async () => {
    const quiz = createQuiz({ title: 'Cells', questions: [{ prompt: 'Cells?', choices: ['A', 'B'], answer: 0, why: '' }] })!;
    recordQuiz(quiz.id, { correct: 1, total: 1 }, 100);
    recordQuiz(quiz.id, { correct: 0, total: 1 }, 200);
    recordQuiz(quiz.id, { correct: 0, total: 1 }, 300);
    const backup = parseFullBackup(buildFullBackup());
    localStorage.clear();
    expect(await restoreFullBackup(backup!)).toBe(true);
    expect(quizStore.get(quiz.id)?.sittings?.map((score) => score.at)).toEqual([100, 200, 300]);
    const row = quizStore.get(quiz.id)!;
    const damaged = parseFullBackup(JSON.stringify({ format: BACKUP_ALL_FORMAT, entries: {
      'blanklearn:quizzes:v1': JSON.stringify([{ ...row, sittings: [...row.sittings!, { at: 400, correct: 4, total: 1 }] }])
    } }));
    expect(damaged?.partial).toEqual(['blanklearn:quizzes:v1']);
    expect(damaged?.dropped).toEqual([]);
    const malformed = parseFullBackup(JSON.stringify({ format: BACKUP_ALL_FORMAT, entries: {
      'blanklearn:quizzes:v1': JSON.stringify([{ ...row, sittings: { old: row.sittings } }])
    } }));
    expect(malformed?.partial).toEqual(['blanklearn:quizzes:v1']);
    expect(malformed?.dropped).toEqual([]);
    const { sittings: _newHistory, ...legacyRow } = row;
    const legacy = parseFullBackup(JSON.stringify({ format: BACKUP_ALL_FORMAT, entries: {
      'blanklearn:quizzes:v1': JSON.stringify([legacyRow])
    } }));
    expect(legacy?.partial).toEqual([]);
    expect(legacy?.dropped).toEqual([]);
    deleteAllData();
    expect(quizStore.get(quiz.id)).toBeUndefined();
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

  it('counts saved Create work, prioritising the v2 list over legacy history', () => {
    const legacy = JSON.stringify({ topic: 'Cells', turns: [] });
    const creation = { id: 'creation1', title: 'Cells', createdAt: 1, updatedAt: 2, state: { topic: 'Cells' } };
    expect(backupContents({ entries: { 'blanklearn:create:v1': legacy } })).toBe('1 creation');
    expect(backupContents({ entries: { 'blanklearn:create:v1': legacy, 'blanklearn:create:v2': '[]' } })).toBe('');
    expect(backupContents({ entries: { 'blanklearn:create:v2': JSON.stringify([creation, null, { ...creation, id: 'creation2' }]) } })).toBe('2 creations');
  });

  it('counts chats, so a chat-only backup is not called empty (#381)', () => {
    const conversation = { id: 'cwarm1234', title: 'Chat', createdAt: 1, updatedAt: 2, messages: [] };
    expect(backupContents({ entries: { 'blanklearn:chat:v2': JSON.stringify([conversation]) } })).toBe('1 chat');
    // A legacy v1 thread counts as the one chat it becomes.
    const legacy = JSON.stringify([{ role: 'user', content: 'hi', at: 1 }]);
    expect(backupContents({ entries: { 'blanklearn:chat:v1': legacy } })).toBe('1 chat');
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

  it('preserves the disabled daily goal through full backup and restore', async () => {
    const focusTimer = { focusMinutes: 40, breakMinutes: 10, visible: false };
    saveSettings({ ...parseSettings(null), dailyGoal: 0, focusTimer });
    const backup = parseFullBackup(buildFullBackup())!;
    saveSettings({ ...parseSettings(null), dailyGoal: 42 });
    expect(await restoreFullBackup(backup)).toBe(true);
    expect(parseSettings(localStorage.getItem(SETTINGS_KEY))).toMatchObject({ dailyGoal: 0, focusTimer });
  });

  it('falls back field by field and clamps the daily goal', () => {
    expect(parseSettings(null).dailyGoal).toBe(DEFAULT_GOAL);
    expect(parseSettings(null).confirmReads).toBe(false);
    expect(parseSettings('{"confirmReads":true}').confirmReads).toBe(true);
    const s = parseSettings(JSON.stringify({ dailyGoal: 9999, ai: { provider: 'nope', models: { openai: 'gpt-x', evil: 1 }, customBaseUrl: 'javascript:alert(1)' } }));
    expect(s.dailyGoal).toBe(500);
    expect(s.ai).toEqual({ connections: [], active: null, explainerEnabled: true, memoryEnabled: true, memoryWriteEnabled: true, memorySearchEnabled: true }); // an unknown provider sets nothing up
    const old = parseSettings(JSON.stringify({ ai: { provider: 'openai', models: { openai: 'gpt-x', evil: 1 } } }));
    expect(old.ai.connections.map((c) => [c.id, c.defaultModel])).toEqual([['openai', 'gpt-x']]);
  });
});

describe('non-collection restore validation (W3-01, W3-13)', () => {
  const goodNote = { id: 'noteaa1234', title: 'Keep me', body: 'precious', folderId: null, createdAt: 1, updatedAt: 2, setId: null };
  const parse = (entries: Record<string, string>) => parseFullBackup(JSON.stringify({ format: 'blanklearn-backup-v1', entries }))!;

  it('drops and names truncated session, chat, Create, progress and media entries instead of restoring them verbatim', () => {
    const parsed = parse({
      'blanklearn:v1': '{"version":1,"sourceMarkdown":"truncated',
      'blanklearn:chat:v1': '[{"role":"user","content":"hi"',
      'blanklearn:chat:v2': '[{"id":"c1","title":"x"',
      'blanklearn:create:v1': '{"topic":"half written',
      'blanklearn:create:v2': '[{"id":"creation1","title":"x"',
      'blanklearn:set:v1:abc12345': '{"review":',
      'blanklearn:media:v1:abc12345': '{"v":1,"mime":"image/png","data":"AA',
      'blanklearn:notes:v1': JSON.stringify([goodNote])
    });
    expect(parsed.dropped).toEqual([
      'blanklearn:chat:v1',
      'blanklearn:chat:v2',
      'blanklearn:create:v1',
      'blanklearn:create:v2',
      'blanklearn:media:v1:abc12345',
      'blanklearn:set:v1:abc12345',
      'blanklearn:v1'
    ]);
    expect(Object.keys(parsed.entries)).toEqual(['blanklearn:notes:v1']);
    expect(parsed.partial).toEqual([]);
    expect(droppedEntryLabels(parsed.dropped)).toEqual(
      expect.arrayContaining(['the open set and unsent draft', 'chat history', 'saved Create work', 'progress for 1 set', '1 image'])
    );
    expect(backupContents(parsed)).toBe('1 note');
  });

  it('drops JSON that parses but its own parser rejects entirely, for session, chat, Create and media', () => {
    const parsed = parse({
      'blanklearn:v1': JSON.stringify({ version: 99, sourceMarkdown: 'x', draftMarkdown: 'y' }),
      'blanklearn:chat:v2': '{"conversations":[]}',
      'blanklearn:create:v2': '{"creations":[]}',
      'blanklearn:media:v1:abc12345': '{"v":2,"mime":"image/png","data":"AAAA"}',
      'blanklearn:notes:v1': JSON.stringify([goodNote])
    });
    expect(parsed.dropped).toEqual(['blanklearn:chat:v2', 'blanklearn:create:v2', 'blanklearn:media:v1:abc12345', 'blanklearn:v1']);
    expect(Object.keys(parsed.entries)).toEqual(['blanklearn:notes:v1']);
  });

  it('keeps valid session, chat, Create, progress and media entries byte for byte, valid empties included', () => {
    const session = JSON.stringify({
      version: 1, sourceMarkdown: 'notes', difficulty: 45, generationInput: null, exercise: null,
      answers: {}, answersBySet: {}, draftMarkdown: 'unsent draft', grade: null, retryBlankIds: []
    });
    const media = JSON.stringify({ v: 1, mime: 'image/png', data: 'AAAA', at: 1 });
    const entries = {
      'blanklearn:v1': session,
      'blanklearn:chat:v1': '[]',
      'blanklearn:chat:v2': '[]',
      'blanklearn:create:v1': '{}',
      'blanklearn:create:v2': '[]',
      'blanklearn:set:v1:abc12345': '{}',
      'blanklearn:media:v1:abc12345': media,
      'blanklearn:notes:v1': JSON.stringify([goodNote])
    };
    const parsed = parse(entries);
    expect(parsed.dropped).toEqual([]);
    expect(parsed.partial).toEqual([]);
    expect(parsed.entries).toEqual(entries);
  });

  it('reports mixed readable and unreadable chat rows/messages without changing their raw payload', () => {
    const goodMessage = { role: 'user', content: 'keep this', at: 1 };
    const badMessage = { role: 'assistant', at: 2 };
    const good = { id: 'chatgood', title: 'Chat', createdAt: 1, updatedAt: 2, messages: [goodMessage] };
    const damaged = [
      { key: 'blanklearn:chat:v1', rows: [goodMessage, badMessage] },
      { key: 'blanklearn:chat:v2', rows: [good, { id: 'broken' }] },
      { key: 'blanklearn:chat:v2', rows: [{ ...good, messages: [goodMessage, badMessage] }] },
      { key: 'blanklearn:chat:v2', rows: [{ ...good, messages: { broken: true } }] },
      // The older duplicate ID must not mask the newer thread’s unreadable message.
      { key: 'blanklearn:chat:v2', rows: [{ ...good, updatedAt: 3, messages: [badMessage] }, good] }
    ];
    for (const { key, rows } of damaged) {
      const entries = { [key]: JSON.stringify(rows) };
      const backup = parse(entries);
      expect(backup.dropped).toEqual([]);
      expect(backup.partial).toEqual([key]);
      expect(backup.entries).toEqual(entries);
    }
    const valid = { 'blanklearn:chat:v1': JSON.stringify([goodMessage]), 'blanklearn:chat:v2': JSON.stringify([good]) };
    expect(parse(valid).partial).toEqual([]);
    expect(parse(valid).entries).toEqual(valid);
  });

  it('refuses a hand-built backup carrying a malformed session or media entry, without touching storage', async () => {
    const goodSession = JSON.stringify({
      version: 1, sourceMarkdown: 'keep', difficulty: 45, generationInput: null, exercise: null,
      answers: {}, answersBySet: {}, draftMarkdown: 'keep draft', grade: null, retryBlankIds: []
    });
    localStorage.setItem('blanklearn:v1', goodSession);
    localStorage.setItem('blanklearn:notes:v1', JSON.stringify([goodNote]));
    const handBuilt = (entries: Record<string, string>) => ({ format: 'blanklearn-backup-v1' as const, exportedAt: '', entries, dropped: [] });
    expect(await restoreFullBackup(handBuilt({ 'blanklearn:v1': '{"version":1,"sourceMarkdown":"truncated', 'blanklearn:notes:v1': JSON.stringify([goodNote]) }))).toBe(false);
    expect(localStorage.getItem('blanklearn:v1')).toBe(goodSession);
    expect(await restoreFullBackup(handBuilt({ 'blanklearn:media:v1:abc12345': 'not a media payload', 'blanklearn:notes:v1': JSON.stringify([goodNote]) }))).toBe(false);
    expect(localStorage.getItem('blanklearn:notes:v1')).toBe(JSON.stringify([goodNote]));
    expect(localStorage.getItem('blanklearn:media:v1:abc12345')).toBeNull();
  });

  it('drops malformed decks, folders and recent entries like the other collections', () => {
    const parsed = parse({
      'blanklearn:decks:v1': '[{"id":"deckaa1234","title":"cut off"',
      'blanklearn:folders:v1': '{"not":"a list"}',
      'blanklearn:recent:v1': '[{"id":"setaa1234","title":"cut"',
      'blanklearn:notes:v1': JSON.stringify([goodNote])
    });
    expect(parsed.dropped).toEqual(['blanklearn:decks:v1', 'blanklearn:folders:v1', 'blanklearn:recent:v1']);
    expect(Object.keys(parsed.entries)).toEqual(['blanklearn:notes:v1']);
  });

  it('keeps Create v1 and v2 histories over 2M characters on the library cap (W3-13)', () => {
    const bigTitle = 'x'.repeat(2_100_000);
    const createV2 = JSON.stringify([{ id: 'creation1', title: bigTitle, createdAt: 1, updatedAt: 1, state: {} }]);
    const createV1 = JSON.stringify({ topic: bigTitle, turns: [] });
    expect(createV2.length).toBeGreaterThan(2_000_000);
    expect(createV1.length).toBeGreaterThan(2_000_000);
    const parsed = parse({ 'blanklearn:create:v2': createV2, 'blanklearn:create:v1': createV1 });
    expect(parsed.entries['blanklearn:create:v2']).toBe(createV2);
    expect(parsed.entries['blanklearn:create:v1']).toBe(createV1);
    expect(parsed.dropped).toEqual([]);
  });

  it('still drops a chat entry past the 60M library cap', () => {
    const parsed = parse({ 'blanklearn:chat:v2': 'x'.repeat(60_000_001) });
    expect(parsed.dropped).toEqual(['blanklearn:chat:v2']);
    expect(parsed.entries).toEqual({});
  }, 30_000);
});

describe('sub-row drops and raw-row preservation (W3-02)', () => {
  const parse = (entries: Record<string, string>) => parseFullBackup(JSON.stringify({ format: 'blanklearn-backup-v1', entries }))!;
  const goodQ = { prompt: 'Q?', choices: ['a', 'b'], answer: 0, why: '' };
  const badQ = { prompt: 'Dup?', choices: ['same', 'same'], answer: 0, why: '' };

  it('reports a quiz that loses a question inside a surviving row as partial, keeping the raw row', async () => {
    const quizRow = { id: 'quizaa1234', title: 'T', folderId: null, questions: [goodQ, badQ], createdAt: 1, updatedAt: 2, best: null, last: null, review: {}, futureField: 'from a newer version' };
    const parsed = parse({ 'blanklearn:quizzes:v1': JSON.stringify([quizRow]) });
    expect(parsed.partial).toEqual(['blanklearn:quizzes:v1']);
    expect(parsed.dropped).toEqual([]);
    // The surviving row is the original raw object, newer fields and all.
    expect(JSON.parse(parsed.entries['blanklearn:quizzes:v1']!)).toEqual([quizRow]);
    localStorage.clear();
    expect(await restoreFullBackup(parsed)).toBe(true);
    expect(JSON.parse(localStorage.getItem('blanklearn:quizzes:v1')!)).toEqual([quizRow]);
  });

  it('reports a deck that loses an empty slide inside a surviving row as partial, keeping the raw row', () => {
    const slide = (title: string) => ({ layout: 'title', title, subtitle: '', points: [], body: '', quote: '', by: '', big: '', visual: '', notes: '' });
    const deckRow = { id: 'deckaa1234', title: 'D', folderId: null, theme: 'auto', slides: [slide('Shown'), slide('')], createdAt: 1, updatedAt: 1, futureField: 'keep me' };
    const parsed = parse({ 'blanklearn:decks:v1': JSON.stringify([deckRow]) });
    expect(parsed.partial).toEqual(['blanklearn:decks:v1']);
    expect(parsed.dropped).toEqual([]);
    expect(JSON.parse(parsed.entries['blanklearn:decks:v1']!)).toEqual([deckRow]);
  });

  it('writes surviving rows back as their original raw JSON when another row is dropped', () => {
    const good = { id: 'noteaa1234', title: 'Keep me', body: 'precious', folderId: null, createdAt: 1, updatedAt: 2, setId: null, futureField: { nested: [1, 2] } };
    const parsed = parse({ 'blanklearn:notes:v1': JSON.stringify([good, { nope: true }]) });
    expect(parsed.partial).toEqual(['blanklearn:notes:v1']);
    expect(JSON.parse(parsed.entries['blanklearn:notes:v1']!)).toEqual([good]);
  });

});

describe('folders library cap (W3-08)', () => {
  it('keeps a valid folders entry over 2M characters on the library cap', () => {
    const rows = Array.from({ length: 30_000 }, (_, i) => ({
      id: `f${String(i).padStart(7, '0')}`,
      name: `Folder number ${i}`,
      color: 'cobalt',
      parentId: null,
      createdAt: 1,
      updatedAt: 1
    }));
    const text = JSON.stringify(rows);
    expect(text.length).toBeGreaterThan(2_000_000);
    const parsed = parseFullBackup(JSON.stringify({ format: 'blanklearn-backup-v1', entries: { 'blanklearn:folders:v1': text } }))!;
    expect(parsed.dropped).toEqual([]);
    expect(parsed.entries['blanklearn:folders:v1']).toBe(text);
    expect(backupContents(parsed)).toBe('30000 folders');
  });
});

describe('saved study mixes in backup', () => {
  const key = 'blanklearn:study-mixes:v1';
  const parse = (entries: Record<string, string>) => parseFullBackup(JSON.stringify({ format: 'blanklearn-backup-v1', entries }))!;

  it('round-trips valid study mixes', async () => {
    const mixes = { folder001: 'setaa1234', folder002: 'setbb5678' };
    localStorage.setItem(key, JSON.stringify(mixes));
    const backup = parseFullBackup(buildFullBackup(new Date('2026-12-07T00:00:00Z')))!;
    expect(JSON.parse(backup.entries[key]!)).toEqual(mixes);
    expect(backupContents(backup)).toBe('2 study mixes');
    localStorage.clear();
    expect(await restoreFullBackup(backup)).toBe(true);
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual(mixes);
  });

  it('drops malformed study mixes and labels the dropped entry', () => {
    const parsed = parse({ [key]: JSON.stringify({ folder001: 7, folder002: 'setaa1234' }) });
    expect(parsed.dropped).toEqual([key]);
    expect(droppedEntryLabels(parsed.dropped)).toEqual(['saved study mixes']);
    expect(parsed.entries).toEqual({});
  });
});
