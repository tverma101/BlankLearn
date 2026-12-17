import { describe, expect, it } from 'vitest';
import {
  loadSession,
  parsePersistedSession,
  saveSession,
  serializeSession,
  STORAGE_KEY,
  type PersistedSession
} from '../../src/client/storage';
import { carryAnswers } from '../../src/client/blankEdits';
import { GENERATION_INPUT, makeGenerateResponse, makeGradeResponse } from './fixtures';

function validSession(): Omit<PersistedSession, 'version'> {
  return {
    sourceMarkdown: GENERATION_INPUT.sourceMarkdown,
    difficulty: 70,
    generationInput: GENERATION_INPUT,
    exercise: makeGenerateResponse(),
    answers: { BL000001: 'mitochondria', BL000002: '' },
    answersBySet: {
      abc12345: {
        answers: { BL000001: 'kept' },
        blanks: [makeGenerateResponse().blanks[0]!]
      }
    },
    draftMarkdown: 'unsent draft',
    grade: makeGradeResponse(),
    retryBlankIds: ['BL000002']
  };
}

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
}

describe('session persistence', () => {
  it('round-trips a full session including the exact generationInput', () => {
    const parsed = parsePersistedSession(serializeSession(validSession()));
    expect(parsed?.exercise?.exerciseId).toBe('exercise-test-1');
    expect(parsed?.generationInput).toEqual(GENERATION_INPUT);
    expect(parsed?.grade?.score.correct).toBe(1);
    expect(parsed?.retryBlankIds).toEqual(['BL000002']);
    // Parse keeps each blank's id and range (all restore needs); other fields are dropped.
    expect(parsed?.answersBySet.abc12345?.answers).toEqual({ BL000001: 'kept' });
    expect(parsed?.answersBySet.abc12345?.blanks).toHaveLength(1);
    expect(parsed?.answersBySet.abc12345?.blanks[0]).toMatchObject({
      blankId: makeGenerateResponse().blanks[0]!.blankId,
      range: makeGenerateResponse().blanks[0]!.range
    });
    expect(parsed?.draftMarkdown).toBe('unsent draft');
  });

  it('keeps a draft-only session, and drops malformed per-set answers', () => {
    const raw = JSON.stringify({
      version: 1,
      sourceMarkdown: '',
      difficulty: 45,
      generationInput: null,
      exercise: null,
      answers: {},
      answersBySet: {
        good: { answers: { B1: 'x', B2: 3 }, blanks: [{ blankId: 'B1', range: { start: 0, end: 3 } }, { nope: true }] },
        bad: 'nope',
        alsobad: [1]
      },
      draftMarkdown: 'still typing',
      grade: null,
      retryBlankIds: []
    });
    const parsed = parsePersistedSession(raw);
    expect(parsed?.draftMarkdown).toBe('still typing');
    expect(parsed?.answersBySet).toEqual({
      good: { answers: { B1: 'x' }, blanks: [{ blankId: 'B1', range: { start: 0, end: 3 } }] }
    });
  });

  it('treats the old sourceMarkdown draft as the draft when the new field is missing', () => {
    const raw = JSON.stringify({
      version: 1,
      sourceMarkdown: 'typed before the upgrade',
      difficulty: 45,
      generationInput: null,
      exercise: null,
      answers: {},
      grade: null,
      retryBlankIds: []
    });
    const parsed = parsePersistedSession(raw);
    expect(parsed?.draftMarkdown).toBe('typed before the upgrade');
    expect(parsed?.answersBySet).toEqual({});
  });

  it('keeps pasted feedback but drops an exercise that has no grading input', () => {
    const raw = JSON.stringify({
      version: 1,
      sourceMarkdown: 'keep me',
      difficulty: 30,
      generationInput: null,
      exercise: makeGenerateResponse(),
      answers: {},
      grade: null,
      retryBlankIds: []
    });
    const parsed = parsePersistedSession(raw);
    expect(parsed?.sourceMarkdown).toBe('keep me');
    expect(parsed?.exercise).toBeNull();
  });

  it('rejects garbage, wrong versions and empty sessions', () => {
    expect(parsePersistedSession('not json')).toBeNull();
    expect(parsePersistedSession(null)).toBeNull();
    expect(parsePersistedSession(JSON.stringify({ version: 99, sourceMarkdown: 'x' }))).toBeNull();
    expect(
      parsePersistedSession(
        JSON.stringify({ version: 1, sourceMarkdown: '', difficulty: 45, generationInput: null, exercise: null })
      )
    ).toBeNull();
  });

  it('clamps difficulty and drops malformed grades/answers', () => {
    const raw = JSON.stringify({
      version: 1,
      sourceMarkdown: 'text',
      difficulty: 140,
      generationInput: GENERATION_INPUT,
      exercise: makeGenerateResponse(),
      answers: { BL000001: 42, BL000002: 'ok' },
      grade: { nope: true },
      retryBlankIds: 'oops'
    });
    const parsed = parsePersistedSession(raw);
    expect(parsed?.difficulty).toBe(100);
    expect(parsed?.answers).toEqual({ BL000002: 'ok' });
    expect(parsed?.grade).toBeNull();
    expect(parsed?.retryBlankIds).toEqual([]);
  });

  it('drops exercises saved under a different cloze algorithm while keeping the source', () => {
    const session = validSession();
    const raw = serializeSession({
      ...session,
      exercise: { ...session.exercise!, algorithmVersion: 'blanklearn-cloze-v0' }
    });
    const parsed = parsePersistedSession(raw);
    expect(parsed?.sourceMarkdown).toBe(GENERATION_INPUT.sourceMarkdown);
    expect(parsed?.exercise).toBeNull();
    expect(parsed?.grade).toBeNull();
  });

  it('keeps the open set\'s typed answers when its exercise came from an older engine', () => {
    const session = { ...validSession(), setId: 'openset1' };
    const exercise = { ...session.exercise!, algorithmVersion: 'blanklearn-cloze-v0' };
    const parsed = parsePersistedSession(serializeSession({ ...session, exercise }));
    expect(parsed?.answersBySet.openset1?.answers).toEqual(session.answers);
    // Restoring follows ranges, so a blank the new engine adds in front cannot shift an answer.
    const [first] = exercise.blanks;
    const after = [{ ...first!, blankId: 'BL000001', range: { start: 0, end: 1 } }, { ...first!, blankId: 'BL000002' }];
    const saved = parsed!.answersBySet.openset1!;
    expect(carryAnswers(saved.blanks, saved.answers, after)).toEqual({ BL000001: '', BL000002: 'mitochondria' });
    // Answers the learner cleared stay cleared.
    const cleared = parsePersistedSession(
      serializeSession({ ...session, exercise, answers: { BL000001: '' }, answersBySet: { openset1: saved } })
    );
    expect(cleared?.answersBySet.openset1).toBeUndefined();
  });

  it('drops an exercise whose blanks lack the fields the page renders, keeping the source', () => {
    const session = validSession();
    const exercise = { ...session.exercise!, blanks: [{ blankId: 'BL000001' }] } as unknown as NonNullable<typeof session.exercise>;
    const parsed = parsePersistedSession(serializeSession({ ...session, exercise, grade: null }));
    expect(parsed?.exercise).toBeNull();
    expect(parsed?.sourceMarkdown).toBe(GENERATION_INPUT.sourceMarkdown);
    expect(parsed?.grade).toBeNull();
  });

  it('keeps per-set answers another tab saved since this tab last saved (#2)', () => {
    const storage = new MemoryStorage();
    saveSession(validSession(), storage);
    // Another tab saves its own session over ours: a new per-set entry and a new draft.
    const other = {
      ...validSession(),
      draftMarkdown: 'other tab draft',
      answersBySet: { ...validSession().answersBySet, otherset1: { answers: { B1: 'other' }, blanks: [] } }
    };
    storage.setItem(STORAGE_KEY, serializeSession(other));
    // Our next save changes only the open answers; the draft and per-set map are as we last saved them.
    saveSession({ ...validSession(), answers: { BL000001: 'mine2', BL000002: '' } }, storage);
    const loaded = loadSession(storage);
    expect(loaded?.answersBySet.otherset1?.answers).toEqual({ B1: 'other' });
    expect(loaded?.draftMarkdown).toBe('other tab draft');
    expect(loaded?.answers.BL000001).toBe('mine2');
    // A deletion we make ourselves still lands when no other tab intervened.
    saveSession({ ...validSession(), answersBySet: {} }, storage);
    expect(loadSession(storage)?.answersBySet).toEqual({});
  });

  it('keeps the other tab’s answers and untouched draft on the first save after loading an empty session (W3-04)', () => {
    const storage = new MemoryStorage();
    // This tab loaded before anything was saved: it holds no base session.
    expect(loadSession(storage)).toBeNull();
    const blank = {
      sourceMarkdown: '', difficulty: 45, setId: null, generationInput: null, exercise: null,
      answers: {}, answersBySet: {}, draftMarkdown: '', grade: null, retryBlankIds: []
    };
    // Another tab saves first, with its own per-set answers and draft.
    const other = {
      ...blank,
      sourceMarkdown: 'other notes',
      draftMarkdown: 'other tab draft',
      answersBySet: { otherset1: { answers: { B1: 'other' }, blanks: [] } }
    };
    storage.setItem(STORAGE_KEY, serializeSession(other));
    // This tab's first save adds its own set's answers and leaves the draft
    // and source as they were when it loaded (empty): the other tab's survive.
    saveSession(
      { ...blank, answersBySet: { myset0001: { answers: { B1: 'mine' }, blanks: [] } } },
      storage
    );
    const loaded = loadSession(storage);
    expect(loaded?.answersBySet.otherset1?.answers).toEqual({ B1: 'other' });
    expect(loaded?.answersBySet.myset0001?.answers).toEqual({ B1: 'mine' });
    expect(loaded?.draftMarkdown).toBe('other tab draft');
    expect(loaded?.sourceMarkdown).toBe('other notes');
  });

  it('lets this tab’s own typed draft win on that first save, still keeping the other tab’s sets (W3-04)', () => {
    const storage = new MemoryStorage();
    expect(loadSession(storage)).toBeNull();
    const blank = {
      sourceMarkdown: '', difficulty: 45, setId: null, generationInput: null, exercise: null,
      answers: {}, answersBySet: {}, draftMarkdown: '', grade: null, retryBlankIds: []
    };
    storage.setItem(
      STORAGE_KEY,
      serializeSession({ ...blank, draftMarkdown: 'other draft', answersBySet: { otherset1: { answers: { B1: 'other' }, blanks: [] } } })
    );
    saveSession({ ...blank, draftMarkdown: 'my typed draft' }, storage);
    const loaded = loadSession(storage);
    expect(loaded?.draftMarkdown).toBe('my typed draft');
    expect(loaded?.answersBySet.otherset1?.answers).toEqual({ B1: 'other' });
  });

  it('merges same-set answers per blank when two tabs study one set (D1)', () => {
    const blank = {
      sourceMarkdown: 'notes',
      difficulty: 45,
      setId: 'setA111111',
      generationInput: null,
      exercise: null,
      grade: null,
      retryBlankIds: [] as string[]
    };
    const entry = (answers: Record<string, string>, tag: string) => ({
      answers,
      blanks: [{ blankId: tag, range: { start: 0, end: 1 } }] as never[]
    });
    const base = {
      ...blank,
      draftMarkdown: 'base draft',
      answers: { B1: 'base', B2: 'base', B3: 'base', B4: 'base' },
      answersBySet: {
        setA111111: entry({ B1: 'x', B2: 'y', B3: 'z' }, 'base'),
        setB222222: entry({ B1: 'only-base' }, 'base'),
        setC333333: entry({ B1: 'g' }, 'base')
      }
    };
    const storage = new MemoryStorage();
    storage.setItem(STORAGE_KEY, serializeSession(base));
    expect(loadSession(storage)?.answers.B1).toBe('base');
    // The other tab saves over ours: changed B1/B4, deleted B3; in setA
    // changed B2 and deleted B3; setC changed; blanks regenerated.
    storage.setItem(
      STORAGE_KEY,
      serializeSession({
        ...base,
        answers: { B1: 'theirs', B2: 'base', B4: 'theirs4' },
        answersBySet: {
          setA111111: entry({ B1: 'x', B2: 'theirs2' }, 'stored'),
          setB222222: entry({ B1: 'only-base' }, 'base'),
          setC333333: entry({ B1: 'g2' }, 'stored')
        }
      })
    );
    // Our save: changed B1/B2, left B3, deleted B4; setA changed B1 only;
    // the setB and setC entries are deleted outright.
    saveSession(
      {
        ...base,
        answers: { B1: 'mine', B2: 'mine2', B3: 'base' },
        answersBySet: { setA111111: entry({ B1: 'mine1', B2: 'y', B3: 'z' }, 'base') }
      },
      storage
    );
    const loaded = loadSession(storage);
    expect(loaded?.answers).toEqual({ B1: 'mine', B2: 'mine2', B4: 'theirs4' });
    // setB ends empty and we deleted it, so it is removed; setC's stored edit
    // keeps it (with the stored blanks); setA's blanks are the stored ones
    // because we left them unchanged from the base.
    expect(loaded?.answersBySet.setA111111?.answers).toEqual({ B1: 'mine1', B2: 'theirs2' });
    expect(loaded?.answersBySet.setA111111?.blanks).toEqual([{ blankId: 'stored', range: { start: 0, end: 1 } }]);
    expect(loaded?.answersBySet.setB222222).toBeUndefined();
    expect(loaded?.answersBySet.setC333333?.answers).toEqual({ B1: 'g2' });
    expect(loaded?.answersBySet.setC333333?.blanks).toEqual([{ blankId: 'stored', range: { start: 0, end: 1 } }]);
  });

  it('saves and loads through a Storage-like object under the versioned key', () => {
    const storage = new MemoryStorage();
    saveSession(validSession(), storage);
    expect(storage.getItem(STORAGE_KEY)).toContain('exercise-test-1');
    expect(loadSession(storage)?.answers.BL000001).toBe('mitochondria');
  });
});

