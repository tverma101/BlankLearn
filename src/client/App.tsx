import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BlankMetadata,
  GenerateResponse,
  GenerationInput,
  GradeResponse
} from '../core/types';
import { ApiError, fetchHealth, generateCloze, gradeAnswers } from './api';
import ClozeDocument from './components/ClozeDocument';
import ScorePanel from './components/ScorePanel';
import WordBank from './components/WordBank';
import { buildAnkiClozeText, buildAnkiTsv, copyText, downloadTextFile } from './exportAnki';
import { SAMPLE_MARKDOWN } from './sample';
import { clearSavedSession, loadSession, saveSession } from './storage';

const MAX_SOURCE_BYTES = 100 * 1024;
const DEFAULT_DIFFICULTY = 45;

export function describeDifficulty(value: number): { label: string; description: string } {
  if (value < 20) return { label: 'Gentle', description: 'Fewer blanks on key terms, with fuller hints.' };
  if (value < 45) return { label: 'Steady', description: 'A calm density of blanks for first recall.' };
  if (value < 70) return { label: 'Focused', description: 'More blanks, including short phrases.' };
  if (value < 90) return { label: 'Demanding', description: 'Dense blanks and shorter hints. Math may be blanked.' };
  return { label: 'Expert', description: 'Maximum density the passage supports, minimal hints.' };
}

function wordCount(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).filter(Boolean).length : 0;
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function focusBlankById(blankId: string) {
  if (typeof document === 'undefined') return false;
  const input = document.getElementById(`blank-${blankId}`) as HTMLInputElement | null;
  if (!input) return false;
  input.focus();
  input.select?.();
  return true;
}

function focusFirstRetry(retryIds: readonly string[]) {
  for (const id of retryIds) {
    if (focusBlankById(id)) return;
  }
}

