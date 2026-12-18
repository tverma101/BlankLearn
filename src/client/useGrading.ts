import { useCallback, type RefObject } from 'react';
import type { GenerateResponse, GradeResponse, ManualOverrides } from '../core/types';
import type { ReviewOutcome } from '../core/review';
import { ApiError, gradeAnswers } from './api';
import { addBlank, findInSource } from './blankEdits';
import type { BlankMetadata } from '../core/types';
import type { StudySetState } from './components/StudySet';
import { focusBlankById, type KeepAnswers } from './appShared';
import { cardsForAnswers, recordOutcomes, today } from './progress';
import { addAttempt } from './studyStore';
import { recordRecentScore, type RecentQuiz } from './recent';
import type { StoredSetAnswers } from './storage';

/** The session refs grading and blank editing share with the exercise session. */
export interface SessionRefs {
  prevGradeRef: RefObject<GradeResponse | null>;
  justGraded: RefObject<boolean>;
  pendingRetryFocus: RefObject<string[] | null>;
  exerciseRef: RefObject<GenerateResponse | null>;
  generationInputRef: RefObject<import('../core/types').GenerationInput | null>;
  activeSetIdRef: RefObject<string | null>;
  answersBySetRef: RefObject<Record<string, StoredSetAnswers>>;
  studyRef: RefObject<StudySetState>;
  gradeAbort: RefObject<AbortController | null>;
  requestEpoch: RefObject<number>;
  lastGenerate: RefObject<[string?, number?, ManualOverrides?, KeepAnswers?, import('./components/StudySet').Mode?, string?]>;
}

interface UseGradingDeps {
  exercise: GenerateResponse | null;
  generationInput: import('../core/types').GenerationInput | null;
  answers: Record<string, string>;
  grade: GradeResponse | null;
  errorOperation: 'generate' | 'grade' | 'upload' | null;
  busy: 'generating' | 'grading' | null;
  expectedByBlankId: Record<string, string>;
  source: string;
  setBusy: (busy: 'generating' | 'grading' | null) => void;
  setGrade: (grade: GradeResponse | null) => void;
  setAnswers: (answers: Record<string, string> | ((prev: Record<string, string>) => Record<string, string>)) => void;
  setRetryIds: (ids: string[]) => void;
  setExportStatus: (status: string | null) => void;
  setNotice: (notice: string | ((prev: string | null) => string | null) | null) => void;
  setAnswersBySet: (value: Record<string, StoredSetAnswers> | ((prev: Record<string, StoredSetAnswers>) => Record<string, StoredSetAnswers>)) => void;
  setSource: (source: string) => void;
  setDifficulty: (difficulty: number) => void;
  setBlankText: (text: string) => void;
  setBlankMessage: (message: string | null) => void;
  setBlankUndo: (value: Array<ManualOverrides | undefined> | ((prev: Array<ManualOverrides | undefined>) => Array<ManualOverrides | undefined>)) => void;
  setError: (error: string | null) => void;
  setErrorOperation: (operation: 'generate' | 'grade' | 'upload' | null) => void;
  updateRecent: (change: (list: RecentQuiz[]) => RecentQuiz[]) => void;
  invalidateInFlight: () => void;
  handleGenerate: (text?: string, level?: number, overrides?: ManualOverrides, keep?: { blanks: readonly BlankMetadata[]; answers: Readonly<Record<string, string>> }, targetSetId?: string, restoreAnswers?: StoredSetAnswers) => Promise<boolean>;
  startQuiz: (text: string, level?: number, overrides?: ManualOverrides, openMode?: import('./components/StudySet').Mode, targetSetId?: string) => Promise<boolean>;
  latestOpenSource: (fallback: string) => string;
  refs: SessionRefs;
}

/**
 * Grading, retries, Anki export and blank editing for the open exercise.
 * Split from the exercise session so neither hook passes about 600 lines;
 * both read the same session refs the single component once shared.
 */
