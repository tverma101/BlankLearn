import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type {
  BlankMetadata,
  DifficultyLevel,
  GenerateResponse,
  GenerationInput,
  GradeResponse,
  ManualOverrides
} from '../core/types';
import { ALGORITHM_VERSION } from '../core/constants';
import { resolveDifficulty } from '../core/difficulty';
import { ApiError, fetchCards, generateCloze, gradeAnswers } from './api';
import { addBlank, carryAnswers, findInSource, hasOverrides, removeBlank } from './blankEdits';
import { notesFromCards, type CardPair } from './cardIO';
import type { AppTools } from './ai/actions';
import FocusTimer from './components/FocusTimer';
import NavIcon, { type IconName } from './components/NavIcon';
import BlankLevel, { DEFAULT_DIFFICULTY } from './components/BlankLevel';
import FolderPicker from './components/FolderPicker';
import Home from './components/Home';
import EmptyState from './components/EmptyState';
import NewMenu from './components/NewMenu';
import type { Command } from './components/CommandPalette';
import ProgressRing from './components/ProgressRing';
import Toast, { useToast } from './components/Toast';
import ChunkBoundary from './components/ChunkBoundary';
import type { AskRequest } from './components/Assistant';
import { summarizeActivity } from './activity';
import { loadSettings, saveSettings, SETTINGS_KEY, type Settings as SettingsValue } from './settings';
import type { ReviewSet } from './components/Review';
import { cardsForAnswers, dueCount, quizzesDueCount, recordOutcomes, today } from './progress';
import { childFolders, createFolder, folderPath, folderStore } from './folders';
import { examSettingsForSet, validExamCapacity, validExamDate } from './exam';
import { createNote, noteMarkdown, noteStore, noteTitle, type Note } from './notes';
import { createQuiz, quizStore, type QuizQuestion } from './quizzes';
import { libraryTools } from './ai/libraryTools';
import { byteLength, MAX_SOURCE_BYTES, readNotesFile, withFileTitle } from './readNotes';
import { capTextGrowth } from './capText';
import { useLibrary, type LibrarySessionApi } from './useLibrary';
import { useExerciseSession } from './useExerciseSession';
import { useGrading } from './useGrading';
import { useNavigation } from './useNavigation';
import { COARSE_POINTER, MOD_KEY, MAX_SOURCE_CHARS, NEXT_BLANK_LEVEL, PASTE_CUT_NOTICE, SAMPLE_ID, focusBlankById, focusFirstRetry, hasHash, idForSource, restoredSetId, routeItem, useApiOnline, useMediaQuery, useRailOpen, useTheme, useTodayNumber, wordCount, type KeepAnswers, type View } from './appShared';

// Kept as an App export for existing callers and tests.
export { readNotesFile };
import ScorePanel from './components/ScorePanel';
import { formatTenths } from './components/Match';
import { DROPPED_EDITS_NOTICE, MODES, MODE_COLOR, ModeGrid, SetCardList, StudyMode, modeLabel as labelForMode, useStudySet, type Mode, type StudySetState } from './components/StudySet';
import PrivacyNote from './components/PrivacyNote';
import { enabledConnections } from './ai/connections';
import type { AskContext } from './ai/ask';
import { currentRoute, routeHash, SETTINGS_LABELS, SETTINGS_SECTIONS, type Route, type SettingsSection } from './route';
import { addAttempt, loadProgress, updateStoredProgress } from './studyStore';
import { TOP_BOX, type ReviewOutcome } from '../core/review';
import { buildAnkiClozeText, buildAnkiTsv, copyText, downloadTextFile } from './exportAnki';
import { SAMPLE_MARKDOWN } from './sample';
import { loadSession, saveSession, type StoredSetAnswers } from './storage';
import { retryUnsaved, unsavedEntries, useSaveProblem } from './saveHealth';
import { canonicalSetId, loadRecent, recordRecentScore, titleFromMarkdown, upsertRecent, type RecentQuiz } from './recent';
import './styles/app.css';

// Screens most visits never open load on demand, keeping the first screen's download small.
const Assistant = lazy(() => import('./components/Assistant'));
/** Ctrl+K's palette loads apart from the first screen, and is fetched soon after start so it opens at once. */
const loadPalette = () => import('./components/CommandPalette');
const CommandPalette = lazy(loadPalette);
const ClozeDocument = lazy(() => import('./components/ClozeDocument'));
const Create = lazy(() => import('./components/Create'));
const Dashboard = lazy(() => import('./components/Dashboard'));
const LibraryPage = lazy(() => import('./components/LibraryPage'));
const NotePage = lazy(() => import('./components/NotePage'));
const QuizPage = lazy(() => import('./components/QuizPage'));
const Review = lazy(() => import('./components/Review'));
const Settings = lazy(() => import('./components/Settings'));

function Chip({ children }: { children: ReactNode }) {
  return <span className="chip">{children}</span>;
}

