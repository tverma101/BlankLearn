import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { autoCapitals } from '../autoCapitals';
import { isStudyShortcutTarget } from '../studyKeys';
import { WHY_WRONG, missContext, type AskContext } from '../ai/ask';
import { quizDueCount, today } from '../progress';
import { fileStem } from '../cardIO';
import { downloadTextFile } from '../exportAnki';
import { printViaBrowser } from '../print';
import { isPristineQuiz, parseQuestion, quizStore, quizToCsv, recordQuiz, recordQuizOutcomes, replaceQuizQuestions, type Quiz, type QuizQuestion } from '../quizzes';
import { storedEpochNumber } from '../clientStorage';
import { clearQuizDraft, keepQuizDraft, loadQuizDraft, quizDraftBase, type DraftQuestion, type QuizDraft } from '../quizDrafts';
import { clearQuizSitting, keepQuizSitting, loadQuizSitting, quizSittingBase, type QuizSitting } from '../quizSittings';
import { correctPos, permFor, rng, shuffledIndices } from '../quizShuffle';
import { PrintArea, QuizPrintSheet } from './PrintSheets';
import type { ToastValue } from './Toast';
import EmptyState from './EmptyState';
import RichText, { hasBlocks } from './RichText';
import { VisualHostContext, type VisualHost } from './visuals/context';
import FolderPicker from './FolderPicker';
import { MoreMenu } from './PopMenu';
import '../styles/quiz.css';

/** The share panel (and its compressor) loads only when Share link is pressed. */
const ShareLinkDialog = lazy(() => import('./ShareLink'));

type Props = {
  quizId: string;
  onBack: () => void;
  onDeleted: (quiz: Quiz) => void;
  onAsk?: (question: string, context?: AskContext) => void;
  /** Open Ask AI with this quiz attached and the make choices up. Always offered: without a connection the connect form shows. */
  onAskMake?: (quiz: Quiz) => void;
  /** Open the Study page on this quiz's questions as cards. */
  onStudy?: (quiz: Quiz) => void;
  showToast: (t: ToastValue) => void;
  /** A quiz just started by hand opens in the question editor, on one empty question. */
  startEditing?: boolean;
};

type Screen = 'start' | 'play' | 'results' | 'edit';
const blankQuestion = (origin: number | null): DraftQuestion => ({ prompt: '', choices: ['', ''], answer: 0, why: '', origin });

const LETTERS = 'ABCDEF';

/** Tall enough to show what's in it. */
const rowsFor = (text: string, least: number) => Math.min(14, Math.max(least, text.split('\n').length));

const pct = (correct: number, total: number) => (total ? Math.round((correct / total) * 100) : 0);

/**
 * One saved quiz, taken sitting by sitting: instant right/wrong feedback (or
 * checking at the end), the right answer tracked through each shuffle, the
 * missed ones to retry, and finished sittings recorded as best and last.
 */
