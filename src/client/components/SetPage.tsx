import { lazy, Suspense, useEffect, useId, useRef, useState, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from 'react';
import { lazyScreen } from '../lazyScreen';
import { SET_PARTS } from '../modeScreens';
import { autoCapitals } from '../autoCapitals';
import type { BlankMetadata, GenerateResponse, GenerationInput, GradeResponse, ManualOverrides } from '../../core/types';
import { hasOverrides, removeBlank } from '../blankEdits';
import { capTextByteGrowth } from '../capText';
import type { ExamSettings } from '../exam';
import { MOD_KEY, NEXT_BLANK_LEVEL, PASTE_BYTE_CUT_NOTICE, SAMPLE_ID } from '../appShared';
import type { RecentQuiz } from '../recent';
import type { Settings as SettingsValue } from '../settings';
import type { AskContext } from '../ai/ask';
import BlankLevel from './BlankLevel';
import ChunkBoundary from './ChunkBoundary';
import FolderPicker from './FolderPicker';
import GameFrame, { type Pip } from './GameFrame';
import { MAX_SOURCE_BYTES } from '../readNotes';
import { isCardOnlyNotes } from '../cardNotes';
import ScorePanel from './ScorePanel';
import { type MenuGroup } from './PopMenu';
import StudyHead from './StudyHead';
import { CardsProblem, SetCardList, StudyMode, useCardsRetry, type Mode } from './StudySet';
import type { StudySetState } from '../useStudySet';
import '../styles/modes.css';

// Lazy, as it was in App: the cloze renderer stays out of the first screen's download.
const ClozeDocument = lazyScreen(SET_PARTS.blanks);
/** The share panel (and its compressor) loads only when Share link is pressed. */
const ShareLinkDialog = lazy(() => import('./ShareLink'));

/** Sent to Ask AI from Sort, for a set whose cards have no topics yet. */
const ASK_TOPICS =
  'Give every card in this set a topic and save it to the set, so I can play Sort. Use 2 to 4 topics that say what their cards share, with 2 or more cards in each. Only add topics: no wrong answers, and no new or changed cards. Save them all at once, then reply with one short sentence.';

function Chip({ children }: { children: ReactNode }) {
  return <span className="chip">{children}</span>;
}

function NotesEditor({ source, words, feedbackEdited, isGenerating, onRegenerate, onChangeText }: { source: string; words: number; feedbackEdited: boolean; isGenerating: boolean; onRegenerate: () => Promise<boolean>; onChangeText: (text: string) => void }) {
  return (
    <section className="card editor-card" id="feedback-editor-panel" aria-label="Notes editor">
      <header className="card-head">
        <label className="field-label" htmlFor="feedback-input">
          Your notes
        </label>
        <span className="meta">
          {words} {words === 1 ? 'word' : 'words'}
        </span>
      </header>
      <textarea
        id="feedback-input"
        className="feedback-input"
        {...autoCapitals}
        value={source}
        onChange={(event) => onChangeText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void onRegenerate();
          }
        }}
        rows={8}
        aria-describedby="feedback-hint"
        spellCheck={false}
      />
      <footer className="card-foot">
        <p id="feedback-hint" className="meta">
          <kbd>{MOD_KEY}</kbd>
          <kbd>Enter</kbd> to save
        </p>
        {feedbackEdited && (
          <button type="button" className="btn btn-primary" onClick={() => void onRegenerate()} disabled={isGenerating}>
            Save notes
          </button>
        )}
      </footer>
    </section>
  );
}

// The exam-plan hook lives in its own module so App need not import this
// screen statically; re-exported here for existing importers.
export { useSetExam } from '../useSetExam';