export default function App() {
  const [initialRoute] = useState<Route>(currentRoute);
  const [initialRecentList] = useState<RecentQuiz[]>(loadRecent);
  // An address naming another set wins over the restored session.
  const [initialOpen] = useState(() => {
    const saved = loadSession();
    if (!saved) return { session: null, setId: null as string | null };
    const setId = restoredSetId(saved, initialRecentList);
    const routeSetId = initialRoute.view === 'set' ? canonicalSetId(initialRecentList, initialRoute.setId) : null;
    const keep = initialRoute.view !== 'set' || setId === routeSetId;
    return { session: keep ? saved : null, setId: keep ? setId : null };
  });

  const [error, setError] = useState<string | null>(null);
  const [errorOperation, setErrorOperation] = useState<'generate' | 'grade' | 'upload' | null>(null);
  const { appearance, theme, setAppearance, toggle: toggleTheme } = useTheme();
  const wideScreen = useMediaQuery('(min-width: 1440px)');
  const phoneScreen = useMediaQuery('(max-width: 900px)');
  const [railOpen, setRailOpenState] = useRailOpen();
  const railToggleFocus = useRef(false);
  const openRailButton = useRef<HTMLButtonElement>(null);
  const closeRailButton = useRef<HTMLButtonElement>(null);
  const setRailOpen = (open: boolean) => {
    railToggleFocus.current = true;
    setRailOpenState(open);
  };
  useEffect(() => {
    // The clicked toggle unmounts, so hand focus to its counterpart.
    if (!railToggleFocus.current) return;
    railToggleFocus.current = false;
    (railOpen ? closeRailButton : openRailButton).current?.focus();
  }, [railOpen]);
  const [settings, setSettingsState] = useState<SettingsValue>(loadSettings);
  const updateSettings = useCallback((next: SettingsValue) => {
    setSettingsState(next);
    saveSettings(next);
  }, []);
  // Fetch the palette's code once the first screen is up, so Ctrl+K opens at once.
  useEffect(() => {
    const timer = setTimeout(() => void loadPalette().catch(() => undefined), 1500);
    return () => clearTimeout(timer);
  }, []);
  // Another tab's settings change arrives as a storage event, like the theme's.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === SETTINGS_KEY || event.key === null) setSettingsState(loadSettings());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const [askOpen, setAskOpen] = useState(false);
  const [askRequest, setAskRequest] = useState<AskRequest | null>(null);

  const folders = folderStore.useAll();
  const notes = noteStore.useAll();
  const quizzes = quizStore.useAll();
  const [importOpen, setImportOpen] = useState(false);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [toast, showToast, dismissToast] = useToast();
  /** Set when the browser refused a write (#193); stays until everything is saved. */
  const saveProblem = useSaveProblem();
  const [retryFailed, setRetryFailed] = useState(false);
  const saveStatusRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!saveProblem) setRetryFailed(false);
  }, [saveProblem]);
  const exportUnsavedBackup = () => {
    // Loaded on demand: the first screen should not carry the backup builder.
    void import('./backup').then(({ buildFullBackup }) => {
      const day = new Date().toISOString().slice(0, 10);
      const ok = downloadTextFile(`blanklearn-backup-${day}.json`, buildFullBackup(new Date(), undefined, unsavedEntries()));
      showToast({ text: ok ? 'Backup downloaded.' : 'The browser blocked the download.' });
    });
  };
  const retrySaving = () => {
    if (!retryUnsaved()) {
      setRetryFailed(true);
      return;
    }
    // The banner goes; keep focus where it stood.
    saveStatusRef.current?.focus();
    showToast({ text: 'Saved.' });
  };

  const sessionRef = useRef<LibrarySessionApi | null>(null);
  const navRef = useRef<{ openRoute: (route: Route) => void; setView: (view: View) => void } | null>(null);
  const { recent, recentRef, updateRecent, pickUpHidden, setPickUpHidden, moveSets, saveSet, saveCards, importGroups, importSet, addCardsToSet, restoreBackup, reviewSets, clearPickUp, deleteSets, deleteAllSets, mergeSets, exportSets, setsById } = useLibrary({ showToast, setError, setErrorOperation, setImportOpen, sessionRef, navRef });
  const session = useExerciseSession({ updateRecent, recentRef, initialOpen, initialRoute, initialRecentList, navRef, setError, setErrorOperation });
  const { activeSetId, setActiveSetId, source, setSource, difficulty, setDifficulty, exercise, generationInput, answers, setAnswers, answersBySet, setAnswersBySet, setGrade, setRetryIds, grade, retryIds, busy, setBusy, editingSource, setEditingSource, notice, setNotice, exportStatus, setExportStatus, showRestored, draft, setDraft, mode, setMode, editingBlanks, setEditingBlanks, blankUndo, setBlankUndo, blankText, setBlankText, blankMessage, setBlankMessage, study, studyRef, internals, scoreRef, sessionApi, handleAnswerChange, handleEnterNext, invalidateInFlight, resetExercise, handleGenerate, startQuiz, regenerateOpenSet, handleNotesFile } = session;
  const { gradeByBlankId, expectedByBlankId, blanks, answeredCount, words, feedbackEdited } = session.derived;
  const { handleGrade, retryFailedOperation, handleRetryIncorrect, handleRetryAll, handleCopyAnki, handleDownloadAnki, applyOverrides, blankPhrase, changeLevel } = useGrading({ exercise, generationInput, answers, grade, errorOperation, busy, expectedByBlankId, source, setBusy, setGrade, setAnswers, setRetryIds, setExportStatus, setNotice, setAnswersBySet, setSource, setDifficulty, setBlankText, setBlankMessage, setBlankUndo, setError, setErrorOperation, updateRecent, invalidateInFlight, handleGenerate, startQuiz, latestOpenSource: internals.latestOpenSource, refs: internals });

  // --- API health (non-blocking indicator) -------------------------------
  // Probed once on load, again whenever connectivity returns, and slowly
  // while the server looks down (it may just have started after the page):
  // the banner must track the connection, not the first probe's luck. The
  // offline worker answers generation and grading without the network, so
  // "offline" here only means network-dependent features are unavailable.

  const apiOnline = useApiOnline();

  // --- AI (bring your own key; optional) ---------------------------------------
  const askRequestId = useRef(0);
  /** Open Ask AI with a question ready to edit and send, a set's notes and any context shown as chips. */
  const askAi = useCallback((text: string, setId: string | null, context?: AskContext) => {
    askRequestId.current += 1;
    setAskRequest({ id: askRequestId.current, text, setId, context });
    setAskOpen(true);
  }, []);
  const hasAi = enabledConnections(settings.ai).length > 0;

  // ⌘J or ⌘. (Ctrl on Windows and Linux) opens and closes Ask AI from any screen; ⌘K the palette.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Ctrl+K and Ctrl+J convert text in some IMEs; leave them to it while composing.
      if (event.isComposing) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      const key = event.key.toLowerCase();
      if (key === 'j' || key === '.') {
        event.preventDefault();
        setAskOpen((open) => !open);
      } else if (key === 'k') {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // --- review across sets (PRD-3) ---------------------------------------------
  const day = useTodayNumber();
  const quizDue = quizzesDueCount(quizzes, day);
  const totalDue = reviewSets.reduce((n, set) => n + dueCount(loadProgress(set.id), day), 0) + quizDue;

  // --- navigation -------------------------------------------------------------
  const openSetId = generationInput ? activeSetId : null;
    const initialSetId = initialOpen.setId;
const quizTitle = generationInput ? titleFromMarkdown(generationInput.sourceMarkdown) : 'Current set';
  const modeLabel = labelForMode(mode);
  const { view, setView, itemId, settingsSection, createFrom, reviewReturn, goTo, openRoute, openSettings, openCreate, openSet, openFolder, newNote, newFolder, newSet, makeSetFromNote, saveMade, openReview, closeReview, openMode, replaceRoute, buildCommands } = useNavigation({ recent, recentRef, folders, notes, quizzes, mode, setMode, setEditingBlanks, openSetId, pickUpHidden, setPickUpHidden, startQuiz, moveSets, saveCards, showToast, setImportOpen, setAskOpen, setNotice, invalidateInFlight, setBusy, studyRef, initialRoute, initialSetId, initialHasExercise: Boolean(initialOpen.session?.exercise), paletteOpen, askOpen, totalDue, quizTitle, modeLabel, theme, toggleTheme, appearance, setAppearance });
  const reviewOpen = view === 'review';

  const openSetIdRef = useRef(openSetId);
  openSetIdRef.current = openSetId;
  const goalRef = useRef(settings.dailyGoal);
  goalRef.current = settings.dailyGoal;
  // A reply can run for a while: its tools always call the latest app functions, which see sets made since it started.
  const latest = useRef({ saveSet, saveCards, moveSets, addCardsToSet, goTo, deleteSets, showToast });
  latest.current = { saveSet, saveCards, moveSets, addCardsToSet, goTo, deleteSets, showToast };
  const assistantTools = useMemo<AppTools>(() => {
    const exists = (id: string) => recentRef.current.some((s) => s.id === id);
    return {
      ...libraryTools,
      sets: () => recentRef.current,
      progress: loadProgress,
      cards: async (set, progress) => (await fetchCards({ sourceMarkdown: set.sourceMarkdown, edits: progress.edits })).cards,
      today,
      dailyGoal: () => goalRef.current,
      moveSet: (id, folderId) => {
        if (!exists(id)) return false;
        latest.current.moveSets([id], folderId);
        return true;
      },
      createSet: async (cards, title, folderId) => {
        const markdown = notesFromCards(title || 'Imported cards', cards);
        const created = !recentRef.current.some((item) => item.sourceMarkdown === markdown);
        const setId = await latest.current.saveCards(cards, title, folderId);
        if (!setId) throw new Error('The set could not be made. The learner sees why on screen.');
        return { setId, created };
      },
      addCards: async (setId, cards) => {
        const result = await latest.current.addCardsToSet(setId, cards);
        if (!result) throw new Error(`No saved set has the id ${setId}.`);
        return result;
      },
      createNotesSet: async (markdown, folderId) => {
        const created = !recentRef.current.some((item) => item.sourceMarkdown === markdown);
        const setId = await latest.current.saveSet(markdown, folderId);
        if (!setId) throw new Error('Those notes could not be turned into a set. The learner sees why on screen.');
        return { setId, created };
      },
      undoCreate: (setId, sourceMarkdown) => {
        const saved = recentRef.current.find((set) => set.id === setId);
        if (!saved || saved.sourceMarkdown !== sourceMarkdown || loadProgress(setId).attempts.length) return false;
        if (openSetIdRef.current === setId) latest.current.goTo('library');
        latest.current.deleteSets([setId]);
        return true;
      },
      undoAdd: (setId, before, after) => {
        if (!exists(setId) || JSON.stringify(loadProgress(setId).edits) !== JSON.stringify(after)) return false;
        updateStoredProgress(setId, (p) => ({ ...p, edits: before }));
        if (openSetIdRef.current === setId) studyRef.current.reload();
        latest.current.showToast({ text: 'Took the added cards back out.' });
        return true;
      },
      applyRecent: updateRecent
    };
  }, []);

  /** Cards from AI, added to a set, which then opens in flashcards. */
  const addCardsAndStudy = (setId: string, cards: CardPair[]) => {
    void addCardsToSet(setId, cards).then(() => openRoute({ view: 'set', setId, mode: 'flashcards' }));
  };

  sessionRef.current = sessionApi;
  navRef.current = { openRoute, setView };

  // --- render ---------------------------------------------------------------
  const hasExercise = Boolean(exercise);
  const isGenerating = busy === 'generating';
  const isGrading = busy === 'grading';
  const answeredPct = blanks.length ? (answeredCount / blanks.length) * 100 : 0;

  const showSet = view === 'set' && hasExercise;
  const showHome = view === 'home' || (view === 'set' && !hasExercise && !isGenerating);
  // Blank edits are shown as blanks, and a block without blanks needs no note: both are noise
  // here. The rest are shown once each, however many blocks raised them.
  const visibleWarnings = (exercise?.warnings ?? []).filter(
    (w, i, all) =>
      w.code !== 'MANUAL_OVERRIDE_APPLIED' &&
      w.code !== 'NO_CANDIDATES_IN_BLOCK' &&
      all.findIndex((other) => other.message === w.message) === i
  );
  const cardCount = study.cards?.length ?? null;
  const masteredCount = study.cards ? study.cards.filter((c) => study.progress.mastery[c.id] === 3).length : 0;
  const setWords = wordCount(generationInput?.sourceMarkdown ?? '');
  const setMeta = [
    `${setWords} ${setWords === 1 ? 'word' : 'words'}`,
    cardCount === null ? null : `${cardCount} ${cardCount === 1 ? 'card' : 'cards'}`,
    cardCount ? `${masteredCount} mastered` : null,
    study.progress.testBest === null ? null : `test best ${study.progress.testBest}%`,
    study.progress.matchBest === null ? null : `match best ${formatTenths(study.progress.matchBest)}`
  ]
    .filter(Boolean)
    .join(' · ');
  const editor = (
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
        value={source}
        onChange={(event) => {
          const capped = capTextGrowth(event.target.value, source, MAX_SOURCE_CHARS);
          setSource(capped);
          if (capped !== event.target.value) setNotice(PASTE_CUT_NOTICE);
          else if (notice) setNotice(null);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void regenerateOpenSet();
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
          <button type="button" className="btn btn-primary" onClick={() => void regenerateOpenSet()} disabled={isGenerating}>
            Save notes
          </button>
        )}
      </footer>
    </section>
  );

  // Only a set sits below the top level, so only a set gets a trail (library › set › mode).
  const openSaved = recent.find((item) => item.id === openSetId);
  const openExam = openSaved ? examSettingsForSet(openSaved, folders) : undefined;
  const changeOpenExam = (change: { examDate?: string | null; examCapacity?: number | null }) => {
    if (!openSaved) return;
    updateRecent((list) =>
      list.map((row) => {
        if (row.id !== openSaved.id) return row;
        const next = { ...row };
        if (change.examDate === null) delete next.examDate;
        else {
          const examDate = validExamDate(change.examDate);
          if (examDate) next.examDate = examDate;
        }
        if (change.examCapacity === null) delete next.examCapacity;
        else {
          const examCapacity = validExamCapacity(change.examCapacity);
          if (examCapacity) next.examCapacity = examCapacity;
        }
        return next;
      })
    );
  };
  const crumbs: Array<{ label: string; onClick?: () => void }> = showSet
    ? [
        { label: 'Library', onClick: () => goTo('library') },
        ...folderPath(folders, openSaved?.folderId ?? null).map((f) => ({ label: f.name, onClick: () => openFolder(f.id) })),
        ...(mode === 'overview'
          ? [{ label: quizTitle }]
          : [{ label: quizTitle, onClick: () => openMode('overview') }, { label: modeLabel }])
      ]
    : [];
  const homeActive = view === 'home' || (view === 'set' && !hasExercise);
  const reviewExitLabel =
    reviewReturn === 'set' && openSetId
      ? `Back to ${quizTitle}`
      : reviewReturn === 'create' || reviewReturn === 'ask'
        ? `Back to ${reviewReturn === 'ask' ? 'Ask AI' : 'Make with AI'}`
        : `Back to ${reviewReturn === 'set' ? 'home' : reviewReturn}`;
  // Only the first screen's summary line needs this, so skip the storage reads elsewhere.
  const activity =
    showHome && recent.length > 0 ? summarizeActivity(recent.flatMap((item) => loadProgress(item.id).attempts), day) : null;
  const commands = buildCommands(paletteOpen);

  // Icons only below 1440px unless the learner chose otherwise, and always in the phone top bar.
  // Labels stay as accessible names and tooltips.
  const iconRail = phoneScreen || settings.nav === 'icons' || (settings.nav === 'auto' && !wideScreen);
  const navButton = (
    target: View,
    icon: IconName,
    label: ReactNode,
    tip: string,
    extra: ReactNode = null,
    active = view === target,
    onClick = () => goTo(target)
  ) => (
    <button
      type="button"
      className={`nav-item${active ? ' is-active' : ''}`}
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
      title={iconRail ? tip : undefined}
    >
      <NavIcon name={icon} />
      <span className="nav-label">{label}</span>
      {extra}
    </button>
  );

  const assistantProps = {
    sets: recent,
    contextSetId: showSet ? openSetId : null,
    ai: settings.ai,
    onAiChange: (ai: SettingsValue['ai']) => updateSettings({ ...settings, ai }),
    onManage: () => {
      setAskOpen(false);
      openSettings('ai');
    },
    onPrivacy: () => {
      setAskOpen(false);
      openSettings('about');
    },
    onCreate: () => openCreate({ setId: showSet ? openSetId : null }),
    onCreateSet: (cards: CardPair[], title: string) =>
      void saveCards(cards, title).then((id) => {
        if (id) showToast({ text: `Saved ${cards.length} cards to your library.` });
      }),
    onAddCards: (setId: string, cards: CardPair[]) => void addCardsToSet(setId, cards),
    onSaveNote: (markdown: string) => {
      const note = createNote({ body: markdown });
      showToast({ text: `Saved ${noteTitle(note)} to your notes.`, undo: () => noteStore.remove(note.id) });
    },
    onSaveQuiz: (made: { title: string; questions: QuizQuestion[] }) => {
      const quiz = createQuiz(made);
      if (quiz) showToast({ text: `Saved ${quiz.title}.`, undo: () => quizStore.remove(quiz.id) });
    },
    tools: assistantTools,
    confirmSaves: settings.confirmSaves,
    request: askRequest
  };

  return (
    <div className="frame">
      <a
        className="skip-link"
        href="#document-panel"
        onClick={(event) => {
          // The hash is the router's, so follow the link in code instead of
          // writing #document-panel into it (which reads as the home route).
          event.preventDefault();
          document.getElementById('document-panel')?.focus();
        }}
      >
        Skip to content
      </a>
      <div className={`stage${railOpen ? '' : ' is-rail-closed'}${iconRail ? ' is-icon-rail' : ''}${askOpen && view !== 'ask' ? ' has-dock' : ''}`}>
        {/* ── Rail: brand and navigation only ─────────────────────────── */}
        <aside className="rail" id="rail" aria-label="Navigation" hidden={!railOpen}>
          <div className="rail-top">
            <div className="wordmark">
              <svg className="wordmark-logo" viewBox="0 0 32 32" width="28" height="28" aria-hidden="true" focusable="false">
                <rect width="32" height="32" rx="6" fill="#546bf3" />
                <g fill="none" stroke="#fff" strokeLinecap="round">
                  <path d="M8.5 10h15M8.5 22h10M8.5 16h2.5" strokeWidth="2.6" />
                  <rect x="14.5" y="13" width="9" height="6" rx="1.5" strokeWidth="1.8" />
                </g>
              </svg>
              <h1 className="wordmark-name">
                <span>Blank</span>
                <span>Learn</span>
              </h1>
              <button
                type="button"
                ref={closeRailButton}
                className="rail-toggle"
                onClick={() => setRailOpen(false)}
                aria-label="Close sidebar"
                aria-controls="rail"
                aria-expanded="true"
                title="Close sidebar"
              >
                <span aria-hidden="true">«</span>
              </button>
            </div>
            <NewMenu onNote={() => newNote(view === 'folder' ? itemId : null)} onSet={newSet} onAi={() => openCreate({ folderId: view === 'folder' ? itemId : null })} onFolder={(name) => newFolder(name, view === 'folder' ? itemId : null)} />
            <button
              type="button"
              className="rail-search"
              onClick={() => setPaletteOpen(true)}
              aria-haspopup="dialog"
              title={`Go to (${MOD_KEY}K)`}
            >
              <NavIcon name="search" />
              <span className="nav-label">Go to…</span>
              <span className="meta nav-kbd" aria-hidden="true">
                {MOD_KEY}K
              </span>
            </button>
          </div>

          <nav className="rail-nav" aria-label="Main">
            {navButton('home', 'home', 'Home', 'Home', null, homeActive)}
            {navButton(
              'library',
              'library',
              'Library',
              'Library',
              recent.length + notes.length + quizzes.length > 0 && <span className="meta nav-count">{recent.length + notes.length + quizzes.length}</span>,
              view === 'library' || view === 'note' || view === 'quiz' || (view === 'folder' && (iconRail || folders.find((f) => f.id === itemId)?.parentId !== null))
            )}
            {!iconRail &&
              childFolders(folders, null).map((f) => (
                <button key={f.id} type="button" className={`nav-item nav-folder c-${f.color}${view === 'folder' && itemId === f.id ? ' is-active' : ''}`} onClick={() => openFolder(f.id)} aria-current={view === 'folder' && itemId === f.id ? 'page' : undefined}>
                  <span className="nav-folder-dot" aria-hidden="true" />
                  <span className="nav-label">{f.name}</span>
                </button>
              ))}
            {navButton('ask', 'ask', 'Ask AI', 'Ask AI')}
            {navButton('create', 'create', 'Make with AI', 'Make with AI', null, view === 'create', () => openCreate())}
            {navButton(
              'review',
              'review',
              'Review',
              totalDue > 0 ? `Review (${totalDue} due)` : 'Review',
              totalDue > 0 && (
                <span className="meta nav-due">
                  {totalDue}
                  <span className="nav-due-word"> due</span>
                </span>
              ),
              reviewOpen,
              openReview
            )}
            {navButton('dashboard', 'dashboard', 'Progress', 'Progress')}
            {generationInput && (
              <>
                <p className="rail-label" aria-hidden="true">
                  Studying
                </p>
                <button
                  type="button"
                  className={`nav-item nav-item-set${showSet ? ' is-active' : ''}`}
                  aria-current={showSet ? 'page' : undefined}
                  // Already in the set: back to its home. Elsewhere: back where the learner was in it.
                  onClick={() => (showSet ? openMode('overview') : goTo('set'))}
                  title={iconRail ? quizTitle : undefined}
                >
                  <NavIcon name="set" />
                  <span className="nav-label nav-item-title">{quizTitle}</span>
                  {blanks.length > 0 && (
                    <span className="meta nav-count">
                      {answeredCount}/{blanks.length}
                    </span>
                  )}
                </button>
              </>
            )}
          </nav>

          <div className="rail-foot">
            {apiOnline === false && (
              <p className="api-status is-offline" role="status" title="Offline: studying still works locally; AI features need a connection">
                <span className="api-dot" aria-hidden="true" />
                <span className="api-text">Offline: studying still works locally; AI features need a connection</span>
              </p>
            )}
            <FocusTimer />
            <div className="rail-foot-row">
            <button
              type="button"
              className={`nav-item nav-item-foot${view === 'settings' ? ' is-active' : ''}`}
              aria-current={view === 'settings' ? 'page' : undefined}
              onClick={() => openSettings('general')}
              title="Settings"
            >
              <NavIcon name="settings" />
              <span className="nav-label">Settings</span>
            </button>
            <button
              type="button"
              className="theme-toggle"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              title={theme === 'dark' ? 'Light theme' : 'Dark theme'}
            >
              <NavIcon name={theme === 'dark' ? 'sun' : 'moon'} />
            </button>
            </div>
          </div>
        </aside>

        {/* ── Main: one centred column ─────────────────────────────────── */}
        <main className={view === 'ask' ? 'main is-chat' : 'main'} id="document-panel" tabIndex={-1}>
          {!railOpen && <h1 className="sr-only">BlankLearn</h1>}
          <div className="crumb-row">
            {!railOpen && (
              <button
                type="button"
                ref={openRailButton}
                className="rail-toggle"
                onClick={() => setRailOpen(true)}
                aria-label="Open sidebar"
                aria-controls="rail"
                aria-expanded="false"
                title="Open sidebar"
              >
                <span aria-hidden="true">»</span>
              </button>
            )}
            {crumbs.length > 0 && (
              <nav className="crumb" aria-label="Breadcrumb">
                <ol>
                  {crumbs.map((c, i) => (
                    <li key={`${i}-${c.label}`}>
                      {c.onClick ? (
                        <button type="button" className="crumb-link" onClick={c.onClick}>
                          {c.label}
                        </button>
                      ) : (
                        <span aria-current={i === crumbs.length - 1 ? 'page' : undefined}>{c.label}</span>
                      )}
                    </li>
                  ))}
                </ol>
              </nav>
            )}
          </div>

          <div ref={saveStatusRef} className="save-status" tabIndex={-1}>
            {saveProblem && (
              <div className="alert alert-error" role="alert">
                <div>
                  <strong>Not saved:</strong>{' '}
                  {saveProblem === 'quota' ? 'browser storage is full.' : 'the browser blocked storage.'}
                  {retryFailed && <span> Still not saved.</span>}
                </div>
                <div className="alert-actions">
                  <button type="button" className="btn btn-paper" onClick={exportUnsavedBackup}>
                    Export backup
                  </button>
                  <button type="button" className="btn btn-outline" onClick={() => goTo('library')}>
                    Manage Library
                  </button>
                  <button type="button" className="btn btn-outline" onClick={retrySaving}>
                    Retry
                  </button>
                </div>
              </div>
            )}
          </div>

          {error && (
            <div className="alert alert-error" role="alert">
              <div>
                <strong>Something went wrong.</strong>
                <span> {error}</span>
              </div>
              <div className="alert-actions">
                {errorOperation !== 'upload' && (
                  <button
                    type="button"
                    className="btn btn-paper"
                    onClick={() => void retryFailedOperation()}
                    disabled={busy !== null}
                  >
                    Try again
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-outline"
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
              <span>{notice}</span>
              {showRestored && notice.startsWith('Restored') && (
                <button type="button" className="notice-dismiss" onClick={() => setNotice(null)} aria-label="Dismiss restored message">
                  ×
                </button>
              )}
            </p>
          )}

          <ChunkBoundary>
            <Suspense
              fallback={
                <section className="page-skeleton is-loading" aria-busy="true" aria-label="Loading">
                <div className="skeleton skeleton-title" />
                <div className="skeleton" />
                <div className="skeleton" />
                <div className="skeleton short" />
              </section>
            }
          >
            {(view === 'library' || view === 'folder') && (
              <LibraryPage
                folderId={view === 'folder' ? itemId : null}
                sets={recent}
                openSetId={openSetId}
                day={day}
                onOpenFolder={openFolder}
                onFolderGone={() => {
                  replaceRoute.current = true;
                  goTo('library');
                }}
                onOpenSet={openSet}
                onOpenMode={(id, next) => openRoute({ view: 'set', setId: id, mode: next })}
                onOpenNote={(id) => goTo('note', id)}
                onOpenQuiz={(id) => goTo('quiz', id)}
                onNewNote={(folderId) => newNote(folderId)}
                onNewSet={newSet}
                onMakeWithAi={(folderId) => openCreate({ folderId })}
                onReview={openReview}
                onTrySample={() => void startQuiz(SAMPLE_MARKDOWN, DEFAULT_DIFFICULTY)}
                onMoveSets={moveSets}
                onDeleteSets={deleteSets}
                onMergeSets={(ids) => void mergeSets(setsById(ids))}
                onExportSets={(ids) => exportSets(setsById(ids))}
                onImportSet={(cards, title, folderId) => void importSet(cards, title, folderId)}
                onImportGroups={(groups, folderId) => void importGroups(groups, folderId)}
                onRestoreSet={restoreBackup}
                importOpen={importOpen}
                onImportOpen={setImportOpen}
                showToast={showToast}
              />
            )}

            {reviewOpen && (
              <section className="review-page" aria-labelledby="review-heading">
                <h2 id="review-heading" className="page-title">
                  Review
                </h2>
                <p className="meta set-meta">Due cards from every set, typed from memory, and due quiz questions.</p>
                <Review
                  sets={reviewSets}
                  quizzes={quizzes}
                  onExit={closeReview}
                  exitLabel={reviewExitLabel}
                  onAsk={hasAi ? (text, context) => askAi(text, null, context) : undefined}
                  onOpenQuiz={(quizId) => openRoute({ view: 'quiz', quizId })}
                  onOpenSet={(set) => {
                    const saved = recent.find((item) => item.id === set.id);
                    void startQuiz(set.sourceMarkdown, saved?.difficulty ?? difficulty, saved?.overrides, 'flashcards');
                  }}
                />
              </section>
            )}

            {view === 'notfound' && (
              <section className="notfound-page" aria-label="Page not found">
                <EmptyState
                  icon="search"
                  title="Page not found"
                  actions={
                    <button type="button" className="btn btn-primary" onClick={() => goTo('home')}>
                      Go to Home
                    </button>
                  }
                >
                  There's nothing at this address. The link may be mistyped, or from an older version of BlankLearn.
                </EmptyState>
              </section>
            )}

            {view === 'dashboard' && (
              <Dashboard
                sets={recent}
                day={day}
                dailyGoal={settings.dailyGoal}
                quizDue={quizDue}
                onOpenSet={(id) => openRoute({ view: 'set', setId: id, mode: 'overview' })}
                onOpenMode={(id, next) => openRoute({ view: 'set', setId: id, mode: next })}
                onReview={openReview}
                onNewSet={() => goTo('home')}
                onSettings={() => openSettings('study')}
              />
            )}

            {view === 'create' && (
              <Create
                key={`${createFrom.setId ?? ''}/${createFrom.noteId ?? ''}/${createFrom.folderId ?? ''}`}
                sets={recent}
                startSetId={createFrom.setId ?? null}
                startNoteId={createFrom.noteId ?? null}
                startFolderId={createFrom.folderId ?? null}
                ai={settings.ai}
                onAiChange={(ai) => updateSettings({ ...settings, ai })}
                onManage={() => openSettings('ai')}
                onPrivacy={() => openSettings('about')}
                onSave={saveMade}
                onAddCards={addCardsAndStudy}
              />
            )}

            {view === 'ask' && <Assistant key="page" {...assistantProps} layout="page" onClose={() => goTo('home')} />}

            {view === 'note' && itemId && (
              <NotePage
                key={itemId}
                noteId={itemId}
                sets={recent}
                onBack={() => openFolder(notes.find((n) => n.id === itemId)?.folderId ?? null)}
                onMakeSet={(note) => void makeSetFromNote(note)}
                onOpenSet={openSet}
                onAsk={(note) => {
                  askAi('Explain this note simply and point out what matters most.', null, { label: `Note: ${noteTitle(note)}`, text: noteMarkdown(note).slice(0, 20_000) });
                }}
                onMakeWithAi={(note) => openCreate({ noteId: note.id, folderId: note.folderId })}
                onDeleted={(note) => {
                  openFolder(note.folderId);
                  showToast({ text: `Deleted ${noteTitle(note)}.`, undo: () => noteStore.put(note) });
                }}
              />
            )}

            {view === 'quiz' && itemId && (
              <QuizPage
                key={itemId}
                quizId={itemId}
                onBack={() => openFolder(quizzes.find((q) => q.id === itemId)?.folderId ?? null)}
                onDeleted={(quiz) => {
                  openFolder(quiz.folderId);
                  showToast({ text: `Deleted ${quiz.title}.`, undo: () => quizStore.put(quiz) });
                }}
                onAsk={hasAi ? (text, context) => askAi(text, null, context) : undefined}
                showToast={showToast}
              />
            )}

            {view === 'settings' && (
              <Settings
                section={settingsSection}
                onSection={openSettings}
                settings={settings}
                onChange={updateSettings}
                setCount={recent.length}
                onDeleteAllSets={deleteAllSets}
                appearance={appearance}
                onAppearance={setAppearance}
                // Storage now holds the restored (or no) data; start over from it.
                onDataReplaced={() => window.location.reload()}
              />
            )}
            </Suspense>
          </ChunkBoundary>

          {showHome && (
            <Home
              sets={recent}
              openSetId={openSetId}
              hidden={pickUpHidden}
              draft={draft}
              onDraft={(text) => {
                const capped = capTextGrowth(text, draft, MAX_SOURCE_CHARS);
                setDraft(capped);
                if (capped !== text) setNotice(PASTE_CUT_NOTICE);
                else if (notice) setNotice(null);
                if (!capped) {
                  setError(null);
                  setErrorOperation(null);
                }
              }}
              busy={isGenerating}
              modKey={MOD_KEY}
              touch={COARSE_POINTER}
              welcome={
                !settings.welcomeDismissed && recent.length === 0 ? (
                  <p className="welcome-note" role="note">
                    <span>
                      <PrivacyNote kind="data" lead="Free and open source, no account." onDetails={() => openSettings('about')} />
                    </span>
                    <button type="button" className="btn btn-link" onClick={() => updateSettings({ ...settings, welcomeDismissed: true })}>
                      Got it
                    </button>
                  </p>
                ) : null
              }
              status={
                recent.length > 0 ? (
                  <p className="today-strip">
                    <span>
                      {totalDue} due · {activity?.streak ?? 0}-day streak · {activity?.todayAnswers ?? 0}/{settings.dailyGoal} today
                    </span>
                    {totalDue > 0 && (
                      <button type="button" className="btn btn-link is-strong" onClick={openReview}>
                        Review now
                      </button>
                    )}
                  </p>
                ) : null
              }
              onFile={(file) => void handleNotesFile(file)}
              onMakeSet={(folderId) => {
                const text = draft;
                const setId = idForSource(recentRef.current, text);
                void startQuiz(text, DEFAULT_DIFFICULTY, undefined, 'overview', setId).then((ok) => {
                  if (ok && folderId) moveSets([setId], folderId);
                });
              }}
              onSaveNote={(folderId) => {
                newNote(folderId, draft);
                setDraft('');
              }}
              onNewNote={() => newNote()}
              onMakeWithAi={() => openCreate()}
              onAsk={() => goTo('ask')}
              onImport={() => {
                goTo('library');
                setImportOpen(true);
              }}
              onOpenSet={openSet}
              onOpenNote={(id) => goTo('note', id)}
              onOpenQuiz={(id) => goTo('quiz', id)}
              onOpenFolder={openFolder}
              onLibrary={() => goTo('library')}
              onClearRecent={clearPickUp}
              onSample={() => void startQuiz(SAMPLE_MARKDOWN, DEFAULT_DIFFICULTY)}
            />
          )}

          {view === 'set' && isGenerating && !hasExercise && (
            <section className="card sheet is-loading" aria-busy="true" aria-labelledby="loading-heading">
              <h2 id="loading-heading" className="sr-only">
                Generating blanks
              </h2>
              <div className="skeleton skeleton-title" />
              <div className="skeleton" />
              <div className="skeleton" />
              <div className="skeleton short" />
            </section>
          )}

          {showSet && exercise && generationInput && (
            <>
              {mode === 'overview' ? (
                <header className="set-head">
                  <h2 id="exercise-heading" className="page-title">
                    {quizTitle}
                  </h2>
                  <p className="meta set-meta">
                    {cardCount ? <ProgressRing value={masteredCount} max={cardCount} /> : null}
                    {setMeta}
                  </p>
                </header>
              ) : (
                <header className={`set-head mode-head ${MODE_COLOR[mode]}`}>
                  <button type="button" className="btn btn-link mode-back" aria-label={`Back to ${quizTitle}`} onClick={() => openMode('overview')}>
                    <span aria-hidden="true">←</span> {quizTitle}
                  </button>
                  <h2 id="exercise-heading" className="page-title mode-title">
                    {modeLabel}
                  </h2>
                </header>
              )}

              {mode === 'overview' && (
                <>
                  <div className="page-tools set-tools">
                    <button
                      type="button"
                      className="btn btn-link"
                      onClick={() => setEditingSource((open) => !open)}
                      aria-expanded={editingSource}
                      aria-controls="feedback-editor-panel"
                    >
                      {editingSource ? 'Hide notes' : 'Edit notes'}
                    </button>
                    {openSaved && <FolderPicker value={openSaved.folderId ?? null} onChange={(id) => moveSets([openSaved.id], id)} label="Folder" />}
                    {hasAi && (
                      <>
                        <button type="button" className="btn btn-link" onClick={() => openCreate({ setId: openSetId, folderId: openSaved?.folderId ?? null })}>
                          Make more with AI
                        </button>
                        <button
                          type="button"
                          className="btn btn-link"
                          onClick={() => askAi('Explain the main ideas of these notes simply, then tell me which flashcards mode or test to try first and link to it.', openSetId)}
                        >
                          Ask AI
                        </button>
                      </>
                    )}
                  </div>
                  {editingSource && editor}
                  <ModeGrid
                    study={study}
                    blanks={{
                      answered: answeredCount,
                      total: blanks.length,
                      score: grade ? `last check ${grade.score.correct} of ${grade.score.total}` : null
                    }}
                    onOpen={openMode}
                    onReview={openReview}
                    exam={openExam}
                    onExamChange={openSaved ? changeOpenExam : undefined}
                  />
                  <SetCardList
                    key={study.setId}
                    title={quizTitle}
                    difficulty={generationInput.difficulty}
                    study={study}
                    overrides={generationInput.overrides}
                    exam={openExam}
                  />
                </>
              )}

              {mode === 'blanks' && (
                <div className="page-tools set-tools">
                  <button
                    type="button"
                    className="btn btn-link"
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
                  <BlankLevel difficulty={generationInput.difficulty} disabled={isGenerating} onChange={(level) => void changeLevel(level)} />
                  {blanks.length > 0 && (
                    <span className="meta set-count" aria-live="polite">
                      {answeredCount} of {blanks.length} answered
                    </span>
                  )}
                </div>
              )}
              {mode === 'blanks' && blanks.length > 0 && (
                <div
                  className="meter blanks-meter"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={blanks.length}
                  aria-valuenow={answeredCount}
                  aria-label={`${answeredCount} of ${blanks.length} blanks answered`}
                >
                  <div className="meter-fill" style={{ width: `${answeredPct}%` }} />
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
                  ai={settings.ai}
                  onOpenMode={openMode}
                />
              )}

              {mode === 'blanks' && (
              <>
              {grade && (
                <ScorePanel
                  ref={scoreRef}
                  grade={grade}
                  retryingCount={retryIds.length}
                  onRetryIncorrect={handleRetryIncorrect}
                />
              )}

              {editingBlanks && (
                <section id="blank-editor" className="card sheet blank-editor" aria-labelledby="blank-editor-heading">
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

              <section className="card sheet" aria-label="Cloze document">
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
                    <Suspense fallback={<div className="card sheet is-loading" aria-busy="true" aria-label="Loading blanks" />}>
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

                {blanks.length > 0 && (
                  <footer className="card-foot sheet-foot">
                    <div className="btn-row">
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => void handleGrade()}
                        disabled={isGrading || isGenerating}
                      >
                        {isGrading ? 'Checking…' : grade ? 'Check again' : 'Check answers'}
                      </button>
                      <button type="button" className="btn btn-link" onClick={handleRetryAll}>
                        Reset answers
                      </button>
                      <button type="button" className="btn btn-link" onClick={() => void handleCopyAnki()}>
                        Copy Anki cloze
                      </button>
                      <button type="button" className="btn btn-link" onClick={handleDownloadAnki}>
                        Download .txt
                      </button>
                    </div>
                    {exportStatus ? (
                      <p className="meta export-status" role="status">
                        {exportStatus}
                      </p>
                    ) : (
                      !grade && (
                        <p className="meta">
                          <kbd>Enter</kbd> moves to the next blank
                        </p>
                      )
                    )}
                  </footer>
                )}
              </section>
              </>
              )}
            </>
          )}
        </main>
        <Toast toast={toast} onDismiss={dismissToast} />
        {paletteOpen && (
          <ChunkBoundary compact>
            <Suspense fallback={null}>
              <CommandPalette commands={commands} onClose={() => setPaletteOpen(false)} />
            </Suspense>
          </ChunkBoundary>
        )}
        {askOpen && view !== 'ask' && (
          <ChunkBoundary compact>
            <Suspense fallback={null}>
              <div id="assistant" className="assistant-dock">
                <Assistant key="dock" {...assistantProps} onClose={() => setAskOpen(false)} onExpand={() => goTo('ask')} />
              </div>
            </Suspense>
          </ChunkBoundary>
        )}
      </div>
    </div>
  );
}