export default function QuizPage({ quizId, onBack, onDeleted, onAsk, onAskMake, onStudy, showToast, startEditing = false }: Props) {
  const quizzes = quizStore.useAll();
  const quiz = quizzes.find((q) => q.id === quizId) ?? null;

  const [initialDraft] = useState(() => loadQuizDraft(quizId, storedEpochNumber()));
  const [initialSitting] = useState(() => quiz && !startEditing && !initialDraft ? loadQuizSitting(quiz, storedEpochNumber()) : null);
  const [screen, setScreen] = useState<Screen>(startEditing || initialDraft ? 'edit' : initialSitting ? 'play' : 'start');
  const [shuffle, setShuffle] = useState(initialSitting?.shuffle ?? true);
  const [exam, setExam] = useState(initialSitting?.exam ?? false);
  const [sitting, setSitting] = useState<QuizSitting | null>(initialSitting?.sitting ?? null);
  const [pos, setPos] = useState(initialSitting?.pos ?? 0);
  const [picks, setPicks] = useState<Record<number, number>>(initialSitting?.picks ?? {});
  const [sittingRetained, setSittingRetained] = useState(true);
  const [confirmDiscardSitting, setConfirmDiscardSitting] = useState(false);
  const liveSittingBase = useMemo(() => quiz ? quizSittingBase(quiz) : null, [quiz?.createdAt, quiz?.questions]);
  const [recorded, setRecorded] = useState(false);
  const [titleDraft, setTitleDraft] = useState(() => quizStore.get(quizId)?.title ?? '');
  const titleDirty = useRef(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // The starter question a hand-made quiz is saved with is replaced by an empty one to fill in.
  const [quizDraft, setQuizDraft] = useState<QuizDraft | null>(() =>
    initialDraft?.draft ?? (startEditing && quiz ? { base: quizDraftBase(quiz), epoch: storedEpochNumber(), questions: [blankQuestion(0)], handStarted: true } : null)
  );
  const [retained, setRetained] = useState<boolean | null>(initialDraft?.retained ?? null);
  const draft = quizDraft?.questions ?? [];
  const liveBase = useMemo(() => (quiz ? quizDraftBase(quiz) : null), [quiz?.createdAt, quiz?.questions]);
  const draftConflict = Boolean(quizDraft && quizDraft.base !== liveBase);
  const setDraft = (update: (questions: DraftQuestion[]) => DraftQuestion[]) => {
    if (!quizDraft) return;
    const next = { ...quizDraft, questions: update(quizDraft.questions) };
    setRetained(keepQuizDraft(quizId, next));
    setQuizDraft(next);
  };
  useEffect(() => {
    if (screen !== 'edit' || retained !== false) return;
    const warnBeforeReload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warnBeforeReload);
    return () => window.removeEventListener('beforeunload', warnBeforeReload);
  }, [screen, retained]);
  const [editError, setEditError] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [printing, setPrinting] = useState(false);

  const promptRef = useRef<HTMLHeadingElement>(null);
  const resultsRef = useRef<HTMLHeadingElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const regionRef = useRef<HTMLElement>(null);

  // Reset when the page switches to another quiz, not on mount, so a quiz
  // started by hand stays in its question editor.
  const shownQuizId = useRef(quizId);
  useEffect(() => {
    if (shownQuizId.current === quizId) return;
    shownQuizId.current = quizId;
    const recovered = loadQuizDraft(quizId, storedEpochNumber());
    const nextQuiz = quizStore.get(quizId);
    const attempt = nextQuiz && !recovered ? loadQuizSitting(nextQuiz, storedEpochNumber()) : null;
    setScreen(recovered ? 'edit' : attempt ? 'play' : 'start');
    setQuizDraft(recovered?.draft ?? null);
    setRetained(recovered?.retained ?? null);
    setSitting(attempt?.sitting ?? null);
    setPos(attempt?.pos ?? 0);
    setPicks(attempt?.picks ?? {});
    setShuffle(attempt?.shuffle ?? true);
    setExam(attempt?.exam ?? false);
    setSittingRetained(true);
    setConfirmDiscardSitting(false);
    setRecorded(false);
    setConfirmDelete(false);
    setEditError(null);
    setTitleDraft(quizStore.get(quizId)?.title ?? '');
    titleDirty.current = false;
  }, [quizId]);

  // Keep an untouched title field in sync with the saved quiz, including a
  // rename from another tab. An actual unfinished edit belongs to the learner.
  useEffect(() => {
    if (quiz && !titleDirty.current) setTitleDraft(quiz.title);
  }, [quiz?.title]);

  const sittingQuizId = useRef(quizId);
  useEffect(() => {
    // When this component is reused for another quiz, skip the stale render.
    if (sittingQuizId.current !== quizId) {
      sittingQuizId.current = quizId;
      return;
    }
    if ((screen !== 'play' && screen !== 'results') || !sitting) return;
    if (sitting.base !== liveSittingBase || sitting.epoch !== storedEpochNumber()) {
      clearQuizSitting(quizId);
      resetSitting();
      showToast({ text: 'The saved quiz changed. Start again with its current questions.' });
      return;
    }
    if (screen !== 'play') return;
    setSittingRetained(keepQuizSitting(quizId, { sitting, pos, picks, shuffle, exam }));
  }, [quizId, screen, sitting, liveSittingBase, pos, picks, shuffle, exam, showToast]);

  const resetSitting = () => {
    clearQuizSitting(quizId);
    setSitting(null);
    setPos(0);
    setPicks({});
    setRecorded(false);
    setConfirmDiscardSitting(false);
    setScreen('start');
  };

  const missedOf = (order: readonly number[], seed: number, answers: Record<number, number>): number[] =>
    quiz ? order.filter((qi) => answers[qi] !== correctPos(quiz.questions[qi] as QuizQuestion, qi, seed)) : [];

  const startSitting = (kind: 'full' | 'missed') => {
    if (!quiz) return;
    const seed = Math.floor(Math.random() * 1_000_000_000);
    let order: number[];
    if (kind === 'missed' && sitting) {
      const missed = missedOf(sitting.order, sitting.seed, picks);
      order = [...missed];
      if (shuffle) {
        const rand = rng(seed + 77);
        for (let i = order.length - 1; i > 0; i -= 1) {
          const j = Math.floor(rand() * (i + 1));
          [order[i], order[j]] = [order[j] as number, order[i] as number];
        }
      }
    } else {
      order = shuffle ? shuffledIndices(quiz.questions.length, rng(seed)) : [...quiz.questions.keys()];
    }
    if (!order.length) return;
    setSitting({ seed, order, kind, base: quizSittingBase(quiz), epoch: storedEpochNumber() });
    setPicks({});
    setPos(0);
    setRecorded(false);
    setScreen('play');
  };

  const currentQi = sitting && sitting.base === liveSittingBase && screen === 'play' ? (sitting.order[pos] as number) : null;
  const current = currentQi !== null && quiz ? (quiz.questions[currentQi] as QuizQuestion | undefined) : undefined;
  const perm = useMemo(
    () => (sitting && current && currentQi !== null ? permFor(sitting.seed, currentQi, current) : []),
    [sitting, current, currentQi]
  );
  const picked = currentQi !== null ? picks[currentQi] : undefined;
  const revealed = !exam && picked !== undefined && screen === 'play';

  useEffect(() => {
    if (screen === 'play') promptRef.current?.focus({ preventScroll: false });
  }, [screen, pos, sitting?.seed]);
  useEffect(() => {
    if (screen === 'results') resultsRef.current?.focus({ preventScroll: false });
  }, [screen]);

  const choose = (displayPos: number) => {
    if (!sitting || currentQi === null || !current) return;
    if (!exam && picks[currentQi] !== undefined) return;
    setPicks((prev) => ({ ...prev, [currentQi]: displayPos }));
    if (!exam) requestAnimationFrame(() => nextRef.current?.focus({ preventScroll: false }));
  };

  const finish = () => {
    if (!quiz || !sitting || sitting.base !== liveSittingBase || sitting.epoch !== storedEpochNumber()) return;
    const correct = sitting.order.filter(
      (qi) => picks[qi] === correctPos(quiz.questions[qi] as QuizQuestion, qi, sitting.seed)
    ).length;
    // Only a full sitting counts as the quiz score; a missed-only retry still
    // moves those questions' review boxes because that practice is the point of the retry.
    if (!recorded) {
      if (sitting.kind === 'full') recordQuiz(quiz.id, { correct, total: sitting.order.length });
      recordQuizOutcomes(
        quiz.id,
        sitting.order.map((qi) => ({ question: qi, correct: picks[qi] === correctPos(quiz.questions[qi] as QuizQuestion, qi, sitting.seed) })),
        today()
      );
      setRecorded(true);
    }
    clearQuizSitting(quiz.id);
    setScreen('results');
  };

  const advance = () => {
    if (!sitting || screen !== 'play') return;
    if (!exam && currentQi !== null && picks[currentQi] === undefined) return;
    if (pos < sitting.order.length - 1) setPos(pos + 1);
    else finish();
  };

  useEffect(() => {
    if (screen !== 'play') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (!isStudyShortcutTarget(event.target, regionRef.current)) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
      // Keys pressed in a picture or its big view belong to it.
      if (target?.closest?.('.vis, .vis-modal')) return;
      if (event.key === 'Enter') {
        if (tag === 'BUTTON') return;
        event.preventDefault();
        advance();
        return;
      }
      const key = event.key.toLowerCase();
      let at = -1;
      if (/^[1-6]$/.test(key)) at = Number(key) - 1;
      else if (/^[a-f]$/.test(key)) at = key.charCodeAt(0) - 97;
      if (at >= 0 && current && at < current.choices.length) {
        event.preventDefault();
        choose(at);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const askCurrent = () => {
    if (!onAsk || !current || currentQi === null || !sitting) return;
    const pickedPos = picks[currentQi];
    const pickedText = pickedPos !== undefined ? (current.choices[perm[pickedPos] as number] as string) : '';
    if (!exam && pickedPos !== undefined && pickedPos !== correctPos(current, currentQi, sitting.seed)) {
      onAsk(WHY_WRONG, missContext({ prompt: current.prompt, response: pickedText, expected: current.choices[current.answer] as string }));
    } else {
      onAsk(`Help me think through this quiz question: ${current.prompt}`, {
        label: `Quiz: ${current.prompt.slice(0, 40)}`,
        text: `Question: ${current.prompt}`
      });
    }
  };

  const commitTitle = (typed: string) => {
    if (!quiz) return;
    // Compare against the stored title, not this render's: a rename from
    // another tab must survive a blur of a field the learner never edited.
    const fresh = quizStore.get(quiz.id) ?? quiz;
    if (!titleDirty.current) {
      setTitleDraft(fresh.title);
      return;
    }
    titleDirty.current = false;
    const title = typed.trim().slice(0, 120);
    if (title && title !== fresh.title) quizStore.change(quiz.id, (q) => ({ ...q, title, updatedAt: Date.now() }));
    else setTitleDraft(fresh.title);
  };

  const openEdit = () => {
    if (!quiz) return;
    setQuizDraft({
      base: quizDraftBase(quiz),
      epoch: storedEpochNumber(),
      questions: quiz.questions.map((q, i) => ({ ...q, choices: [...q.choices], origin: i }))
    });
    setRetained(null);
    setEditError(null);
    setScreen('edit');
  };

  const closeEdit = () => {
    clearQuizDraft(quizId);
    setQuizDraft(null);
    setRetained(null);
    setEditError(null);
    setScreen('start');
  };

  const cancelEdit = () => {
    const handStarted = startEditing || quizDraft?.handStarted === true;
    closeEdit();
    // A hand-started quiz that was never filled in leaves nothing behind,
    // including when its typed draft was recovered after leaving and is then cancelled (#360).
    if (quiz && handStarted && isPristineQuiz(quiz)) {
      quizStore.remove(quiz.id);
      onBack();
    }
  };

  const saveEdit = () => {
    const fresh = quizStore.get(quizId);
    if (!fresh || !quizDraft) return;
    if (quizDraft.epoch !== storedEpochNumber() || quizDraft.base !== quizDraftBase(fresh)) {
      setEditError('The saved questions changed elsewhere. Copy any edits you want to keep, then cancel and reopen the editor.');
      return;
    }
    if (!draft.length) {
      setEditError('A quiz needs at least one question. Add one back, or cancel.');
      return;
    }
    const parsed = draft.map((d) => parseQuestion(d));
    const bad = parsed.filter((q) => q === null).length;
    if (bad) {
      setEditError(`${bad === 1 ? 'One question needs' : `${bad} questions need`} a prompt, 2 to 6 different choices and a right answer.`);
      return;
    }
    const questions = parsed.filter((q): q is QuizQuestion => q !== null);
    replaceQuizQuestions(fresh.id, questions, draft.map((d) => d.origin));
    closeEdit();
    showToast({ text: 'Quiz saved.' });
  };

  /** Print the saved questions as a paper test, with the answer sheet after them. */
  const printQuiz = () => {
    if (!quiz) return;
    setPrinting(true);
    requestAnimationFrame(() => printViaBrowser(quiz.title, () => setPrinting(false)));
  };

  const downloadCsv = () => {
    if (!quiz) return;
    const ok = downloadTextFile(`${fileStem(quiz.title)}.csv`, quizToCsv(quiz));
    showToast({ text: ok ? 'Quiz CSV downloaded.' : 'The browser blocked the download.' });
  };

  const deleteQuiz = () => {
    if (!quiz) return;
    const gone = quiz;
    showToast({ text: 'Quiz deleted.', undo: () => quizStore.put(gone) });
    clearQuizDraft(quiz.id);
    clearQuizSitting(quiz.id);
    quizStore.remove(quiz.id);
    onDeleted(gone);
  };

  const resultCorrect = quiz && sitting && sitting.base === liveSittingBase ? sitting.order.filter((qi) => picks[qi] === correctPos(quiz.questions[qi] as QuizQuestion, qi, sitting.seed)).length : 0;
  const resultMissed =
    quiz && sitting && sitting.base === liveSittingBase
      ? sitting.order
          .filter((qi) => picks[qi] !== correctPos(quiz.questions[qi] as QuizQuestion, qi, sitting.seed))
          .map((qi) => {
            const q = quiz.questions[qi] as QuizQuestion;
            const pickedPos = picks[qi];
            const pickedText = pickedPos !== undefined ? (q.choices[permFor(sitting.seed, qi, q)[pickedPos] as number] as string) : null;
            return { qi, q, pickedText };
          })
      : [];

  const host = useMemo<VisualHost>(() => (onAsk ? { onAsk: (text) => onAsk(text) } : {}), [onAsk]);

  if (!quiz) {
    return (
      <section className="quiz-page" aria-label="Quiz">
        <button type="button" className="btn btn-link quiz-back" onClick={onBack}>
          ← Back
        </button>
        <EmptyState
          icon="test"
          title="This quiz is gone"
          actions={
            <button type="button" className="btn btn-primary" onClick={onBack}>
              Back
            </button>
          }
        >
          It may have been deleted in another tab.
        </EmptyState>
      </section>
    );
  }

  /** The quiz's name, editable on the start screen and in the question editor. */
  const titleField = (
    <>
      <label className="sr-only" htmlFor="quiz-title">
        Quiz title
      </label>
      <input
        id="quiz-title"
        className="quiz-title-input"
        value={titleDraft}
        maxLength={120}
        {...autoCapitals}
        onChange={(event) => {
          titleDirty.current = true;
          setTitleDraft(event.target.value);
        }}
        onBlur={(event) => commitTitle(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commitTitle(event.currentTarget.value);
            (event.target as HTMLInputElement).blur();
          }
        }}
      />
    </>
  );

  return (
    <VisualHostContext.Provider value={host}>
    <section className="quiz-page" aria-label={quiz.title} ref={regionRef}>
      {/* The start screen has the breadcrumb for this. */}
      {screen !== 'start' && (
        <button type="button" className="btn btn-link quiz-back" onClick={onBack}>
          ← Back
        </button>
      )}

      {screen === 'start' && (
        <div className="quiz-start">
          {titleField}
          <p className="quiz-meta">
            <span>
              {quiz.questions.length} {quiz.questions.length === 1 ? 'question' : 'questions'}
            </span>
            {quiz.best && (
              <span>
                Best: {quiz.best.correct}/{quiz.best.total} ({pct(quiz.best.correct, quiz.best.total)}%)
              </span>
            )}
            {quiz.last && (
              <span>
                Last: {quiz.last.correct}/{quiz.last.total} ({pct(quiz.last.correct, quiz.last.total)}%)
              </span>
            )}
            {quizDueCount(quiz, today()) > 0 && <span>{quizDueCount(quiz, today())} due in review</span>}
          </p>
          <div className="quiz-controls">
            <label className="quiz-check">
              <input type="checkbox" checked={shuffle} onChange={(event) => setShuffle(event.target.checked)} /> Shuffle questions
            </label>
            <label className="quiz-check">
              <input type="checkbox" checked={exam} onChange={(event) => setExam(event.target.checked)} /> Check at the end
            </label>
            <FolderPicker
              label="Folder"
              value={quiz.folderId}
              onChange={(id) => quizStore.change(quiz.id, (q) => ({ ...q, folderId: id }))}
            />
          </div>
          <div className="item-actions">
            <button type="button" className="btn btn-primary" onClick={() => startSitting('full')}>
              Start quiz
            </button>
            {onStudy && (
              <button type="button" className="btn btn-outline" title="Study these questions as cards, in any mode or game" onClick={() => onStudy(quiz)}>
                Study
              </button>
            )}
            <button type="button" className="btn btn-outline" onClick={openEdit}>
              Edit questions
            </button>
            <MoreMenu
              title={quiz.title}
              groups={() => [
                {
                  id: 'use',
                  items: [
                    ...(onAskMake ? [{ id: 'more', label: 'Make more with Ask AI', icon: 'create' as const, run: () => onAskMake(quiz) }] : []),
                    { id: 'share', label: 'Share link', icon: 'link', run: () => setShareOpen(true) },
                    { id: 'print', label: 'Print test', icon: 'print', run: printQuiz },
                    { id: 'csv', label: 'Download .csv', icon: 'download', run: downloadCsv }
                  ]
                },
                { id: 'remove', items: [{ id: 'delete', label: 'Delete quiz', icon: 'trash', danger: true, run: () => setConfirmDelete(true) }] }
              ]}
            />
          </div>
          {confirmDelete && (
            <div className="quiz-danger-zone">
              <span>Delete this quiz?</span>
              <button type="button" className="btn btn-outline btn-danger" onClick={deleteQuiz}>
                Delete
              </button>
              <button type="button" className="btn btn-link" autoFocus onClick={() => setConfirmDelete(false)}>
                Cancel
              </button>
            </div>
          )}
          {shareOpen && (
            <Suspense fallback={null}>
              <ShareLinkDialog item={{ kind: 'quiz', title: quiz.title, questions: quiz.questions }} onClose={() => setShareOpen(false)} />
            </Suspense>
          )}
        </div>
      )}

      {screen === 'play' && sitting && current && currentQi !== null && (
        <div className="quiz-play">
          {!sittingRetained && <p className="field-error" role="alert">This browser cannot save the in-progress quiz. Finish before leaving or reloading.</p>}
          <div className="quiz-progress-row">
            <span className="meta">
              Question {pos + 1} of {sitting.order.length}
            </span>
            {exam && <span className="meta">Checked at the end</span>}
          </div>
          <div
            className="quiz-progress"
            role="progressbar"
            aria-label="Progress"
            aria-valuemin={0}
            aria-valuemax={sitting.order.length}
            aria-valuenow={pos + 1}
          >
            <div className="quiz-progress-bar" style={{ width: `${((pos + 1) / sitting.order.length) * 100}%` }} />
          </div>
          {hasBlocks(current.prompt) ? (
            <>
              <h3 className="sr-only" tabIndex={-1} ref={promptRef}>
                Question {pos + 1}
              </h3>
              <div className="quiz-prompt is-rich">
                <RichText>{current.prompt}</RichText>
              </div>
            </>
          ) : (
            <h3 className="quiz-prompt" tabIndex={-1} ref={promptRef}>
              <RichText>{current.prompt}</RichText>
            </h3>
          )}
          <ol className="quiz-choices">
            {perm.map((orig, p) => {
              const isRight = orig === current.answer;
              const isPicked = picked === p;
              return (
                <li key={p}>
                  <button
                    type="button"
                    className={`quiz-choice${revealed && isRight ? ' is-right' : ''}${revealed && isPicked && !isRight ? ' is-wrong' : ''}${
                      exam && isPicked ? ' is-picked' : ''
                    }`}
                    disabled={revealed}
                    onClick={() => choose(p)}
                  >
                    <span className="quiz-choice-key" aria-hidden="true">
                      {LETTERS[p]}
                    </span>
                    <span className="quiz-choice-text">
                      <RichText inline>{current.choices[orig] as string}</RichText>
                    </span>
                    {revealed && isRight && (
                      <span className="quiz-choice-mark" aria-hidden="true">
                        ✓
                      </span>
                    )}
                    {revealed && isPicked && !isRight && (
                      <span className="quiz-choice-mark" aria-hidden="true">
                        ×
                      </span>
                    )}
                    <span className="sr-only">
                      {revealed && isRight ? 'Right answer. ' : ''}
                      {revealed && isPicked && !isRight ? 'Your answer, not right. ' : ''}
                      {exam && isPicked ? 'Selected. ' : ''}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>

          {revealed && (
            <div className="quiz-feedback" role="status">
              {picked !== undefined && perm[picked] === current.answer ? (
                <div>
                  <span className="is-right-text">Right.</span> <RichText>{current.why}</RichText>
                </div>
              ) : (
                <div>
                  <span className="is-wrong-text">Not quite.</span> The right answer is{' '}
                  <RichText inline>{current.choices[current.answer] as string}</RichText>. <RichText>{current.why}</RichText>
                </div>
              )}
            </div>
          )}
          {exam && <p className="meta">You will see how you did at the end.</p>}

          <div className="quiz-play-actions">
            {exam && pos > 0 && (
              <button type="button" className="btn btn-outline" onClick={() => setPos(pos - 1)}>
                Previous
              </button>
            )}
            {onAsk && (
              <button type="button" className="btn btn-link" onClick={askCurrent}>
                Ask AI
              </button>
            )}
            {confirmDiscardSitting ? (
              <span>
                <button type="button" className="btn btn-link" onClick={resetSitting}>Discard answers</button>
                <button type="button" className="btn btn-link" onClick={() => setConfirmDiscardSitting(false)}>Keep playing</button>
              </span>
            ) : (
              <button type="button" className="btn btn-link" onClick={() => setConfirmDiscardSitting(true)}>Discard attempt</button>
            )}
            <p className="meta quiz-keys">
              <kbd>1</kbd>–<kbd>{perm.length}</kbd> or <kbd>A</kbd>–<kbd>{LETTERS[perm.length - 1]}</kbd> to answer · <kbd>Enter</kbd> next
            </p>
            {!exam ? (
              <button type="button" className="btn btn-primary" ref={nextRef} disabled={picked === undefined} onClick={advance}>
                {pos === sitting.order.length - 1 ? 'See results' : 'Next'}
              </button>
            ) : (
              <button type="button" className="btn btn-primary" onClick={advance}>
                {pos === sitting.order.length - 1 ? 'See results' : 'Next'}
              </button>
            )}
          </div>
        </div>
      )}

      {screen === 'results' && sitting && sitting.base === liveSittingBase && sitting.epoch === storedEpochNumber() && (
        <div className="quiz-results">
          <h3 className="quiz-score" tabIndex={-1} ref={resultsRef} role="status">
            You got {resultCorrect} of {sitting.order.length} ({pct(resultCorrect, sitting.order.length)}%)
          </h3>
          <p className="meta">
            {sitting.kind === 'full'
              ? quiz.best
                ? `Best so far: ${quiz.best.correct}/${quiz.best.total}.`
                : ''
              : 'Missed questions only — this score was not saved; answers still update spaced review.'}
          </p>
          {resultMissed.length === 0 ? (
            <p className="meta">Everything right. Nice work.</p>
          ) : (
            <>
              <h4>What you missed</h4>
              <ul className="quiz-missed">
                {resultMissed.map(({ qi, q, pickedText }) => (
                  <li key={qi}>
                    <div className="quiz-missed-prompt">
                      <RichText>{q.prompt}</RichText>
                    </div>
                    <p>Your answer: {pickedText === null ? '(no answer)' : <RichText inline>{pickedText}</RichText>}</p>
                    <p>
                      Right answer: <RichText inline>{q.choices[q.answer] as string}</RichText>
                    </p>
                    {q.why && (
                      <div className="meta">
                        <RichText>{q.why}</RichText>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          <div className="quiz-result-actions">
            {resultMissed.length > 0 && (
              <button type="button" className="btn btn-primary" onClick={() => startSitting('missed')}>
                Retry missed
              </button>
            )}
            <button type="button" className="btn btn-outline" onClick={() => startSitting('full')}>
              Retry all
            </button>
            <button type="button" className="btn btn-link" onClick={openEdit}>
              Edit questions
            </button>
            <button type="button" className="btn btn-link" onClick={onBack}>
              Done
            </button>
          </div>
        </div>
      )}

      {screen === 'edit' && (
        <div className="quiz-edit" {...autoCapitals}>
          <p className="quiz-kicker">Quiz</p>
          {titleField}
          <h3>Edit questions</h3>
          <p className="meta">Markdown works here: `code`, ```code blocks```, $math$ and tables.</p>
          {retained === true && <p className="meta" role="status">Draft kept in this tab. Save questions to update the quiz, or Cancel to discard the draft.</p>}
          {retained === false && <p className="alert alert-error" role="alert">The browser couldn’t keep this draft through a reload. Save the questions or copy your edits before closing this tab.</p>}
          {draftConflict && <p className="alert alert-error" role="alert">The saved questions changed elsewhere. Copy any edits you want to keep, then cancel and reopen the editor.</p>}
          {editError && (
            <p className="alert alert-error" role="alert">
              {editError}
            </p>
          )}
          {draft.map((d, i) => (
            <section key={i} className="quiz-edit-q" aria-label={`Question ${i + 1}`}>
              <div className="quiz-edit-q-head">
                <strong>Question {i + 1}</strong>
                <button
                  type="button"
                  className="btn btn-link btn-sm"
                  onClick={() => setDraft((list) => list.filter((_, j) => j !== i))}
                >
                  Remove question
                </button>
              </div>
              <label className="quiz-edit-field">
                Prompt
                <textarea
                  className="text-input"
                  rows={rowsFor(d.prompt, 2)}
                  value={d.prompt}
                  aria-label={`Prompt for question ${i + 1}`}
                  onChange={(event) =>
                    setDraft((list) => list.map((q, j) => (j === i ? { ...q, prompt: event.target.value } : q)))
                  }
                />
              </label>
              {hasBlocks(d.prompt) && (
                <details className="quiz-edit-preview">
                  <summary>Preview</summary>
                  <RichText>{d.prompt}</RichText>
                </details>
              )}
              {d.choices.map((choice, j) => (
                <div key={j} className="quiz-edit-choice">
                  <label className="quiz-edit-right">
                    <input
                      type="radio"
                      name={`quiz-right-${i}`}
                      checked={d.answer === j}
                      aria-label={`Right answer: choice ${j + 1} of question ${i + 1}`}
                      onChange={() => setDraft((list) => list.map((q, k) => (k === i ? { ...q, answer: j } : q)))}
                    />
                    Right
                  </label>
                  <textarea
                    className="text-input"
                    rows={rowsFor(choice, 1)}
                    value={choice}
                    aria-label={`Choice ${j + 1} for question ${i + 1}`}
                    onChange={(event) =>
                      setDraft((list) =>
                        list.map((q, k) => (k === i ? { ...q, choices: q.choices.map((c, m) => (m === j ? event.target.value : c)) } : q))
                      )
                    }
                  />
                  <button
                    type="button"
                    className="btn btn-link btn-sm"
                    aria-label={`Remove choice ${j + 1} from question ${i + 1}`}
                    disabled={d.choices.length <= 2}
                    onClick={() =>
                      setDraft((list) =>
                        list.map((q, k) => {
                          if (k !== i) return q;
                          const choices = q.choices.filter((_, m) => m !== j);
                          const answer = q.answer === j ? -1 : q.answer > j ? q.answer - 1 : q.answer;
                          return { ...q, choices, answer };
                        })
                      )
                    }
                  >
                    ×
                  </button>
                </div>
              ))}
              {d.choices.length < 6 && (
                <button
                  type="button"
                  className="btn btn-link btn-sm"
                  onClick={() => setDraft((list) => list.map((q, k) => (k === i ? { ...q, choices: [...q.choices, ''] } : q)))}
                >
                  Add choice
                </button>
              )}
              <label className="quiz-edit-field">
                Why (optional)
                <textarea
                  className="text-input"
                  rows={rowsFor(d.why, 1)}
                  value={d.why}
                  aria-label={`Why for question ${i + 1}`}
                  onChange={(event) => setDraft((list) => list.map((q, k) => (k === i ? { ...q, why: event.target.value } : q)))}
                />
              </label>
            </section>
          ))}
          <button
            type="button"
            className="btn btn-outline"
            disabled={draft.length >= 100}
            onClick={() =>
              setDraft((list) => [...list, { prompt: '', choices: ['', ''], answer: 0, why: '', origin: null }])
            }
          >
            Add question
          </button>
          <div className="quiz-result-actions">
            <button type="button" className="btn btn-primary" onClick={saveEdit} disabled={draftConflict}>
              Save questions
            </button>
            <button type="button" className="btn btn-link" onClick={cancelEdit}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {printing && (
        <PrintArea>
          <QuizPrintSheet title={quiz.title} questions={quiz.questions} />
        </PrintArea>
      )}
    </section>
    </VisualHostContext.Provider>
  );
}
