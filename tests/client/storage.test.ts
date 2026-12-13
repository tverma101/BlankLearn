import { describe, expect, it } from 'vitest';
import {
  loadSession,
  parsePersistedSession,
  saveSession,
  serializeSession,
  STORAGE_KEY,
  type PersistedSession
} from '../../src/client/storage';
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

  it('saves and loads through a Storage-like object under the versioned key', () => {
    const storage = new MemoryStorage();
    saveSession(validSession(), storage);
    expect(storage.getItem(STORAGE_KEY)).toContain('exercise-test-1');
    expect(loadSession(storage)?.answers.BL000001).toBe('mitochondria');
  });
});
