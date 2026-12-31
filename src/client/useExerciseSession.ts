import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { BlankMetadata, GenerateResponse, GenerationInput, GradeResponse, ManualOverrides } from '../core/types';
import { ALGORITHM_VERSION } from '../core/constants';
import { resolveDifficulty } from '../core/difficulty';
import { ApiError, generateCloze } from './api';
import { carryAnswers, hasOverrides } from './blankEdits';
import type { Mode } from './components/StudySet';
import { DROPPED_EDITS_NOTICE, useStudySet } from './useStudySet';
import { DEFAULT_DIFFICULTY, focusBlankById, focusFirstRetry, idForSource, wordCount, type KeepAnswers, type View } from './appShared';
import { byteLength, MAX_SOURCE_BYTES } from './readNotes';
import { canonicalSetId, isSampleTrial, newSetId, RECENT_KEY, recordRecentScore, upsertRecent, type RecentQuiz } from './recent';
import { saveSession, type StoredSetAnswers, type loadSession } from './storage';
import type { Route } from './route';
import type { LibrarySessionApi } from './useLibrary';

interface UseExerciseSessionDeps {
  updateRecent: (change: (list: RecentQuiz[]) => RecentQuiz[]) => void;
  recentRef: RefObject<RecentQuiz[]>;
  initialOpen: { session: NonNullable<ReturnType<typeof loadSession>> | null; setId: string | null; unlisted: boolean };
  initialRoute: Route;
  initialRecentList: readonly RecentQuiz[];
  navRef: RefObject<{ setView: (view: View) => void } | null>;
  setError: (error: string | null) => void;
  setErrorOperation: (operation: 'generate' | 'grade' | 'upload' | null) => void;
}

/**
 * The open exercise: its state, generation and grading, blank editing, and
 * the session persisted for reload. Library writes go through useLibrary's
 * updateRecent; showing another screen goes through the navigation ref, so
 * a failed first generate lands home exactly as setView did.
 */