interface SetPageProps {
  mode: Mode;
  quizTitle: string;
  study: StudySetState;
  exercise: GenerateResponse;
  generationInput: GenerationInput;
  blanks: readonly BlankMetadata[];
  answers: Record<string, string>;
  gradeByBlankId: Map<string, NonNullable<GradeResponse['results'][number]>>;
  grade: GradeResponse | null;
  retryIds: string[];
  answeredCount: number;
  isGenerating: boolean;
  isGrading: boolean;
  editingSource: boolean;
  setEditingSource: Dispatch<SetStateAction<boolean>>;
  source: string;
  setSource: Dispatch<SetStateAction<string>>;
  words: number;
  feedbackEdited: boolean;
  notice: string | null;
  setNotice: Dispatch<SetStateAction<string | null>>;
  regenerateOpenSet: () => Promise<boolean>;
  openSaved: RecentQuiz | undefined;
  openExam: (ExamSettings & { inheritedFrom?: string }) | undefined;
  moveSets: (ids: readonly string[], folderId: string | null) => void;
  hasAi: boolean;
  askAi: (text: string, setId: string | null, context?: AskContext, opts?: { auto?: boolean }) => void;
  onMakeMore: () => void;
  openSetId: string | null;
  ai: SettingsValue['ai'];
  openMode: (mode: Mode) => void;
  /** The Study page, on this set: its modes, games, scores and plan. */
  onStudy: () => void;
  /** Cards due across everything, for the Review button. */
  totalDue: number;
  onReview: () => void;
  editingBlanks: boolean;
  setEditingBlanks: Dispatch<SetStateAction<boolean>>;
  blankText: string;
  setBlankText: Dispatch<SetStateAction<string>>;
  blankMessage: string | null;
  setBlankMessage: Dispatch<SetStateAction<string | null>>;
  blankUndo: Array<ManualOverrides | undefined>;
  blankPhrase: (text: string) => void;
  applyOverrides: (next: ManualOverrides | undefined, undoing?: boolean) => Promise<void>;
  changeLevel: (level: number) => Promise<void>;
  handleGrade: () => Promise<void>;
  handleRetryIncorrect: () => void;
  handleRetryAll: () => void;
  handleCopyAnki: () => Promise<void>;
  handleDownloadAnki: () => void;
  exportStatus: string | null;
  scoreRef: RefObject<HTMLElement | null>;
  handleAnswerChange: (blankId: string, value: string) => void;
  handleEnterNext: (current: HTMLInputElement) => void;
}