describe('same-set concurrent edits merge per blank (D1)', () => {
  // Two tabs, each with its own storage view over one shared backing map,
  // like two windows over one localStorage. Each view tracks its own last
  // save, so saveSession can tell "the other tab saved since" apart.
  function sharedTabs() {
    const backing = new Map<string, string>();
    const view = () => ({
      getItem: (key: string) => backing.get(key) ?? null,
      setItem: (key: string, value: string) => void backing.set(key, value),
      removeItem: (key: string) => void backing.delete(key)
    });
    return { tabA: view(), tabB: view() };
  }

  const baseSession = () => ({
    ...validSession(),
    answers: { BL000001: 'one', BL000002: 'two' },
    answersBySet: {
      set000001: { answers: { B1000001: 's-one', B1000002: 's-two' }, blanks: [] }
    },
    draftMarkdown: 'shared draft'
  });

  it('keeps both tabs’ edits to different blanks of the open session', () => {
    const { tabA, tabB } = sharedTabs();
    saveSession(baseSession(), tabA);
    loadSession(tabA);
    loadSession(tabB);
    // Tab A types the first blank; tab B types the second, from the same base.
    saveSession({ ...baseSession(), answers: { BL000001: 'A-one', BL000002: 'two' } }, tabA);
    saveSession({ ...baseSession(), answers: { BL000001: 'one', BL000002: 'B-two' } }, tabB);
    expect(loadSession(tabA)?.answers).toEqual({ BL000001: 'A-one', BL000002: 'B-two' });
  });

  it('keeps both tabs’ edits to different blanks of the same saved set', () => {
    const { tabA, tabB } = sharedTabs();
    saveSession(baseSession(), tabA);
    loadSession(tabA);
    loadSession(tabB);
    saveSession(
      { ...baseSession(), answersBySet: { set000001: { answers: { B1000001: 'A-s1', B1000002: 's-two' }, blanks: [] } } },
      tabA
    );
    saveSession(
      { ...baseSession(), answersBySet: { set000001: { answers: { B1000001: 's-one', B1000002: 'B-s2' }, blanks: [] } } },
      tabB
    );
    expect(loadSession(tabA)?.answersBySet.set000001?.answers).toEqual({ B1000001: 'A-s1', B1000002: 'B-s2' });
  });

  it('lets the later save win a blank both tabs changed, keeping the other blank too', () => {
    const { tabA, tabB } = sharedTabs();
    saveSession(baseSession(), tabA);
    loadSession(tabA);
    loadSession(tabB);
    saveSession({ ...baseSession(), answers: { BL000001: 'A-val', BL000002: 'A-two' } }, tabA);
    saveSession({ ...baseSession(), answers: { BL000001: 'B-val', BL000002: 'two' } }, tabB);
    // BL000001 was changed by both tabs: tab B's newer write wins.
    // BL000002 was changed only by tab A: it survives tab B's save.
    expect(loadSession(tabA)?.answers).toEqual({ BL000001: 'B-val', BL000002: 'A-two' });
  });

  it('lands a blank deletion when the other tab left that blank unchanged', () => {
    const { tabA, tabB } = sharedTabs();
    saveSession(baseSession(), tabA);
    loadSession(tabA);
    loadSession(tabB);
    // Tab A changes only the second blank; tab B deletes the first.
    saveSession({ ...baseSession(), answers: { BL000001: 'one', BL000002: 'A-two' } }, tabA);
    saveSession({ ...baseSession(), answers: { BL000002: 'two' } }, tabB);
    expect(loadSession(tabA)?.answers).toEqual({ BL000002: 'A-two' });
  });

  it('keeps the stored blank when this tab deletes a blank the other tab just changed', () => {
    const { tabA, tabB } = sharedTabs();
    saveSession(baseSession(), tabA);
    loadSession(tabA);
    loadSession(tabB);
    saveSession({ ...baseSession(), answers: { BL000001: 'A-one', BL000002: 'two' } }, tabA);
    // Tab B deletes BL000001 from its older base: tab A's typed answer stands.
    saveSession({ ...baseSession(), answers: { BL000002: 'two' } }, tabB);
    expect(loadSession(tabA)?.answers).toEqual({ BL000001: 'A-one', BL000002: 'two' });
  });

  it('removes a set entry this tab deleted when the other tab left its blanks unchanged', () => {
    const { tabA, tabB } = sharedTabs();
    const base = {
      ...baseSession(),
      answersBySet: {
        set000001: { answers: { B1000001: 's-one' }, blanks: [] },
        set000002: { answers: { B2000001: 't-one', B2000002: 't-two' }, blanks: [] }
      }
    };
    saveSession(base, tabA);
    loadSession(tabA);
    loadSession(tabB);
    // Tab A edits one blank of set000002; tab B deletes set000001 outright
    // and edits a different blank of set000002 in the same save.
    saveSession(
      {
        ...base,
        answersBySet: {
          ...base.answersBySet,
          set000002: { answers: { B2000001: 'A-t1', B2000002: 't-two' }, blanks: [] }
        }
      },
      tabA
    );
    saveSession(
      { ...base, answersBySet: { set000002: { answers: { B2000001: 't-one', B2000002: 'B-t2' }, blanks: [] } } },
      tabB
    );
    const loaded = loadSession(tabA);
    expect(loaded?.answersBySet.set000001).toBeUndefined();
    expect(loaded?.answersBySet.set000002?.answers).toEqual({ B2000001: 'A-t1', B2000002: 'B-t2' });
  });

  it('keeps a set entry this tab deleted when the other tab changed its answers', () => {
    const { tabA, tabB } = sharedTabs();
    saveSession(baseSession(), tabA);
    loadSession(tabA);
    loadSession(tabB);
    saveSession(
      { ...baseSession(), answersBySet: { set000001: { answers: { B1000001: 'A-s1', B1000002: 's-two' }, blanks: [] } } },
      tabA
    );
    // Tab B deletes the whole set entry from its older base.
    saveSession({ ...baseSession(), answersBySet: {} }, tabB);
    // Per blank (D1): tab A's changed answer survives; the blank tab A left
    // alone takes tab B's deletion.
    expect(loadSession(tabA)?.answersBySet.set000001?.answers).toEqual({ B1000001: 'A-s1' });
  });

  it('keys active answers to the stored set when only the other tab switched sets (#375)', () => {
    const { tabA, tabB } = sharedTabs();
    const base = {
      ...baseSession(),
      setId: 'setA111111',
      answers: {},
      answersBySet: {}
    };
    saveSession(base, tabA);
    loadSession(tabA);
    loadSession(tabB);
    // Tab B switches to set B first. Tab A is still studying set A when its
    // save merges over tab B's write, so set B must keep tab B's answer while
    // tab A's typed answer is kept with set A.
    saveSession({ ...base, setId: 'setB222222', answers: { BL000001: 'answer from set B' } }, tabB);
    saveSession({ ...base, answers: { BL000001: 'answer from set A' } }, tabA);
    const loaded = loadSession(tabA);
    expect(loaded?.setId).toBe('setB222222');
    expect(loaded?.answers).toEqual({ BL000001: 'answer from set B' });
    expect(loaded?.answersBySet.setA111111?.answers).toEqual({ BL000001: 'answer from set A' });
  });

  it('keeps the winning set cohesive when the losing tab regenerated its own set (#375)', () => {
    const { tabA, tabB } = sharedTabs();
    const inputA = { ...GENERATION_INPUT, sourceMarkdown: 'notes A' };
    const inputARegenerated = { ...GENERATION_INPUT, sourceMarkdown: 'notes A regenerated', difficulty: 60 };
    const inputB = { ...GENERATION_INPUT, sourceMarkdown: 'notes B', difficulty: 45 };
    const exerciseA = makeGenerateResponse({ exerciseId: 'exercise-a-original' });
    const exerciseARegenerated = makeGenerateResponse({ exerciseId: 'exercise-a-regenerated' });
    const exerciseB = makeGenerateResponse({ exerciseId: 'exercise-b' });
    const base = {
      ...baseSession(),
      sourceMarkdown: 'notes A',
      difficulty: 45,
      setId: 'setA111111',
      generationInput: inputA,
      exercise: exerciseA,
      answers: { BL000001: '' },
      answersBySet: {},
      grade: null,
      retryBlankIds: []
    };
    saveSession(base, tabA);
    loadSession(tabA);
    loadSession(tabB);
    // Tab B switches to set B. Tab A never switches; it only regenerates the
    // already-open set A in place and then saves.
    saveSession(
      {
        ...base,
        sourceMarkdown: 'notes B',
        setId: 'setB222222',
        generationInput: inputB,
        exercise: exerciseB,
        answers: { BL000001: 'answer from set B' }
      },
      tabB
    );
    saveSession(
      {
        ...base,
        sourceMarkdown: 'notes A regenerated',
        difficulty: 60,
        generationInput: inputARegenerated,
        exercise: exerciseARegenerated,
        answers: { BL000001: '' }
      },
      tabA
    );
    const loaded = loadSession(tabA);
    expect(loaded?.setId).toBe('setB222222');
    expect(loaded?.sourceMarkdown).toBe('notes B');
    expect(loaded?.difficulty).toBe(45);
    expect(loaded?.generationInput).toEqual(inputB);
    expect(loaded?.exercise?.exerciseId).toBe('exercise-b');
    expect(loaded?.answers).toEqual({ BL000001: 'answer from set B' });
  });

  it('keeps the winning set cohesive when both tabs grade different sets (#375)', () => {
    const { tabA, tabB } = sharedTabs();
    const inputA = { ...GENERATION_INPUT, sourceMarkdown: 'notes A' };
    const inputB = { ...GENERATION_INPUT, sourceMarkdown: 'notes B', difficulty: 45 };
    const exerciseA = makeGenerateResponse({ exerciseId: 'exercise-a' });
    const exerciseB = makeGenerateResponse({ exerciseId: 'exercise-b' });
    const gradeA = makeGradeResponse({ exerciseId: 'exercise-a' });
    const gradeB = makeGradeResponse({ exerciseId: 'exercise-b' });
    const base = {
      ...baseSession(),
      sourceMarkdown: 'notes A',
      difficulty: 45,
      setId: 'setA111111',
      generationInput: inputA,
      exercise: exerciseA,
      answers: { BL000001: '' },
      answersBySet: {},
      grade: null,
      retryBlankIds: []
    };
    saveSession(base, tabA);
    loadSession(tabA);
    loadSession(tabB);
    saveSession(
      {
        ...base,
        sourceMarkdown: 'notes B',
        setId: 'setB222222',
        generationInput: inputB,
        exercise: exerciseB,
        answers: { BL000001: 'answer from set B' },
        grade: gradeB,
        retryBlankIds: ['BL000002']
      },
      tabB
    );
    saveSession({ ...base, answers: { BL000001: 'answer from set A' }, grade: gradeA, retryBlankIds: ['BL000001'] }, tabA);
    const loaded = loadSession(tabA);
    expect(loaded?.setId).toBe('setB222222');
    expect(loaded?.exercise?.exerciseId).toBe('exercise-b');
    expect(loaded?.answers).toEqual({ BL000001: 'answer from set B' });
    expect(loaded?.grade?.exerciseId).toBe('exercise-b');
    expect(loaded?.retryBlankIds).toEqual(['BL000002']);
  });

  it('does not erase stashed typed answers with untouched placeholders from a stale tab (#375)', () => {
    const { tabA, tabB } = sharedTabs();
    const exerciseA = makeGenerateResponse({ exerciseId: 'exercise-a' });
    const base = {
      ...baseSession(),
      setId: 'setA111111',
      exercise: exerciseA,
      answers: { BL000001: '', BL000002: '' },
      answersBySet: {},
      grade: null,
      retryBlankIds: []
    };
    saveSession(base, tabA);
    loadSession(tabA);
    loadSession(tabB);
    // Tab B typed in set A, then switched away: set A's typed answer now lives
    // only in answersBySet. Tab A never saw that write and still holds the
    // generated empty placeholders when it saves an unrelated draft keystroke.
    saveSession(
      {
        ...base,
        setId: 'setB222222',
        answers: { BL000001: '', BL000002: '' },
        answersBySet: {
          setA111111: { answers: { BL000001: 'typed answer from set A', BL000002: '' }, blanks: exerciseA.blanks }
        }
      },
      tabB
    );
    saveSession({ ...base, draftMarkdown: 'unrelated keystroke' }, tabA);
    const loaded = loadSession(tabA);
    expect(loaded?.setId).toBe('setB222222');
    expect(loaded?.answersBySet.setA111111?.answers.BL000001).toBe('typed answer from set A');
  });

  it('still propagates a deliberate clear from the losing active set (#375)', () => {
    const { tabA, tabB } = sharedTabs();
    const exerciseA = makeGenerateResponse({ exerciseId: 'exercise-a' });
    const base = {
      ...baseSession(),
      setId: 'setA111111',
      exercise: exerciseA,
      answers: { BL000001: 'typed answer from set A', BL000002: '' },
      answersBySet: {},
      grade: null,
      retryBlankIds: []
    };
    saveSession(base, tabA);
    loadSession(tabA);
    loadSession(tabB);
    saveSession(
      {
        ...base,
        setId: 'setB222222',
        answers: { BL000001: '', BL000002: '' },
        answersBySet: {
          setA111111: { answers: { BL000001: 'typed answer from set A', BL000002: '' }, blanks: exerciseA.blanks }
        }
      },
      tabB
    );
    saveSession({ ...base, answers: { BL000001: '', BL000002: '' } }, tabA);
    const loaded = loadSession(tabA);
    expect(loaded?.answersBySet.setA111111?.answers.BL000001).toBe('');
  });

  it('takes blanks metadata from the side that changed it', () => {
    const { tabA, tabB } = sharedTabs();
    const blankTemplate = makeGenerateResponse().blanks[0]!;
    const baseBlanks = [{ ...blankTemplate, blankId: 'B1000001', range: { start: 0, end: 2 } }];
    const movedBlanks = [{ ...blankTemplate, blankId: 'B1000001', range: { start: 5, end: 9 } }];
    const base = {
      ...baseSession(),
      answersBySet: { set000001: { answers: { B1000001: 's-one', B1000002: 's-two' }, blanks: baseBlanks } }
    };
    saveSession(base, tabA);
    loadSession(tabA);
    loadSession(tabB);
    // Tab A only moves the blank's range; tab B only types the second blank.
    saveSession(
      { ...base, answersBySet: { set000001: { answers: base.answersBySet.set000001.answers, blanks: movedBlanks } } },
      tabA
    );
    saveSession(
      { ...base, answersBySet: { set000001: { answers: { B1000001: 's-one', B1000002: 'B-s2' }, blanks: baseBlanks } } },
      tabB
    );
    const loaded = loadSession(tabA);
    // Parsing keeps only each blank's id and range, as the round-trip test above pins.
    expect(loaded?.answersBySet.set000001?.blanks).toEqual([{ blankId: 'B1000001', range: { start: 5, end: 9 } }]);
    expect(loaded?.answersBySet.set000001?.answers).toEqual({ B1000001: 's-one', B1000002: 'B-s2' });
  });
});