export function useGrading(deps: UseGradingDeps) {
  const { exercise, generationInput, answers, grade, errorOperation, busy, expectedByBlankId, source, setBusy, setGrade, setAnswers, setRetryIds, setExportStatus, setNotice, setAnswersBySet, setSource, setDifficulty, setBlankText, setBlankMessage, setBlankUndo, setError, setErrorOperation, updateRecent, invalidateInFlight, handleGenerate, startQuiz, latestOpenSource, refs } = deps;
  const isGenerating = busy === 'generating';

  // Graded notes blanks that match a card's term feed that card's review schedule (PRD-3, PRD-4).
  const recordNotesAttempt = useCallback(
    (result: GradeResponse, cards: StudySetState['cards'], study: StudySetState, previous: GradeResponse | null) => {
      if (!result.score.total) return;
      const ids = cards ? cardsForAnswers(cards, result.results.map((r) => r.expected)) : [];
      // Only newly submitted answers count: blanks left empty and answers
      // resubmitted unchanged (locked retry blanks included) add nothing.
      const prevSubmitted = new Map((previous?.results ?? []).map((r) => [r.blankId, r.normalizedSubmitted ?? r.submitted]));
      const fresh = result.results.filter(
        (r) => r.status !== 'unanswered' && prevSubmitted.get(r.blankId) !== (r.normalizedSubmitted ?? r.submitted)
      );
      if (!fresh.length) return;
      const outcomes = new Map<string, ReviewOutcome>();
      fresh.forEach((r) => {
        const id = ids[result.results.indexOf(r)];
        if (id) outcomes.set(id, r.status === 'correct' && outcomes.get(id) !== 'missed' ? 'correct' : 'missed');
      });
      const missed = [...outcomes].filter(([, o]) => o === 'missed').map(([id]) => id);
      study.updateProgress((p) =>
        recordOutcomes(
          addAttempt(p, { at: Date.now(), mode: 'notes', correct: fresh.filter((r) => r.status === 'correct').length, total: fresh.length, missed }),
          [...outcomes],
          today()
        )
      );
    },
    []
  );

  const handleGrade = useCallback(async () => {
    if (!exercise || !generationInput || busy) return;
    invalidateInFlight();
    const epoch = refs.requestEpoch.current;
    const controller = new AbortController();
    refs.gradeAbort.current = controller;
    const notesStudy = refs.studyRef.current;
    setBusy('grading');
    setError(null);
    setErrorOperation(null);
    try {
      const result = await gradeAnswers(
        {
          generationInput,
          exerciseId: exercise.exerciseId,
          answers: exercise.blanks.map((b) => ({ blankId: b.blankId, value: answers[b.blankId] ?? '' }))
        },
        controller.signal
      );
      if (epoch !== refs.requestEpoch.current) return;
      refs.justGraded.current = true;
      setGrade(result);
      // The cards map each answer to a card for review. Record once they arrive, so
      // a grade that lands mid-load still feeds the missed card into review; showing
      // the result never waits on them. The previous-grade snapshot advances only
      // here, so a recording dropped by a newer check never swallows an attempt.
      void notesStudy.waitForCards().then((cards) => {
        if (epoch !== refs.requestEpoch.current) return;
        const previous = refs.prevGradeRef.current;
        refs.prevGradeRef.current = result;
        recordNotesAttempt(result, cards, notesStudy, previous);
      });
      if (refs.activeSetIdRef.current) {
        updateRecent((list) =>
          recordRecentScore(
            list,
            refs.activeSetIdRef.current as string,
            { correct: result.score.correct, total: result.score.total },
            Date.now()
          )
        );
      }
      setRetryIds([]);
      setExportStatus(null);
    } catch (err) {
      if (epoch !== refs.requestEpoch.current) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setErrorOperation('grade');
      setError(err instanceof ApiError ? err.message : 'Could not check your answers. Please try again.');
    } finally {
      if (refs.gradeAbort.current === controller) {
        setBusy(null);
        refs.gradeAbort.current = null;
      }
    }
  }, [exercise, generationInput, answers, busy, invalidateInFlight, updateRecent, recordNotesAttempt]);

  const retryFailedOperation = useCallback(async () => {
    if (errorOperation === 'grade') await handleGrade();
    else if (!refs.exerciseRef.current && refs.lastGenerate.current[4]) {
      // The first attempt bounced home before any set opened; replay the
      // opening (view and mode included), not just the generate call.
      const [text, level, overrides, , mode] = refs.lastGenerate.current;
      await startQuiz(text ?? source, level, overrides, mode);
    } else {
      const [text, level, overrides, keep, , replaceSetId] = refs.lastGenerate.current;
      await handleGenerate(text, level, overrides, keep, replaceSetId);
    }
  }, [errorOperation, handleGrade, handleGenerate, startQuiz, source]);

  const handleRetryIncorrect = useCallback(() => {
    if (!grade) return;
    const missed = grade.results.filter((r) => r.status !== 'correct').map((r) => r.blankId);
    if (missed.length === 0) return;
    setRetryIds(missed);
    refs.pendingRetryFocus.current = missed;
    setAnswers((prev) => {
      const next = { ...prev };
      missed.forEach((id) => {
        next[id] = '';
      });
      return next;
    });
    setNotice(`Retry ${missed.length} missed ${missed.length === 1 ? 'blank' : 'blanks'} — type fresh answers, then check again.`);
  }, [grade]);

  const handleRetryAll = useCallback(() => {
    invalidateInFlight();
    setBusy(null);
    setGrade(null);
    refs.prevGradeRef.current = null;
    setRetryIds([]);
    setError(null);
    setErrorOperation(null);
    setAnswers((prev) => Object.fromEntries(Object.keys(prev).map((id) => [id, ''])));
    // Resetting also drops this set's stored unfinished answers.
    const openInput = refs.generationInputRef.current;
    if (openInput) {
      const openId = refs.activeSetIdRef.current;
      setAnswersBySet((prev) => {
        if (!openId || !(openId in prev)) return prev;
        const next = { ...prev };
        delete next[openId];
        return next;
      });
    }
    setNotice('Answers cleared. Fill every blank again when ready.');
    const first = refs.exerciseRef.current?.blanks[0];
    if (first) requestAnimationFrame(() => focusBlankById(first.blankId));
  }, [invalidateInFlight]);

  const handleCopyAnki = useCallback(async () => {
    if (!exercise) return;
    if (!grade) {
      setExportStatus('Check your answers first — Anki export needs the checked answers.');
      return;
    }
    const { buildAnkiClozeText, copyText } = await import('./exportAnki');
    const text = buildAnkiClozeText(exercise.clozeMarkdown, exercise.blanks, expectedByBlankId);
    const ok = await copyText(text);
    setExportStatus(ok ? 'Anki cloze copied to the clipboard.' : 'Copy was blocked — use Download .txt instead.');
  }, [exercise, grade, expectedByBlankId]);

  const handleDownloadAnki = useCallback(async () => {
    if (!exercise) return;
    if (!grade) {
      setExportStatus('Check your answers first — Anki export needs the checked answers.');
      return;
    }
    const { buildAnkiTsv, downloadTextFile } = await import('./exportAnki');
    const text = buildAnkiTsv(exercise.clozeMarkdown, exercise.blanks, expectedByBlankId);
    const ok = downloadTextFile('blanklearn-anki.txt', text);
    setExportStatus(ok ? 'Downloaded blanklearn-anki.txt — import it into Anki.' : 'Download was blocked by the browser.');
  }, [exercise, grade, expectedByBlankId]);

  // --- edit blanks (UX-1) ---------------------------------------------------
  const applyOverrides = useCallback(
    async (next: ManualOverrides | undefined, undoing = false) => {
      if (!generationInput || !exercise) return;
      setBlankMessage(null);
      const before = generationInput.overrides;
      const ok = await handleGenerate(generationInput.sourceMarkdown, generationInput.difficulty, next, {
        blanks: exercise.blanks,
        answers
      });
      if (ok) setBlankUndo((stack) => (undoing ? stack.slice(0, -1) : [...stack, before]));
    },
    [generationInput, exercise, answers, handleGenerate]
  );

  const blankPhrase = useCallback(
    (text: string) => {
      if (!generationInput || !exercise) return;
      const phrase = text.replace(/\s+/g, ' ').trim();
      if (!phrase) {
        setBlankMessage('Select a word or phrase in your notes first, or type one.');
        return;
      }
      const range = findInSource(generationInput.sourceMarkdown, phrase, exercise.blanks.map((b) => b.range));
      if (!range) {
        setBlankMessage(`Couldn't find “${phrase}” outside the existing blanks. Try a shorter phrase, exactly as it appears in your notes.`);
        return;
      }
      setBlankText('');
      void applyOverrides(addBlank(generationInput.overrides, range));
    },
    [generationInput, exercise, applyOverrides]
  );

  // --- library import (PRD-10) -------------------------------------------------

  /** Change how hard the open set's blanks are: new blanks right away, keeping answers typed so far. */
  const changeLevel = async (level: number) => {
    if (!generationInput || !exercise || isGenerating) return;
    const { overrides } = generationInput;
    // Difficulty is not a notes edit: when another tab saved newer notes for this
    // stable set id, regenerate those notes rather than reverting them. An unsaved
    // draft in this tab wins, though: changing difficulty must never erase it.
    const draftEdited = source !== generationInput.sourceMarkdown;
    const sourceMarkdown = draftEdited ? generationInput.sourceMarkdown : latestOpenSource(generationInput.sourceMarkdown);
    if (await handleGenerate(sourceMarkdown, level, overrides, { blanks: exercise.blanks, answers })) {
      if (!draftEdited) setSource(sourceMarkdown);
      setDifficulty(level);
    }
  };

  return { handleGrade, retryFailedOperation, handleRetryIncorrect, handleRetryAll, handleCopyAnki, handleDownloadAnki, applyOverrides, blankPhrase, changeLevel };
}