export default function App() {
  const [initialSession] = useState(() => loadSession());
  const [source, setSource] = useState(initialSession?.sourceMarkdown ?? '');
  const [difficulty, setDifficulty] = useState(initialSession?.difficulty ?? DEFAULT_DIFFICULTY);
  const [exercise, setExercise] = useState<GenerateResponse | null>(initialSession?.exercise ?? null);
  const [generationInput, setGenerationInput] = useState<GenerationInput | null>(
    initialSession?.generationInput ?? null
  );
  const [answers, setAnswers] = useState<Record<string, string>>(initialSession?.answers ?? {});
  const [grade, setGrade] = useState<GradeResponse | null>(initialSession?.grade ?? null);
  const [retryIds, setRetryIds] = useState<string[]>(initialSession?.retryBlankIds ?? []);
  const [revealedHints, setRevealedHints] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<'generating' | 'grading' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorOperation, setErrorOperation] = useState<'generate' | 'grade' | null>(null);
  const [editingSource, setEditingSource] = useState(false);
  const [notice, setNotice] = useState<string | null>(
    initialSession?.exercise ? 'Restored your last exercise from this browser.' : null
  );
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [apiOnline, setApiOnline] = useState<boolean | null>(null);
  const [showRestored] = useState(Boolean(initialSession?.exercise));

  const generateAbort = useRef<AbortController | null>(null);
  const gradeAbort = useRef<AbortController | null>(null);
  const requestEpoch = useRef(0);
  const scoreRef = useRef<HTMLElement | null>(null);
  const focusedExerciseId = useRef<string | null>(initialSession?.exercise?.exerciseId ?? null);
  const justGraded = useRef(false);
  const pendingRetryFocus = useRef<string[] | null>(null);
  const exerciseRef = useRef(exercise);
  exerciseRef.current = exercise;

  // --- persistence -------------------------------------------------------
  useEffect(() => {
    saveSession({
      sourceMarkdown: source,
      difficulty,
      generationInput,
      exercise,
      answers,
      grade,
      retryBlankIds: retryIds
    });
  }, [source, difficulty, generationInput, exercise, answers, grade, retryIds]);

  // --- API health (non-blocking indicator) -------------------------------
  useEffect(() => {
    const controller = new AbortController();
    fetchHealth(controller.signal)
      .then(() => setApiOnline(true))
      .catch(() => {
        if (!controller.signal.aborted) setApiOnline(false);
      });
    return () => controller.abort();
  }, []);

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
  const words = wordCount(source);
  const diff = describeDifficulty(difficulty);
  const missedCount = grade ? grade.score.incorrect + grade.score.unanswered : 0;
  const feedbackEdited = Boolean(
    exercise &&
      generationInput &&
      (generationInput.sourceMarkdown !== source || generationInput.difficulty !== difficulty)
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

  const toggleHint = useCallback((blankId: string) => {
    setRevealedHints((prev) => {
      const next = new Set(prev);
      if (next.has(blankId)) next.delete(blankId);
      else next.add(blankId);
      return next;
    });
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
    setAnswers({});
    setGrade(null);
    setRetryIds([]);
    setRevealedHints(new Set());
    setError(null);
    setErrorOperation(null);
    setEditingSource(false);
    setExportStatus(null);
    setNotice(null);
  }, [invalidateInFlight]);

  const loadSample = useCallback(() => {
    resetExercise();
    setSource(SAMPLE_MARKDOWN);
    setNotice('Sample loaded — choose a difficulty, then generate blanks.');
  }, [resetExercise]);

  const clearFeedback = useCallback(() => {
    setSource('');
    setError(null);
    setErrorOperation(null);
    setNotice(null);
  }, []);

  const clearAll = useCallback(() => {
    clearSavedSession();
    setSource('');
    setDifficulty(DEFAULT_DIFFICULTY);
    resetExercise();
  }, [resetExercise]);

  const handleGenerate = useCallback(async () => {
    const trimmed = source.trim();
    if (!trimmed) {
      setErrorOperation('generate');
      setError('Paste some Markdown or LaTeX feedback first, or load the sample.');
      return;
    }
    if (byteLength(source) > MAX_SOURCE_BYTES) {
      setErrorOperation('generate');
      setError('That feedback is over 100 KB. Try a shorter passage.');
      return;
    }
    invalidateInFlight();
    const epoch = requestEpoch.current;
    const controller = new AbortController();
    generateAbort.current = controller;
    // Keep the exact object that is sent — /api/grade replays it server-side.
    const input: GenerationInput = { sourceMarkdown: source, difficulty };
    setBusy('generating');
    setError(null);
    setErrorOperation(null);
    setExportStatus(null);
    try {
      const generated = await generateCloze(input, controller.signal);
      if (epoch !== requestEpoch.current) return;
      setGenerationInput(input);
      setExercise(generated);
      setAnswers(Object.fromEntries(generated.blanks.map((b) => [b.blankId, ''])));
      setGrade(null);
      setRetryIds([]);
      setRevealedHints(new Set());
      setEditingSource(false);
      setNotice(
        generated.blanks.length > 0
          ? `${generated.blanks.length} ${generated.blanks.length === 1 ? 'blank' : 'blanks'} ready. Type your answers in the document.`
          : 'No blanks were selected at this difficulty — try a higher difficulty or richer feedback.'
      );
    } catch (err) {
      if (epoch !== requestEpoch.current) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setErrorOperation('generate');
      setError(err instanceof ApiError ? err.message : 'Could not generate blanks. Please try again.');
    } finally {
      if (generateAbort.current === controller) {
        setBusy(null);
        generateAbort.current = null;
      }
    }
  }, [source, difficulty, invalidateInFlight]);

  const handleGrade = useCallback(async () => {
    if (!exercise || !generationInput || busy) return;
    invalidateInFlight();
    const epoch = requestEpoch.current;
    const controller = new AbortController();
    gradeAbort.current = controller;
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
      if (epoch !== requestEpoch.current) return;
      justGraded.current = true;
      setGrade(result);
      setRetryIds([]);
      setExportStatus(null);
    } catch (err) {
      if (epoch !== requestEpoch.current) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setErrorOperation('grade');
      setError(err instanceof ApiError ? err.message : 'Could not check your answers. Please try again.');
    } finally {
      if (gradeAbort.current === controller) {
        setBusy(null);
        gradeAbort.current = null;
      }
    }
  }, [exercise, generationInput, answers, busy, invalidateInFlight]);

  const retryFailedOperation = useCallback(async () => {
    if (errorOperation === 'grade') await handleGrade();
    else await handleGenerate();
  }, [errorOperation, handleGrade, handleGenerate]);

  const handleRetryIncorrect = useCallback(() => {
    if (!grade) return;
    const missed = grade.results.filter((r) => r.status !== 'correct').map((r) => r.blankId);
    if (missed.length === 0) return;
    setRetryIds(missed);
    pendingRetryFocus.current = missed;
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
    setRetryIds([]);
    setError(null);
    setErrorOperation(null);
    setAnswers((prev) => Object.fromEntries(Object.keys(prev).map((id) => [id, ''])));
    setNotice('Answers cleared. Fill every blank again when ready.');
    const first = exerciseRef.current?.blanks[0];
    if (first) requestAnimationFrame(() => focusBlankById(first.blankId));
  }, [invalidateInFlight]);

  const handleFillBlank = useCallback((blankId: string, value: string) => {
    setAnswers((prev) => ({ ...prev, [blankId]: value }));
    requestAnimationFrame(() => focusBlankById(blankId));
  }, []);

  const handleCopyAnki = useCallback(async () => {
    if (!exercise) return;
    const text = buildAnkiClozeText(exercise.clozeMarkdown, exercise.blanks, expectedByBlankId);
    const ok = await copyText(text);
    setExportStatus(ok ? 'Anki cloze copied to the clipboard.' : 'Copy was blocked — use Download .txt instead.');
  }, [exercise, expectedByBlankId]);

  const handleDownloadAnki = useCallback(() => {
    if (!exercise) return;
    const text = buildAnkiTsv(exercise.clozeMarkdown, exercise.blanks, expectedByBlankId);
    const ok = downloadTextFile('blanklearn-anki.txt', text);
    setExportStatus(ok ? 'Downloaded blanklearn-anki.txt — import it into Anki.' : 'Download was blocked by the browser.');
  }, [exercise, expectedByBlankId]);

  // --- render ---------------------------------------------------------------
  const hasExercise = Boolean(exercise);
  const isGenerating = busy === 'generating';
  const isGrading = busy === 'grading';
  const sourceEditorOpen = !hasExercise || editingSource;

  return (
    <div className="app-shell">
      <a className="skip-link" href="#document-panel">
        Skip to exercise
      </a>
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            B<span>L</span>
          </span>
          <div>
            <h1 className="brand-name">BlankLearn</h1>
            <p className="brand-tag">Turn tutor feedback into recall practice</p>
          </div>
        </div>
        <p className={`api-status ${apiOnline === null ? 'is-unknown' : apiOnline ? 'is-online' : 'is-offline'}`}>
          <span className="api-dot" aria-hidden="true" />
          {apiOnline === null ? 'Checking service…' : apiOnline ? 'Study service connected' : 'Service offline — run npm run dev'}
        </p>
      </header>

      <div className="layout">
        <aside className="panel controls" aria-label="Exercise setup">
          <section aria-labelledby="feedback-heading">
            <div className="section-head">
              <h2 id="feedback-heading">1 · Your feedback</h2>
              <span className="word-count" aria-label={`${words} words`}>
                {words} {words === 1 ? 'word' : 'words'}
              </span>
            </div>
            {hasExercise && (
              <button
                type="button"
                className="btn btn-secondary source-edit-toggle"
                onClick={() => setEditingSource((open) => !open)}
                aria-expanded={sourceEditorOpen}
                aria-controls="feedback-editor-panel"
              >
                {sourceEditorOpen ? 'Hide feedback' : 'Edit feedback'}
              </button>
            )}
            {sourceEditorOpen ? (
              <div id="feedback-editor-panel">
                <label className="field-label" htmlFor="feedback-input">
                  Paste Markdown or LaTeX tutor feedback
                </label>
                <textarea
                  id="feedback-input"
                  className="feedback-input"
                  value={source}
                  onChange={(event) => {
                    setSource(event.target.value);
                    if (notice) setNotice(null);
                  }}
                  placeholder={'# Respiration feedback\n\n**Glycolysis** splits glucose…'}
                  rows={10}
                  aria-describedby="feedback-hint"
                  spellCheck={false}
                />
                <p id="feedback-hint" className="field-hint">
                  Markdown, lists, tables and inline LaTeX math are preserved.
                </p>
                <div className="btn-row">
                  <button type="button" className="btn btn-secondary" onClick={loadSample}>
                    Load biology sample
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={clearFeedback} disabled={!source}>
                    Clear text
                  </button>
                </div>
              </div>
            ) : (
              <div id="feedback-editor-panel" className="source-mask">
                <p>Source hidden while studying so answers stay out of sight.</p>
              </div>
            )}
          </section>

          <section aria-labelledby="difficulty-heading">
            <div className="section-head">
              <h2 id="difficulty-heading">2 · Difficulty</h2>
              <span className="difficulty-badge" aria-live="polite">
                {difficulty} · {diff.label}
              </span>
            </div>
            <label className="field-label" htmlFor="difficulty-slider">
              Blank density and challenge
            </label>
            <input
              id="difficulty-slider"
              className="difficulty-slider"
              type="range"
              min={0}
              max={100}
              step={1}
              value={difficulty}
              onChange={(event) => setDifficulty(Number(event.target.value))}
              aria-valuetext={`${difficulty} out of 100, ${diff.label}`}
            />
            <div className="slider-labels" aria-hidden="true">
              <span>Gentle</span>
              <span>Expert</span>
            </div>
            <p className="field-hint">{diff.description}</p>
            {exercise && (
              <p className="resolved-hint">
                This exercise: {exercise.difficulty.blanksPer100Words} blanks / 100 words · hints:{' '}
                {exercise.difficulty.hintLevel.replace(/-/g, ' ')}
                {exercise.difficulty.includeMathExpressions ? ' · math included' : ''}
              </p>
            )}
          </section>

          <section aria-labelledby="generate-heading">
            <h2 id="generate-heading" className="sr-only">
              Generate blanks
            </h2>
            <button
              type="button"
              className="btn btn-primary btn-block"
              onClick={() => void handleGenerate()}
              disabled={isGenerating || !source.trim()}
              aria-describedby="generate-note"
            >
              {isGenerating ? 'Generating blanks…' : hasExercise ? 'Regenerate blanks' : 'Generate blanks'}
            </button>
            <p id="generate-note" className="field-hint">
              {hasExercise
                ? 'Regenerating replays your current text and difficulty exactly.'
                : 'Answers stay on the server until you check — they are never in the exercise.'}
            </p>
            <div className="btn-row">
              <button type="button" className="btn btn-ghost" onClick={resetExercise} disabled={!hasExercise}>
                New exercise
              </button>
              <button type="button" className="btn btn-ghost danger" onClick={clearAll}>
                Clear all
              </button>
            </div>
          </section>

          {hasExercise && blanks.length > 0 && (
            <section aria-labelledby="check-heading">
              <h2 id="check-heading">3 · Check yourself</h2>
              <p className="progress-label" aria-live="polite">
                {answeredCount} of {blanks.length} answered
              </p>
              <div
                className="answer-progress"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={blanks.length}
                aria-valuenow={answeredCount}
                aria-label={`${answeredCount} of ${blanks.length} blanks answered`}
              >
                <div
                  className="answer-progress-fill"
                  style={{ width: `${blanks.length ? (answeredCount / blanks.length) * 100 : 0}%` }}
                />
              </div>
              <button
                type="button"
                className="btn btn-primary btn-block"
                onClick={() => void handleGrade()}
                disabled={isGrading || isGenerating}
              >
                {isGrading ? 'Checking…' : grade ? 'Check again' : 'Check answers'}
              </button>
              <div className="btn-row">
                {missedCount > 0 && retryIds.length === 0 && (
                  <button type="button" className="btn btn-secondary" onClick={handleRetryIncorrect}>
                    Retry incorrect ({missedCount})
                  </button>
                )}
                <button type="button" className="btn btn-ghost" onClick={handleRetryAll}>
                  Reset answers
                </button>
              </div>
              <div className="export-actions">
                <button type="button" className="btn btn-secondary" onClick={() => void handleCopyAnki()}>
                  Copy Anki cloze
                </button>
                <button type="button" className="btn btn-ghost" onClick={handleDownloadAnki}>
                  Download .txt
                </button>
              </div>
              <p className="field-hint">
                {grade
                  ? 'Export now includes the graded answers.'
                  : 'Anki export fills answers in only after you check.'}
              </p>
              {exportStatus && (
                <p className="export-status" role="status">
                  {exportStatus}
                </p>
              )}
            </section>
          )}

          {exercise && (
            <WordBank
              blanks={blanks}
              gradeByBlankId={gradeByBlankId}
              hintLevel={exercise.difficulty.hintLevel}
              revealedHints={revealedHints}
              onToggleHint={toggleHint}
              onFocusBlank={focusBlankById}
              onFillBlank={handleFillBlank}
            />
          )}
        </aside>

        <main className="main-column" id="document-panel">
          {error && (
            <div className="alert alert-error" role="alert">
              <div>
                <strong>Something went wrong.</strong>
                <span> {error}</span>
              </div>
              <div className="alert-actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => void retryFailedOperation()}
                  disabled={busy !== null}
                >
                  Try again
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => {
                    setError(null);
                    setErrorOperation(null);
                  }}
                  aria-label="Dismiss error"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {notice && !error && (
            <p className="notice" role="status">
              {notice}
              {showRestored && notice.startsWith('Restored') && (
                <button type="button" className="notice-dismiss" onClick={() => setNotice(null)} aria-label="Dismiss restored message">
                  ×
                </button>
              )}
            </p>
          )}

          {grade && hasExercise && (
            <ScorePanel
              ref={scoreRef}
              grade={grade}
              retryingCount={retryIds.length}
              onRetryIncorrect={handleRetryIncorrect}
              onRetryAll={handleRetryAll}
            />
          )}

          {!hasExercise && !isGenerating && (
            <section className="empty-state" aria-labelledby="empty-heading">
              <div className="empty-art" aria-hidden="true">
                <span className="empty-line wide" />
                <span className="empty-line" />
                <span className="empty-blank" /> <span className="empty-line short" />
                <span className="empty-line" /> <span className="empty-blank short" />
                <span className="empty-line wide" />
              </div>
              <h2 id="empty-heading">Paste feedback. Retrieve it from memory.</h2>
              <p>
                BlankLearn blanks the terms that matter — directly inside your tutor&apos;s Markdown, math and lists
                intact — then grades your typed answers on the server.
              </p>
              <ol className="steps">
                <li>
                  <strong>1</strong> Paste feedback
                </li>
                <li>
                  <strong>2</strong> Pick a difficulty
                </li>
                <li>
                  <strong>3</strong> Type, check, retry misses
                </li>
              </ol>
              <button type="button" className="btn btn-primary" onClick={loadSample}>
                Try the biology sample
              </button>
            </section>
          )}

          {isGenerating && (
            <section className="document-card is-loading" aria-busy="true" aria-labelledby="loading-heading">
              <h2 id="loading-heading" className="sr-only">
                Generating blanks
              </h2>
              <div className="skeleton skeleton-title" />
              <div className="skeleton" />
              <div className="skeleton" />
              <div className="skeleton short" />
              <p className="loading-label" role="status">
                Blanking key terms while preserving your Markdown and math…
              </p>
            </section>
          )}

          {exercise && !isGenerating && (
            <section className="document-card" aria-labelledby="exercise-heading">
              <div className="document-head">
                <div>
                  <h2 id="exercise-heading" className="document-title">
                    Your exercise
                  </h2>
                  <p className="document-meta">
                    {blanks.length} {blanks.length === 1 ? 'blank' : 'blanks'} · {exercise.stats.wordCount} words ·{' '}
                    {exercise.difficulty.slider}/100 {describeDifficulty(exercise.difficulty.slider).label}
                    {retryIds.length > 0 ? ` · retrying ${retryIds.length}` : ''}
                  </p>
                </div>
                <p className="document-tip">
                  Type in the numbered blanks. <kbd>Enter</kbd> moves to the next one.
                </p>
              </div>

              {feedbackEdited && (
                <p className="stale-note" role="status">
                  Feedback edited — this exercise still uses the previous text and difficulty. Regenerate when ready;
                  checking still grades against the exercise you see.
                </p>
              )}

              {exercise.warnings.length > 0 && (
                <div className="warnings" aria-label="Generation warnings">
                  <strong>Good to know</strong>
                  <ul>
                    {exercise.warnings.map((warning, i) => (
                      <li key={`${warning.code}-${i}`}>{warning.message}</li>
                    ))}
                  </ul>
                </div>
              )}

              {blanks.length === 0 ? (
                <div className="no-blanks">
                  <h3>No blanks at this difficulty</h3>
                  <p>
                    The passage and settings produced no safe blanks. Raise the difficulty, or add more substantive
                    feedback, then regenerate.
                  </p>
                  <button type="button" className="btn btn-primary" onClick={() => void handleGenerate()}>
                    Regenerate
                  </button>
                </div>
              ) : (
                <ClozeDocument
                  clozeMarkdown={exercise.clozeMarkdown}
                  blanks={blanks}
                  answers={answers}
                  gradeByBlankId={gradeByBlankId}
                  hintLevel={exercise.difficulty.hintLevel}
                  onAnswerChange={handleAnswerChange}
                  onEnterNext={handleEnterNext}
                />
              )}

              <div className="document-foot">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void handleGrade()}
                  disabled={isGrading || blanks.length === 0}
                >
                  {isGrading ? 'Checking…' : grade ? 'Check again' : 'Check answers'}
                </button>
                {missedCount > 0 && retryIds.length === 0 && (
                  <button type="button" className="btn btn-secondary" onClick={handleRetryIncorrect}>
                    Retry incorrect ({missedCount})
                  </button>
                )}
                <span className="document-foot-note">
                  {grade ? 'Expected answers are shown on incorrect blanks.' : 'Check when every blank has an attempt — unanswered counts as missed.'}
                </span>
              </div>
            </section>
          )}

          <p className="footer-note">
            Local-first practice: your exercise is saved only in this browser. Answers are graded by replaying your
            exact generation on the server — never trusted from the page.
          </p>
        </main>
      </div>
    </div>
  );
}