export function useExerciseSession(deps: UseExerciseSessionDeps) {
  const { updateRecent, recentRef, initialOpen, initialRoute, initialRecentList, navRef, setError, setErrorOperation } = deps;
  const initialSession = initialOpen.session;
  const initialUnlisted = initialOpen.unlisted;

  const [activeSetId, setActiveSetId] = useState<string | null>(initialOpen.setId);
  const [source, setSource] = useState(initialSession?.sourceMarkdown ?? '');
  const [difficulty, setDifficulty] = useState(initialSession?.difficulty ?? DEFAULT_DIFFICULTY);
  const [exercise, setExercise] = useState<GenerateResponse | null>(initialSession?.exercise ?? null);
  const [generationInput, setGenerationInput] = useState<GenerationInput | null>(
    initialSession?.generationInput ?? null
  );
  const [answers, setAnswers] = useState<Record<string, string>>(initialSession?.answers ?? {});
  /** Unfinished answers kept per set, restored when that set is opened again. */
  const [answersBySet, setAnswersBySet] = useState<Record<string, StoredSetAnswers>>(
    initialSession?.answersBySet ?? {}
  );
  const answersBySetRef = useRef(answersBySet);
  answersBySetRef.current = answersBySet;
  const answersRef = useRef(answers);
  answersRef.current = answers;
  const [grade, setGrade] = useState<GradeResponse | null>(initialSession?.grade ?? null);
  // The last grade in this exercise, so re-checks count only newly submitted answers.
  const prevGradeRef = useRef<GradeResponse | null>(initialSession?.grade ?? null);
  const [retryIds, setRetryIds] = useState<string[]>(initialSession?.retryBlankIds ?? []);
  const [busy, setBusy] = useState<'generating' | 'grading' | null>(null);
  const [editingSource, setEditingSource] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  /** Text on the first screen, kept apart from the open set's notes. */
  const [draft, setDraft] = useState(
    initialSession?.draftMarkdown ?? (initialSession?.exercise ? '' : initialSession?.sourceMarkdown ?? '')
  );
  const initialSetId = initialOpen.setId;
  const [mode, setMode] = useState<Mode>(() =>
    initialRoute.view === 'set' && canonicalSetId(initialRecentList, initialRoute.setId) === initialSetId
      ? initialRoute.mode
      : // Continue on Home goes back to blanks only when some are answered.
        initialUnlisted || initialSession?.grade || Object.values(initialSession?.answers ?? {}).some((answer) => answer.trim())
        ? 'blanks'
        : 'overview'
  );
  const [editingBlanks, setEditingBlanks] = useState(false);
  const [blankUndo, setBlankUndo] = useState<Array<ManualOverrides | undefined>>([]);
  const [blankText, setBlankText] = useState('');
  const [blankMessage, setBlankMessage] = useState<string | null>(null);
  const generateAbort = useRef<AbortController | null>(null);
  const gradeAbort = useRef<AbortController | null>(null);
  const requestEpoch = useRef(0);
  const scoreRef = useRef<HTMLElement | null>(null);
  const focusedExerciseId = useRef<string | null>(initialSession?.exercise?.exerciseId ?? null);
  const justGraded = useRef(false);
  const pendingRetryFocus = useRef<string[] | null>(null);
  const exerciseRef = useRef(exercise);
  exerciseRef.current = exercise;
  const generationInputRef = useRef(generationInput);
  generationInputRef.current = generationInput;
  const activeSetIdRef = useRef(activeSetId);
  activeSetIdRef.current = activeSetId;
  /** The open set's notes as another tab last saved them, when they are newer than this tab's exercise. */
  const latestOpenSource = useCallback((fallback: string): string => {
    const id = activeSetIdRef.current;
    return (id ? recentRef.current.find((row) => row.id === id)?.sourceMarkdown : undefined) ?? fallback;
  }, []);
  // A clean cards load clears only the dropped-edits warning, never other notices.
  const study = useStudySet(activeSetId, generationInput?.sourceMarkdown ?? null, (message) =>
    setNotice((prev) => (message === null ? (prev === DROPPED_EDITS_NOTICE ? null : prev) : message))
  );
  const studyRef = useRef(study);
  studyRef.current = study;

  // --- persistence -------------------------------------------------------
  useEffect(() => {
    saveSession({
      sourceMarkdown: exercise ? source : draft,
      difficulty,
      setId: activeSetId,
      generationInput,
      exercise,
      answers,
      answersBySet,
      draftMarkdown: draft,
      grade,
      retryBlankIds: retryIds
    });
  }, [source, draft, difficulty, activeSetId, generationInput, exercise, answers, answersBySet, grade, retryIds]);
  useEffect(() => {
    return () => {
      generateAbort.current?.abort();
      gradeAbort.current?.abort();
    };
  }, []);
  // --- derived state ------------------------------------------------------
  const gradeByBlankId = useMemo(() => {
    const map = new Map<string, NonNullable<GradeResponse['results'][number]>>();
    if (!grade) return map;
    const retrying = new Set(retryIds);
    for (const result of grade.results) {
      if (!retrying.has(result.blankId)) map.set(result.blankId, result);
    }
    return map;
  }, [grade, retryIds]);

  const expectedByBlankId = useMemo(() => {
    const record: Record<string, string> = {};
    // Full (non-retry-filtered) results: exported answers should stay complete.
    grade?.results.forEach((result) => {
      record[result.blankId] = result.expected;
    });
    return record;
  }, [grade]);

  const blanks: readonly BlankMetadata[] = exercise?.blanks ?? [];
  const answeredCount = blanks.filter((b) => (answers[b.blankId] ?? '').trim() !== '').length;
  // The notes only change when edited; re-counting a 100 KB source on every answer keystroke is wasted.
  const words = useMemo(() => wordCount(source), [source]);
  const feedbackEdited = Boolean(
    exercise &&
      generationInput &&
      generationInput.sourceMarkdown !== source
  );
  // --- focus management ---------------------------------------------------
  useEffect(() => {
    if (!exercise) return;
    if (focusedExerciseId.current === exercise.exerciseId) return;
    focusedExerciseId.current = exercise.exerciseId;
    const first = exercise.blanks[0];
    if (!first) return;
    const raf = requestAnimationFrame(() => focusBlankById(first.blankId));
    return () => cancelAnimationFrame(raf);
  }, [exercise]);

  useEffect(() => {
    if (justGraded.current && grade) {
      justGraded.current = false;
      scoreRef.current?.focus({ preventScroll: false });
    }
  }, [grade]);

  useEffect(() => {
    if (pendingRetryFocus.current && pendingRetryFocus.current.length > 0) {
      const ids = pendingRetryFocus.current;
      pendingRetryFocus.current = null;
      const raf = requestAnimationFrame(() => focusFirstRetry(ids));
      return () => cancelAnimationFrame(raf);
    }
  }, [retryIds]);
  // --- actions ------------------------------------------------------------
  const handleAnswerChange = useCallback((blankId: string, value: string) => {
    setAnswers((prev) => (prev[blankId] === value ? prev : { ...prev, [blankId]: value }));
  }, []);

  const handleEnterNext = useCallback((current: HTMLInputElement) => {
    const inputs = Array.from(
      document.querySelectorAll<HTMLInputElement>('.cloze-document .blank-input:not([data-locked="true"])')
    );
    const index = inputs.indexOf(current);
    const next = inputs[index + 1] ?? inputs[0];
    next?.focus();
    next?.select?.();
  }, []);

  const invalidateInFlight = useCallback(() => {
    requestEpoch.current += 1;
    generateAbort.current?.abort();
    gradeAbort.current?.abort();
    generateAbort.current = null;
    gradeAbort.current = null;
  }, []);

  const resetExercise = useCallback(() => {
    invalidateInFlight();
    setBusy(null);
    setExercise(null);
    setGenerationInput(null);
    setActiveSetId(null);
    setAnswers({});
    setGrade(null);
    prevGradeRef.current = null;
    setRetryIds([]);
    setError(null);
    setErrorOperation(null);
    setEditingSource(false);
    setExportStatus(null);
    setNotice(null);
    setMode('overview');
    setEditingBlanks(false);
    setBlankUndo([]);
    setBlankMessage(null);
  }, [invalidateInFlight]);
  // The fifth slot records the mode startQuiz opened, so a retry can reopen the same way.
  // The sixth records the set an edit-notes regenerate replaces, for the same reason.
  const lastGenerate = useRef<[string?, number?, ManualOverrides?, KeepAnswers?, Mode?, string?]>([]);
  const handleGenerate = useCallback(async (
    text: string = source,
    level: number = difficulty,
    overrides?: ManualOverrides,
    keep?: KeepAnswers,
    targetSetId?: string,
    restoreAnswers?: StoredSetAnswers
  ): Promise<boolean> => {
    const setId = targetSetId ?? activeSetIdRef.current ?? idForSource(recentRef.current, text);
    lastGenerate.current = [text, level, overrides, keep, lastGenerate.current[4], setId];
    const trimmed = text.trim();
    if (!trimmed) {
      setErrorOperation('generate');
      setError('Paste some notes first, or try the sample.');
      return false;
    }
    if (byteLength(text) > MAX_SOURCE_BYTES) {
      setErrorOperation('generate');
      setError('Those notes are over 100 KB. Try a shorter passage.');
      return false;
    }
    invalidateInFlight();
    const epoch = requestEpoch.current;
    const controller = new AbortController();
    generateAbort.current = controller;
    // Keep the exact object that is sent — /api/grade replays it server-side.
    const input: GenerationInput = hasOverrides(overrides)
      ? { sourceMarkdown: text, difficulty: level, overrides }
      : { sourceMarkdown: text, difficulty: level };
    setBusy('generating');
    setError(null);
    setErrorOperation(null);
    setExportStatus(null);
    let generated: GenerateResponse;
    try {
      generated = await generateCloze(input, controller.signal);
    } catch (err) {
      if (epoch !== requestEpoch.current) return false;
      if (err instanceof DOMException && err.name === 'AbortError') return false;
      if (err instanceof ApiError && err.code === 'NO_ELIGIBLE_CANDIDATES') {
        // Good study notes can still have nothing safe to blank. The set is
        // saved and opened with an empty blanks mode; card modes still work.
        generated = {
          exerciseId: `empty-${setId}`,
          algorithmVersion: ALGORITHM_VERSION,
          difficulty: resolveDifficulty(level),
          clozeMarkdown: text,
          blanks: [],
          warnings: [],
          stats: { wordCount: wordCount(text), candidateCount: 0, selectedCount: 0, protectedSpanCount: 0 }
        };
      } else {
        setErrorOperation('generate');
        setError(err instanceof ApiError ? err.message : 'Could not generate blanks. Please try again.');
        // Nothing to show for a set that never opened: back to the first screen, text kept.
        if (!exerciseRef.current) navRef.current?.setView('home');
        // This return sits outside the try/finally below, so clear busy here.
        if (generateAbort.current === controller) {
          setBusy(null);
          generateAbort.current = null;
        }
        return false;
      }
    }
    try {
      if (epoch !== requestEpoch.current) return false;
      setActiveSetId(setId);
      setGenerationInput(input);
      setExercise(generated);
      setAnswers(
        keep
          ? // Read the live answers, not the snapshot taken when the request
            // started: the learner can still type while a failed request's
            // Try again is showing.
            carryAnswers(keep.blanks, answersRef.current, generated.blanks)
          : restoreAnswers
            ? carryAnswers(restoreAnswers.blanks, restoreAnswers.answers, generated.blanks)
            : Object.fromEntries(generated.blanks.map((b) => [b.blankId, '']))
      );
      setGrade(null);
      prevGradeRef.current = null;
      setRetryIds([]);
        setEditingSource(false);
      setNotice(null);
      setDraft((current) => (current === text ? '' : current));
      const entry = { id: setId, sourceMarkdown: text, difficulty: level, blankCount: generated.blanks.length, overrides: input.overrides };
      if (!isSampleTrial(recentRef.current, entry)) updateRecent((list) => upsertRecent(list, entry, Date.now()));
      return true;
    } catch (err) {
      if (epoch !== requestEpoch.current) return false;
      if (err instanceof DOMException && err.name === 'AbortError') return false;
      setErrorOperation('generate');
      setError(err instanceof ApiError ? err.message : 'Could not generate blanks. Please try again.');
      if (!exerciseRef.current) navRef.current?.setView('home');
      return false;
    } finally {
      if (generateAbort.current === controller) {
        setBusy(null);
        generateAbort.current = null;
      }
    }
  }, [source, difficulty, invalidateInFlight, updateRecent]);

  // The open set's notes changed in another tab or on another device. Going on
  // from the old text would put it back at the next save.
  const openText = useRef({ source, generate: handleGenerate, copied: '' });
  openText.current = { ...openText.current, source, generate: handleGenerate };
  useEffect(() => {
    const catchUp = (event?: StorageEvent) => {
      if (event && event.key !== RECENT_KEY) return;
      const input = generationInputRef.current;
      const row = recentRef.current.find((item) => item.id === activeSetIdRef.current);
      if (!input || !row || row.sourceMarkdown === input.sourceMarkdown) return;
      const open = openText.current;
      if (open.source === input.sourceMarkdown) {
        setSource(row.sourceMarkdown);
        setDifficulty(row.difficulty);
        const shown = exerciseRef.current;
        void open.generate(row.sourceMarkdown, row.difficulty, row.overrides, shown ? { blanks: shown.blanks, answers: answersRef.current } : undefined, row.id);
      } else if (event && open.source !== row.sourceMarkdown && open.copied !== row.sourceMarkdown) {
        // These notes are being edited here too: what was saved there stays as a set of its own.
        open.copied = row.sourceMarkdown;
        const theirs = row;
        updateRecent((list) => upsertRecent(list, { ...theirs, id: newSetId() }, Date.now()));
      }
    };
    catchUp();
    const onStorage = (event: StorageEvent) => catchUp(event);
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [recentRef, updateRecent]);

  /** Open notes as a set, on its home unless a mode is named. */
  const startQuiz = useCallback(
    (text: string, level: number = difficulty, overrides?: ManualOverrides, openMode: Mode = 'overview', targetSetId?: string) => {
      // Switching sets keeps the outgoing set's unfinished answers, and
      // brings back the incoming set's, when it has any stored. Clearing every
      // answer drops the stored copy too, so cleared answers stay cleared.
      const outgoing = generationInputRef.current;
      const outgoingId = activeSetIdRef.current;
      // Notes edited but not yet saved would vanish with the switch: keep them
      // on the outgoing set first (#357).
      if (outgoingId && outgoing && source !== outgoing.sourceMarkdown) {
        const now = Date.now();
        updateRecent((list) =>
          list.some((item) => item.id === outgoingId)
            ? list.map((item) =>
                item.id === outgoingId ? { ...item, sourceMarkdown: source, updatedAt: now, score: item.sourceMarkdown === source ? item.score : null } : item
              )
            : // The sample isn't saved until it is changed, and this changes it.
              source.trim() && byteLength(source) <= MAX_SOURCE_BYTES
              ? upsertRecent(list, { id: outgoingId, sourceMarkdown: source, difficulty: outgoing.difficulty ?? DEFAULT_DIFFICULTY, blankCount: 0 }, now)
              : list
        );
      }
      if (outgoing && exerciseRef.current) {
        const hasAny = Object.values(answersRef.current).some((v) => v !== '');
        const entry: StoredSetAnswers = { answers: answersRef.current, blanks: exerciseRef.current.blanks };
        setAnswersBySet((prev) => {
          const next = { ...prev };
          if (outgoingId && hasAny) next[outgoingId] = entry;
          else if (outgoingId) delete next[outgoingId];
          return next;
        });
        const nextRef = { ...answersBySetRef.current };
        if (outgoingId && hasAny) nextRef[outgoingId] = entry;
        else if (outgoingId) delete nextRef[outgoingId];
        answersBySetRef.current = nextRef;
      }
      const nextSetId = idForSource(recentRef.current, text, targetSetId);
      const restoreAnswers = answersBySetRef.current[nextSetId];
      resetExercise();
      setSource(text);
      setDifficulty(level);
      navRef.current?.setView('set');
      setMode(openMode);
      const opened = handleGenerate(text, level, overrides, undefined, nextSetId, restoreAnswers);
      lastGenerate.current[4] = openMode;
      return opened;
    },
    [difficulty, resetExercise, handleGenerate, source, updateRecent]
  );

  /** Regenerate the open set from its (possibly edited) notes, replacing that set instead of duplicating it. */
  const regenerateOpenSet = useCallback(
    () =>
      handleGenerate(
        source,
        difficulty,
        generationInput && source === generationInput.sourceMarkdown ? generationInput.overrides : undefined,
        undefined,
        activeSetIdRef.current ?? undefined
      ),
    [generationInput, handleGenerate, source, difficulty]
  );

  const sessionApi: LibrarySessionApi = {
    snapshot: () => ({ source, difficulty, activeSetId, generationInput, exercise, answers, answersBySet, grade, retryIds, mode, editingBlanks, blankUndo, editingSource }),
    restore: (session, closesOpen) => {
      if (!closesOpen || exerciseRef.current || generationInputRef.current) return;
      setGenerationInput(session.generationInput);
      setActiveSetId(session.activeSetId);
      setExercise(session.exercise);
      setAnswers(session.answers);
      setAnswersBySet(session.answersBySet);
      setGrade(session.grade);
      prevGradeRef.current = session.grade;
      setRetryIds(session.retryIds);
      setSource(session.source);
      setDifficulty(session.difficulty);
      setMode(session.mode);
      setEditingBlanks(session.editingBlanks);
      setBlankUndo(session.blankUndo);
      setEditingSource(session.editingSource);
      exerciseRef.current = session.exercise;
      generationInputRef.current = session.generationInput;
      focusedExerciseId.current = session.exercise?.exerciseId ?? null;
    },
    closeOpenSet: () => {
      resetExercise();
      setSource('');
    },
    clearAllStoredAnswers: () => {
      setAnswersBySet({});
      answersBySetRef.current = {};
    },
    removeStoredAnswers: (ids) =>
      setAnswersBySet((prev) => {
        const next = { ...prev };
        ids.forEach((id) => delete next[id]);
        return next;
      }),
    restoreStoredAnswers: (ids, saved) =>
      setAnswersBySet((prev) => {
        const next = { ...prev };
        let changed = false;
        ids.forEach((id) => {
          const entry = saved[id];
          if (entry && !(id in next)) {
            next[id] = entry;
            changed = true;
          }
        });
        return changed ? next : prev;
      }),
    getActiveSetId: () => activeSetIdRef.current,
    reloadStudy: () => studyRef.current.reload(),
    startQuiz
  };

  return {
    activeSetId,
    setActiveSetId,
    source,
    setSource,
    difficulty,
    setDifficulty,
    exercise,
    generationInput,
    answers,
    setAnswers,
    answersBySet,
    setAnswersBySet,
    setGrade,
    setRetryIds,
    grade,
    retryIds,
    busy,
    setBusy,
    editingSource,
    setEditingSource,
    notice,
    setNotice,
    exportStatus,
    setExportStatus,
    draft,
    setDraft,
    mode,
    setMode,
    editingBlanks,
    setEditingBlanks,
    blankUndo,
    setBlankUndo,
    blankText,
    setBlankText,
    blankMessage,
    setBlankMessage,
    study,
    studyRef,
    scoreRef,
    sessionApi,
    derived: { gradeByBlankId, expectedByBlankId, blanks, answeredCount, words, feedbackEdited },
    handleAnswerChange,
    handleEnterNext,
    invalidateInFlight,
    resetExercise,
    handleGenerate,
    startQuiz,
    regenerateOpenSet,
    internals: { generateAbort, gradeAbort, requestEpoch, lastGenerate, prevGradeRef, justGraded, pendingRetryFocus, exerciseRef, generationInputRef, activeSetIdRef, answersRef, answersBySetRef, studyRef, latestOpenSource }
  };
}