/** The open set: what it holds (its own page), or one study mode on it. */
export default function SetPage(props: SetPageProps) {
  const { mode, quizTitle, study, exercise, generationInput, blanks, answers, gradeByBlankId, grade, retryIds, answeredCount, isGenerating, isGrading, editingSource, setEditingSource, source, setSource, words, feedbackEdited, notice, setNotice, regenerateOpenSet, openSaved, openExam, moveSets, hasAi, askAi, onMakeMore, openSetId, ai, openMode, onStudy, editingBlanks, setEditingBlanks, blankText, setBlankText, blankMessage, setBlankMessage, blankUndo, blankPhrase, applyOverrides, changeLevel, handleGrade, handleRetryIncorrect, handleRetryAll, handleCopyAnki, handleDownloadAnki, exportStatus, scoreRef, handleAnswerChange, handleEnterNext } = props;

  // Blank edits are shown as blanks, and a block without blanks needs no note: both are noise
  // here. The rest are shown once each, however many blocks raised them.
  const visibleWarnings = (exercise?.warnings ?? []).filter(
    (w, i, all) =>
      w.code !== 'MANUAL_OVERRIDE_APPLIED' &&
      w.code !== 'NO_CANDIDATES_IN_BLOCK' &&
      all.findIndex((other) => other.message === w.message) === i
  );
  /** A set that is only a list of cards offers the card modes, and its notes are edited as cards. */
  const cardsOnly = isCardOnlyNotes(generationInput?.sourceMarkdown ?? '');
  /** The built-in sample being tried out: nothing to file or keep until it is changed. */
  const trial = !openSaved && openSetId === SAMPLE_ID;
  const retryCards = useCardsRetry(study);
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const [moving, setMoving] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const resetButton = useRef<HTMLButtonElement>(null);
  const resetDialogId = useId();
  const blankSettings = useState(false);
  const firstBlank = blanks.findIndex((b) => !answers[b.blankId]?.trim());
  const blankPips = blanks.map((b, i): Pip => {
    const status = gradeByBlankId.get(b.blankId)?.status;
    if (status) return status === 'correct' ? 'done' : 'missed';
    return answers[b.blankId]?.trim() ? 'done' : i === firstBlank ? 'now' : 'todo';
  });
  /** The score, while every blank still holds the answer that was marked. */
  const asMarked = grade && retryIds.length === 0 && grade.results.every((r) => (answers[r.blankId] ?? '').trim() === (r.submitted ?? '').trim()) ? grade.score : null;
  /** What the ⋯ menu does with the set itself; its cards add their own (SetCards.tsx). */
  const setMenu = (): MenuGroup[] => [
    {
      id: 'set',
      items: [
        { id: 'notes', label: editingSource ? 'Close notes' : cardsOnly ? 'Edit as text' : 'Edit notes', icon: 'note', run: () => setEditingSource((open) => !open) },
        ...(openSaved ? [{ id: 'move', label: 'Move to folder', icon: 'folder' as const, run: () => setMoving(true) }] : []),
        { id: 'share', label: 'Share link', icon: 'link', run: () => setShareOpen(true) }
      ]
    },
    {
      id: 'ask',
      title: 'Ask AI',
      items: [
        ...(hasAi
          ? [
              {
                id: 'explain',
                label: 'Explain the main ideas',
                icon: 'ask' as const,
                run: () => askAi('Explain the main ideas of these notes simply, then tell me which flashcards mode or test to try first and link to it.', openSetId)
              }
            ]
          : []),
        // Always offered: without a connection the form shows how to connect one.
        { id: 'make', label: 'Make something from it', icon: 'create' as const, run: onMakeMore }
      ]
    }
  ];
  // A confirmation is only for the currently shown set and blank layout.
  useEffect(() => setConfirmReset(false), [mode, openSetId, exercise.exerciseId, isGenerating, isGrading]);
  // The folder picker and share dialog belong to this visit to the Cards tab.
  useEffect(() => {
    setMoving(false);
    setShareOpen(false);
  }, [mode, openSetId]);
  const cancelReset = () => {
    setConfirmReset(false);
    resetButton.current?.focus();
  };
  const handleEditorText = (text: string) => {
    const capped = capTextByteGrowth(text, source, MAX_SOURCE_BYTES);
    setSource(capped);
    if (capped !== text) setNotice(PASTE_BYTE_CUT_NOTICE);
    else if (notice) setNotice(null);
  };

  return (
    <>
            {mode === 'overview' && (
              <div className="study-hub">
                <StudyHead name={quizTitle} due={props.totalDue} onReview={props.onReview} tab="cards" cards={study.retryCards ? null : study.cards?.length} onModes={onStudy}>
                  <div className="study-tools" ref={setTools}>
                    {trial && <span className="meta">Built-in sample</span>}
                  </div>
                </StudyHead>
                {moving && openSaved && (
                  <div className="set-move">
                    <FolderPicker label="Folder" value={openSaved.folderId ?? null} onChange={(id) => moveSets([openSaved.id], id)} />
                    <button type="button" className="btn btn-link" onClick={() => setMoving(false)}>
                      Done
                    </button>
                  </div>
                )}
                {shareOpen && (
                  <Suspense fallback={null}>
                    <ShareLinkDialog
                      item={{
                        kind: 'set',
                        sourceMarkdown: generationInput.sourceMarkdown,
                        difficulty: generationInput.difficulty,
                        ...(study.source?.edits ? { cardEdits: study.source.edits } : {}),
                        ...(generationInput.overrides ? { overrides: generationInput.overrides } : {})
                      }}
                      onClose={() => setShareOpen(false)}
                    />
                  </Suspense>
                )}
                {editingSource && (
<NotesEditor source={source} words={words} feedbackEdited={feedbackEdited} isGenerating={isGenerating} onRegenerate={regenerateOpenSet} onChangeText={handleEditorText} />
)}
                {study.cardsError && <CardsProblem study={study} onRetry={retryCards} />}
                <SetCardList
                  key={study.setId}
                  title={quizTitle}
                  difficulty={generationInput.difficulty}
                  study={study}
                  overrides={generationInput.overrides}
                  exam={openExam}
                  tools={tools}
                  menu={setMenu}
                />
              </div>
            )}

            {mode !== 'overview' && mode !== 'blanks' && (
              <StudyMode
                key={study.setId}
                mode={mode}
                title={quizTitle}
                difficulty={generationInput.difficulty}
                overrides={generationInput.overrides}
                study={study}
                onAsk={hasAi ? (text, context) => askAi(text, openSetId, context) : undefined}
                onAskTopics={hasAi && openSetId ? () => askAi(ASK_TOPICS, openSetId, undefined, { auto: true }) : undefined}
                ai={ai}
                onOpenMode={openMode}
                onExit={onStudy}
              />
            )}

            {mode === 'blanks' && (
            <GameFrame
              game="blanks"
              onBack={onStudy}
              panel={blankSettings}
              pips={blankPips}
              className="is-blanks"
              count={blanks.length === 0 ? undefined : asMarked ? `${asMarked.correct} of ${asMarked.total} correct` : `${answeredCount} of ${blanks.length} answered`}
              options={
                <>
                  <BlankLevel difficulty={generationInput.difficulty} disabled={isGenerating} onChange={(level) => void changeLevel(level)} />
                  {blanks.length > 0 && (
                    <div className="blank-tools">
                      <button
                        ref={resetButton}
                        type="button"
                        className="btn play-quiet"
                        aria-expanded={confirmReset}
                        aria-controls={confirmReset ? resetDialogId : undefined}
                        disabled={isGenerating || isGrading}
                        onClick={() => {
                          if (confirmReset) cancelReset();
                          else if (Object.values(answers).some((answer) => answer.length > 0)) setConfirmReset(true);
                          else handleRetryAll();
                        }}
                      >
                        Reset answers
                      </button>
                      <button type="button" className="btn play-quiet" onClick={() => void handleCopyAnki()}>
                        Copy Anki cloze
                      </button>
                      <button type="button" className="btn play-quiet" onClick={handleDownloadAnki}>
                        Download .txt
                      </button>
                    </div>
                  )}
                  {confirmReset && (
                    <div
                      id={resetDialogId}
                      className="stale-note reset-answers-confirm"
                      role="alertdialog"
                      aria-label="Reset answers?"
                      aria-describedby={`${resetDialogId}-text`}
                      onKeyDown={(event) => {
                        if (event.key !== 'Escape') return;
                        event.preventDefault();
                        event.stopPropagation();
                        cancelReset();
                      }}
                    >
                      <p id={`${resetDialogId}-text`}>Clear all the answers you typed for this set? You’ll need to enter them again.</p>
                      <div className="btn-row">
                        <button type="button" className="btn btn-link" autoFocus onClick={cancelReset}>
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary btn-danger-fill"
                          disabled={isGenerating || isGrading}
                          onClick={() => {
                            setConfirmReset(false);
                            blankSettings[1](false);
                            handleRetryAll();
                          }}
                        >
                          Clear answers
                        </button>
                      </div>
                    </div>
                  )}
                  {exportStatus && (
                    <p className="meta export-status" role="status">
                      {exportStatus}
                    </p>
                  )}
                </>
              }
            >
            {editingBlanks && (
              <section id="blank-editor" className="play-sheet blank-editor" aria-labelledby="blank-editor-heading">
                <div className="card-head">
                  <h3 id="blank-editor-heading" className="card-title">
                    Edit blanks
                  </h3>
                  <span className="meta">
                    {blanks.length} {blanks.length === 1 ? 'blank' : 'blanks'}
                  </span>
                </div>
                <p className="meta">
                  Press × on a blank to keep that word visible. To blank something new, select it in your notes below
                  and press Blank selection, or type it here. Answers you already typed are kept.
                </p>
                <form
                  className="blank-editor-row"
                  onSubmit={(event) => {
                    event.preventDefault();
                    blankPhrase(blankText);
                  }}
                >
                  <input
                    className="text-input"
                    value={blankText}
                    onChange={(event) => setBlankText(event.target.value)}
                    placeholder="Word or phrase from your notes"
                    aria-label="Word or phrase to blank"
                  />
                  <button type="submit" className="btn btn-primary" disabled={isGenerating || !blankText.trim()}>
                    Blank it
                  </button>
                  <button
                    type="button"
                    className="btn btn-link"
                    // Keep the text selection when the button takes focus.
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => blankPhrase(window.getSelection?.()?.toString() ?? '')}
                    disabled={isGenerating}
                  >
                    Blank selection
                  </button>
                </form>
                {blankMessage && (
                  <p className="field-error" role="alert">
                    {blankMessage}
                  </p>
                )}
                <div className="btn-row">
                  <button
                    type="button"
                    className="btn btn-link"
                    disabled={blankUndo.length === 0 || isGenerating}
                    onClick={() => void applyOverrides(blankUndo[blankUndo.length - 1], true)}
                  >
                    Undo
                  </button>
                  <button
                    type="button"
                    className="btn btn-link"
                    disabled={!hasOverrides(generationInput.overrides) || isGenerating}
                    onClick={() => void applyOverrides(undefined)}
                  >
                    Reset to automatic blanks
                  </button>
                  <button type="button" className="btn btn-link" onClick={() => setEditingBlanks(false)}>
                    Done
                  </button>
                </div>
              </section>
            )}

            <section className="play-paper" aria-label="Cloze document">
              {feedbackEdited && (
                <div className="stale-note" role="status">
                  <p>
                    Your notes changed. Update the blanks to match; until then, checking grades the blanks you see.
                  </p>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void regenerateOpenSet()}
                    disabled={isGenerating}
                  >
                    Update blanks
                  </button>
                </div>
              )}

              {visibleWarnings.length > 0 && (
                <div className="warnings" aria-label="Generation warnings">
                  <Chip>Good to know</Chip>
                  <ul>
                    {visibleWarnings.map((warning, i) => (
                      <li key={`${warning.code}-${i}`}>{warning.message}</li>
                    ))}
                  </ul>
                </div>
              )}

              {blanks.length === 0 ? (
                <div className="no-blanks">
                  <h3 className="card-title">No blanks at this difficulty</h3>
                  <p>
                    {NEXT_BLANK_LEVEL[exercise.difficulty.level]
                      ? `Try ${NEXT_BLANK_LEVEL[exercise.difficulty.level]}, or add more detail to your notes.`
                      : 'Add more detail to your notes.'}
                  </p>
                </div>
              ) : (
                <ChunkBoundary compact>
                  <Suspense fallback={<div className="is-loading" aria-busy="true" aria-label="Loading blanks" />}>
                  <ClozeDocument
                    clozeMarkdown={exercise.clozeMarkdown}
                    blanks={blanks}
                    answers={answers}
                    gradeByBlankId={gradeByBlankId}
                    hintLevel={exercise.difficulty.hintLevel}
                    onAnswerChange={handleAnswerChange}
                    onEnterNext={handleEnterNext}
                    onRemoveBlank={
                      editingBlanks
                        ? (blank) => void applyOverrides(removeBlank(generationInput.overrides, blank.range))
                        : undefined
                    }
                    removeBlankDisabled={isGenerating}
                  />
                  </Suspense>
                </ChunkBoundary>
              )}

            </section>
            <div className="play-foot">
              <button
                type="button"
                className="btn play-quiet"
                onClick={() => {
                  setEditingBlanks((open) => !open);
                  setBlankMessage(null);
                }}
                aria-expanded={editingBlanks}
                aria-controls="blank-editor"
                disabled={feedbackEdited && !editingBlanks}
                title={feedbackEdited ? 'Update the blanks first: edits apply to the current notes' : undefined}
              >
                {editingBlanks ? 'Done editing blanks' : 'Edit blanks'}
              </button>
              {grade && <ScorePanel ref={scoreRef} grade={grade} retrying={retryIds.length > 0} />}
              {/* Checking the same answers again would say the same: offer what comes next instead. */}
              {asMarked && !isGrading ? (
                asMarked.correct < asMarked.total ? (
                  <button type="button" className="btn play-main" onClick={handleRetryIncorrect}>
                    Retry {asMarked.total - asMarked.correct} missed
                  </button>
                ) : (
                  <button type="button" className="btn play-main" onClick={onStudy}>
                    Done
                  </button>
                )
              ) : (
                blanks.length > 0 && (
                  <button type="button" className="btn play-main" onClick={() => void handleGrade()} disabled={isGrading || isGenerating}>
                    {isGrading ? 'Checking…' : grade ? 'Check again' : 'Check answers'}
                  </button>
                )
              )}
            </div>
            </GameFrame>
            )}

    </>
  );
}
