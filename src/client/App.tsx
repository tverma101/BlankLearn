import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import GoogleSignIn from './components/GoogleSignIn';
import Home from './components/Home';
import Logo from './components/Logo';
import EmptyState from './components/EmptyState';
import Toast, { useToast } from './components/Toast';
import ChunkBoundary from './components/ChunkBoundary';
import type { AskRequest } from './components/Assistant';
import type { AskLiveStatus } from './components/WorkLog';
import AskStatus from './components/AskStatus';
import { quizAttempts, summarizeActivity, type ActivitySummary } from './activity';
import { STAR_ASK_AFTER_DAYS } from './starAsk';
import { hasRoundCorners, loadSettings, saveSettings, SETTINGS_KEY, type Settings as SettingsValue } from './settings';
import { useAppBadge } from './appBadge';
import { dueCount, quizzesDueCount, summarize, today } from './progress';
import { fetchCards } from './api';
import { missedCardsContext, tutorStarter } from './ai/tutor';
import { notesFromCards } from './cardNotes';
import { folderPath, folderStore } from './folders';
import { mediaAssetsForMarkdown, mediaIdsIn, restoreMediaAssets, sweepOrphanMediaSoon } from './media';
import { noteMarkdown, notePicture, noteStore, noteTitle, olderSourceTitle, type Note } from './notes';
import { quizStore } from './quizzes';
import { deckStore } from './decks';
import { readNotesFile } from './readNotes';
import { capTextGrowth } from './capText';
import { useLibrary, type LibrarySessionApi } from './useLibrary';
import { useExerciseSession } from './useExerciseSession';
import { DROPPED_EDITS_NOTICE } from './useStudySet';
import { useGrading } from './useGrading';
import { useNavigation } from './useNavigation';
import { lazyScreen, warm } from './lazyScreen';
import { MODE_SCREENS, SET_PARTS } from './modeScreens';
import { useMark, usePageMotion, usePressMotion } from './motion';
import { useAskAi } from './useAskAi';
import { useSetExam } from './useSetExam';
import { useFileDrop } from './useFileDrop';
import type { FileDrop } from './sourceFiles';
import type { LibraryPageProps } from './components/LibraryPage';
import AppNav, { CrumbRow, StatusAlerts } from './components/AppNav';
import type { RecentItem } from './components/CommandPalette';
import { COARSE_POINTER, DEFAULT_DIFFICULTY, MOD_KEY, MAX_SOURCE_CHARS, PASTE_CUT_NOTICE, idForSource, restoredSetId, SAMPLE_ID, useApiOnline, useLook, useMediaQuery, useTheme, useTodayNumber, type View } from './appShared';

// Kept as an App export for existing callers and tests.
export { readNotesFile };
import { modeLabel as labelForMode } from './modeInfo';
import PrivacyNote from './components/PrivacyNote';
import { currentRoute, type Route } from './route';
import { MODE_COLOR } from './modeInfo';
import { loadProgress, updateStoredProgress, type Attempt } from './studyStore';
import { SAMPLE_MARKDOWN } from './sample';
import { closeOpenSet, loadSession } from './storage';
import { flushClientStorage, libraryEpochStale } from './clientStorage';
import { currentSaveProblem, retryUnsaved, unsavedEntries, useLibraryReplaced, useOversizeKind, useSaveProblem } from './saveHealth';
import { canonicalSetId, loadRecent, newSetId, titleFromMarkdown, type RecentQuiz } from './recent';
import type { SharedSet } from './share';
import './styles/app.css';

// Screens most visits never open load on demand, keeping the first screen's download small.
const Assistant = lazy(() => import('./components/Assistant'));
/** Ctrl+K's palette loads apart from the first screen, and is fetched soon after start so it opens at once. */
type ActivityInputs = readonly (readonly Attempt[])[];

/** Whether the progress attempt lists read for Home are still the same revisions. */
function sameActivityInputs(previous: ActivityInputs, next: ActivityInputs): boolean {
  if (previous.length !== next.length) return false;
  for (let i = 0; i < previous.length; i += 1) {
    const a = previous[i] as readonly Attempt[];
    const b = next[i] as readonly Attempt[];
    if (a !== b && (a.length > 0 || b.length > 0)) return false;
  }
  return true;
}

/** Navigation names for the pages Review can return to, so its exit button says where it goes. */
const VIEW_NAME: Partial<Record<View, string>> = {
  home: 'Home',
  study: 'Study',
  games: 'Study',
  notes: 'Notes',
  sets: 'Sets and quizzes',
  quizzes: 'Quizzes',
  presentations: 'Presentations',
  dashboard: 'Progress',
  ask: 'Ask AI',
  settings: 'Settings',
};

/** The pages reached from the bars. Calm mode fetches them soon after start: a page that is still loading shows
 * grey bars for at least 0.3 s (React holds a fallback that long), which reads as a flash. */
const PAGES = {
  dashboard: () => import('./components/Dashboard'),
  library: () => import('./components/LibraryPage'),
  note: () => import('./components/NotePage'),
  quiz: () => import('./components/QuizPage'),
  deck: () => import('./components/DeckPage'),
  review: () => import('./components/Review'),
  settings: () => import('./components/Settings'),
  study: () => import('./components/StudyHub')
};

const loadPalette = () => import('./components/CommandPalette');
const CommandPalette = lazyScreen(loadPalette);
/** The set screen also stays out of the first download and is fetched soon after start, so the first set opens at once. */
const loadSetPage = () => import('./components/SetPage');
const SetPage = lazyScreen(loadSetPage);
const Dashboard = lazyScreen(PAGES.dashboard);
const LibraryPage = lazyScreen(PAGES.library);
const NotePage = lazyScreen(PAGES.note);
const QuizPage = lazyScreen(PAGES.quiz);
const DeckPage = lazyScreen(PAGES.deck);
const SharedPage = lazy(() => import('./components/SharedPage'));
const Review = lazyScreen(PAGES.review);
const Settings = lazyScreen(PAGES.settings);
const StudyHub = lazyScreen(PAGES.study);
const AddSources = lazy(() => import('./components/AddSources'));

export default function App() {
  const [initialRoute] = useState<Route>(currentRoute);
  const [initialRecentList] = useState<RecentQuiz[]>(loadRecent);
  // An address naming another set wins over the restored session.
  const [initialOpen] = useState(() => {
    const saved = loadSession();
    if (!saved) return { session: null, setId: null as string | null, unlisted: false };
    const setId = restoredSetId(saved, initialRecentList);
    const routeSetId = initialRoute.view === 'set' ? canonicalSetId(initialRecentList, initialRoute.setId) : null;
    // The sample is a trial until it is changed: only its own address brings it back.
    const trial = setId === SAMPLE_ID && !initialRecentList.some((item) => item.id === SAMPLE_ID);
    const keep = initialRoute.view === 'set' ? setId === routeSetId : !trial;
    // A set the library no longer lists has no other way back to it than being opened here.
    const unlisted = Boolean(saved.exercise) && !trial && !initialRecentList.some((item) => item.id === setId);
    return keep ? { session: saved, setId, unlisted } : { session: closeOpenSet(saved, setId), setId: null, unlisted: false };
  });

  const [error, setError] = useState<string | null>(null);
  const [errorOperation, setErrorOperation] = useState<'generate' | 'grade' | 'upload' | null>(null);
  const { appearance, theme, setAppearance, toggle: toggleTheme } = useTheme();
  const phoneBar = useMediaQuery('(max-width: 640px)');
  const [playMenuOpen, setPlayMenuOpen] = useState(false);
  const [settings, setSettingsState] = useState<SettingsValue>(loadSettings);
  const updateSettings = useCallback((next: SettingsValue) => {
    setSettingsState(next);
    saveSettings(next);
  }, []);
  // Fetch the palette's and set screen's code once the first screen is up, so both open at once.
  useEffect(() => {
    const timer = setTimeout(() => {
      warm(loadPalette);
      warm(loadSetPage);
    }, 1500);
    return () => clearTimeout(timer);
  }, []);
  const calm = settings.calm === true;
  useMark('calm', calm);
  useMark('round', hasRoundCorners(settings));
  useLook(settings.look);
  useEffect(() => {
    if (!calm) return;
    const timer = setTimeout(() => {
      for (const load of [loadSetPage, ...Object.values(PAGES), ...Object.values(SET_PARTS), ...Object.values(MODE_SCREENS)]) warm(load);
    }, 300);
    return () => clearTimeout(timer);
  }, [calm]);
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
  /** A reply is streaming in Ask AI. Kept mounted across navigation while true, so opening a saved item never stops the reply. */
  const [askRunning, setAskRunning] = useState(false);
  /** What a running reply is doing now, for the status line shown on other pages. */
  const [askStatus, setAskStatus] = useState<AskLiveStatus | null>(null);
  /** A reply finished while the learner was on another page: its status line stays until viewed or dismissed. */
  const [askReady, setAskReady] = useState(false);
  /** Explicit close (the dock's close button, Esc, or the shortcut): also stops a running reply, as before. */
  const closeAsk = () => {
    setAskOpen(false);
    setAskRunning(false);
  };
  /** The shortcut opens the dock; with a reply running off-screen it shows that reply instead of stopping it. */
  const toggleAsk = () => {
    if (askOpen) closeAsk();
    else setAskOpen(true);
  };

  const folders = folderStore.useAll();
  const notes = noteStore.useAll();
  const quizzes = quizStore.useAll();
  const decks = deckStore.useAll();
  const [importOpen, setImportOpen] = useState(false);
  /** The Add sources dialog: which folder it saves to, and files already dropped. */
  const [adding, setAdding] = useState<{ folderId: string | null; drop?: FileDrop } | null>(null);

  const [paletteOpen, setPaletteOpen] = useState(false);
  /** The open quiz is in its question editor, which keeps the top bar. */
  const [quizEditing, setQuizEditing] = useState(false);
  const [toast, showToast, dismissToast] = useToast();
  /** Set when the browser refused a write (#193); stays until everything is saved. */
  const saveProblem = useSaveProblem();
  const oversizeKind = useOversizeKind();
  /** This tab's library was replaced in another tab (D2); writes are refused until reload. */
  const libraryReplaced = useLibraryReplaced();
  const [retryFailed, setRetryFailed] = useState(false);
  const [retryingProblem, setRetryingProblem] = useState<typeof saveProblem>(null);
  const retryInFlight = useRef(false);
  const saveStatusRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!saveProblem && !retryingProblem) setRetryFailed(false);
  }, [saveProblem, retryingProblem]);
  const exportUnsavedBackup = () => {
    // Loaded on demand: the first screen should not carry the backup builder.
    void Promise.all([import('./backup'), import('./exportAnki')]).then(([{ buildFullBackup }, { downloadTextFile }]) => {
      const day = new Date().toISOString().slice(0, 10);
      const ok = downloadTextFile(`blanklearn-backup-${day}.json`, buildFullBackup(new Date(), undefined, unsavedEntries()));
      showToast({ text: ok ? 'Backup downloaded.' : 'The browser blocked the download.' });
    });
  };
  const retrySaving = async () => {
    if (retryInFlight.current || !saveProblem) return;
    retryInFlight.current = true;
    setRetryingProblem(saveProblem);
    setRetryFailed(false);
    try {
      if (!retryUnsaved()) {
        setRetryFailed(true);
        return;
      }
      // IndexedDB writes complete after retryUnsaved returns; its failure
      // listener can put those writes back on the retry list.
      // A newer write can supersede the retried write before its queue turn.
      // Wait for the latest tail, but do not chase a continually growing queue.
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const tail = flushClientStorage();
        await tail;
        if (libraryEpochStale() || currentSaveProblem()) {
          setRetryFailed(true);
          return;
        }
        if (tail !== flushClientStorage()) continue;
        saveStatusRef.current?.focus();
        if (saveProblem !== 'oversize') showToast({ text: 'Saved.' });
        return;
      }
      showToast({ text: 'Storage is still busy. Saving could not be confirmed.' });
    } catch {
      setRetryFailed(true);
    } finally {
      retryInFlight.current = false;
      setRetryingProblem(null);
    }
  };

  const sessionRef = useRef<LibrarySessionApi | null>(null);
  const navRef = useRef<{ openRoute: (route: Route) => void; setView: (view: View) => void } | null>(null);
  const { recent, recentRef, updateRecent, pickUpHidden, setPickUpHidden, moveSets, saveSet, saveCards, importGroups, importSet, addCardsToSet, keepSample, restoreBackup, reviewSets, clearPickUp, deleteSets, deleteAllSets, mergeSets, exportSets, setsById } = useLibrary({ showToast, setError, setErrorOperation, setImportOpen, sessionRef, navRef });
  const session = useExerciseSession({ updateRecent, recentRef, initialOpen, initialRoute, initialRecentList, navRef, setError, setErrorOperation });
  const { activeSetId, setActiveSetId, source, setSource, difficulty, setDifficulty, exercise, generationInput, answers, setAnswers, answersBySet, setAnswersBySet, setGrade, setRetryIds, grade, retryIds, busy, setBusy, editingSource, setEditingSource, notice, setNotice, exportStatus, setExportStatus, draft, setDraft, mode, setMode, editingBlanks, setEditingBlanks, blankUndo, setBlankUndo, blankText, setBlankText, blankMessage, setBlankMessage, study, studyRef, internals, scoreRef, sessionApi, handleAnswerChange, handleEnterNext, invalidateInFlight, resetExercise, handleGenerate, startQuiz, regenerateOpenSet } = session;
  const { gradeByBlankId, expectedByBlankId, blanks, answeredCount, words, feedbackEdited } = session.derived;
  const { handleGrade, retryFailedOperation, handleRetryIncorrect, handleRetryAll, handleCopyAnki, handleDownloadAnki, applyOverrides, blankPhrase, changeLevel } = useGrading({ exercise, generationInput, answers, grade, errorOperation, busy, expectedByBlankId, source, setBusy, setGrade, setAnswers, setRetryIds, setExportStatus, setNotice, setAnswersBySet, setSource, setDifficulty, setBlankText, setBlankMessage, setBlankUndo, setError, setErrorOperation, updateRecent, invalidateInFlight, handleGenerate, startQuiz, latestOpenSource: internals.latestOpenSource, refs: internals });

  // --- API health (non-blocking indicator) -------------------------------
  // Probed once on load, again whenever connectivity returns, and slowly
  // while the server looks down (it may just have started after the page):
  // the banner must track the connection, not the first probe's luck. The
  // offline worker answers generation and grading without the network, so
  // "offline" here only means network-dependent features are unavailable.

  const apiOnline = useApiOnline();

  // --- review across sets (PRD-3) ---------------------------------------------
  const day = useTodayNumber();
  const quizDue = quizzesDueCount(quizzes, day);
  const countDue = () => reviewSets.reduce((n, set) => n + dueCount(loadProgress(set.id), day), 0) + quizDue;
  const totalDue = countDue();
  useAppBadge(countDue, totalDue, settings.dueBadge !== false);

  // --- navigation -------------------------------------------------------------
  const openSetId = generationInput ? activeSetId : null;
    const initialSetId = initialOpen.setId;
  const quizTitle = generationInput ? titleFromMarkdown(generationInput.sourceMarkdown) : 'Current set';
  const modeLabel = labelForMode(mode);
  const { view, setView, itemId, settingsSection, reviewReturn, goTo, openRoute, openSettings, openSet, openStudy, openFolder, openSets, newNote, newDeck, startEditingDeckId, newQuiz, startEditingQuizId, newFolder, newSet, makeSetFromNote, openNoteInMode, openMixInMode, openDeckInMode, openReview, closeReview, openMode, leaveMode, replaceRoute, buildCommands } = useNavigation({ recent, recentRef, folders, notes, quizzes, mode, setMode, setEditingBlanks, openSetId, pickUpHidden, setPickUpHidden, startQuiz, moveSets, updateRecent, saveCards, showToast, setImportOpen, setAskOpen, setNotice, invalidateInFlight, setBusy, studyRef, initialRoute, initialSetId, initialUnlisted: initialOpen.unlisted, paletteOpen, askOpen, totalDue, quizTitle, modeLabel, theme, toggleTheme, appearance, setAppearance, onAddSources: () => addSources() });
  /** Ask AI runs (or has finished) out of sight: not its page, and the learner did not open the dock. */
  const askAway = view !== 'ask' && !askOpen;
  const askAwayRef = useRef(askAway);
  askAwayRef.current = askAway;
  const askWasRunning = useRef(false);
  const onAskRunning = useCallback((running: boolean) => {
    setAskRunning(running);
    if (!running && askWasRunning.current && askAwayRef.current) setAskReady(true);
    askWasRunning.current = running;
  }, []);
  useEffect(() => {
    if (!askAway) setAskReady(false);
  }, [askAway]);
  // The dock opened over a chat already running out of sight: move focus into it, as a fresh dock does.
  useEffect(() => {
    if (askOpen) document.querySelector<HTMLElement>('#assistant .assistant textarea, #assistant .assistant')?.focus();
  }, [askOpen]);
  const reviewOpen = view === 'review';
  const hasExercise = Boolean(exercise);
  const showSet = view === 'set' && hasExercise;
  const { askAi, hasAi, assistantProps, addCardsAndStudy } = useAskAi({ settings, updateSettings, recent, recentRef, showSet, openSetId, openSettings, saveSet, saveCards, moveSets, addCardsToSet, deleteSets, goTo, openRoute, showToast, setAskOpen, toggleAsk, setAskRequest, askRequest, setPaletteOpen, updateRecent, studyRef });

  sessionRef.current = sessionApi;
  navRef.current = { openRoute, setView };

  function addSources(drop?: FileDrop, folderId: string | null = view === 'folder' || view === 'sets' ? itemId : null) {
    setAdding({ folderId, drop });
  }
  const browsing = view === 'home' || view === 'folder' || view === 'notes' || view === 'sets' || view === 'quizzes' || view === 'presentations' || view === 'study' || view === 'games';
  const fileDragging = useFileDrop(!adding && browsing ? addSources : null);

  /** Save a shared set as a new copy under a fresh id; the link never overwrites a saved set. */
  const saveSharedSet = useCallback(
    (item: SharedSet): string => {
      let id = newSetId();
      while (recentRef.current.some((row) => row.id === id || row.legacyId === id)) id = newSetId();
      const row: RecentQuiz = {
        id,
        title: titleFromMarkdown(item.sourceMarkdown),
        sourceMarkdown: item.sourceMarkdown,
        difficulty: item.difficulty,
        blankCount: 0,
        updatedAt: Date.now(),
        score: null,
        ...(item.overrides && (item.overrides.include?.length || item.overrides.exclude?.length) ? { overrides: item.overrides } : {})
      };
      const { cardEdits } = item;
      if (cardEdits) updateStoredProgress(id, (progress) => ({ ...progress, edits: cardEdits }));
      updateRecent((list) => [row, ...list]);
      return id;
    },
    [updateRecent, recentRef]
  );
  const openSharedItem = useCallback(
    (kind: SharedSet['kind'] | 'note' | 'quiz' | 'deck', id: string) => {
      if (kind === 'set') openRoute({ view: 'set', setId: id, mode: 'overview' });
      else goTo(kind, id);
    },
    [openRoute, goTo]
  );

  // --- render ---------------------------------------------------------------
const isGenerating = busy === 'generating';
  const isGrading = busy === 'grading';
  const answeredPct = blanks.length ? (answeredCount / blanks.length) * 100 : 0;

const showHome = view === 'home' || (view === 'set' && !hasExercise && !isGenerating);

  const { openSaved, openExam } = useSetExam(recent, openSetId, folders, updateRecent);
  // Editing the sample's cards makes it the learner's own, so it is saved like any set.
  const sampleEdited = openSetId === SAMPLE_ID && !openSaved && Boolean(study.source?.edits);
  useEffect(() => {
    if (sampleEdited) keepSample({ difficulty, blankCount: exercise?.blanks.length, overrides: generationInput?.overrides });
  }, [sampleEdited, keepSample, difficulty, exercise?.blanks.length, generationInput]);
  // Every item page shows the same way back: Notes › folder path of the note or
  // presentation, or Study › the set or quiz (a set in a study mode adds the
  // mode). A folder's page and a note's draw that row themselves. Clicking a crumb pushes a
  // history entry like any navigation, so the browser's Back still works.
  const noteCrumbs = (folderId: string | null) => [
    { label: 'Notes', onClick: () => goTo('notes') },
    ...folderPath(folders, folderId).map((f) => ({ label: f.name, onClick: () => openFolder(f.id) }))
  ];
  const studyCrumb = { label: 'Study', onClick: () => goTo('study') };
  const setsCrumb = { label: 'Sets and quizzes', onClick: () => openSets(null) };
  const studyItem = (kind: 'set' | 'note' | 'deck', id: string) => openStudy({ kind: 'item', choice: { kind, id } });
  /** The built-in sample, or the learner's own saved copy of it. */
  const studySample = () => studyItem('set', recent.find((set) => set.id === SAMPLE_ID || set.sourceMarkdown === SAMPLE_MARKDOWN)?.id ?? SAMPLE_ID);
  /** Notes, and the sets and quizzes in Study, are one component with the same wiring. */
  const libraryProps: Omit<LibraryPageProps, 'place' | 'folderId'> = {
    sets: recent,
    day,
    onOpenFolder: openFolder,
    onFolderGone: () => {
      replaceRoute.current = true;
      goTo(view === 'sets' ? 'sets' : 'notes');
    },
    onOpenSet: openSet,
    onStudySet: (id) => studyItem('set', id),
    onStudyFolder: (folderId) => openStudy({ kind: 'folder', folderId }),
    onOpenNote: (id) => goTo('note', id),
    onOpenQuiz: (id) => goTo('quiz', id),
    onOpenDeck: (id) => goTo('deck', id),
    onNewNote: (folderId) => newNote(folderId),
    onNewDeck: (folderId) => newDeck(folderId),
    onNewQuiz: (folderId) => newQuiz(folderId),
    onNewSet: newSet,
    onAddSources: (folderId, drop) => addSources(drop, folderId),
    onAskAi: (folderId) => askAi('', null, undefined, { make: true, folderId: folderId ?? undefined }),
    onTrySample: studySample,
    onMoveSets: moveSets,
    onDeleteSets: deleteSets,
    onMergeSets: (ids) => void mergeSets(setsById(ids)),
    onExportSets: (ids) => exportSets(setsById(ids)),
    onImportSet: (cards, title, folderId) => importSet(cards, title, folderId),
    onImportGroups: (groups, folderId) => void importGroups(groups, folderId),
    onRestoreSet: restoreBackup,
    importOpen,
    onImportOpen: setImportOpen,
    showToast,
    onOpenSets: openSets,
    onGoStudy: () => goTo('study')
  };
  const openNote = itemId ? notes.find((n) => n.id === itemId) : undefined;
  const openQuiz = itemId ? quizzes.find((q) => q.id === itemId) : undefined;
  const openDeck = itemId ? decks.find((d) => d.id === itemId) : undefined;
  const crumbs: Array<{ label: string; onClick?: () => void }> = view === 'note'
    ? noteCrumbs(openNote?.folderId ?? null) // Like a presentation, its title is right below, in its own field.
    : view === 'quiz'
      ? [studyCrumb, setsCrumb, { label: openQuiz?.title ?? 'Quiz' }]
      : view === 'deck'
        ? noteCrumbs(openDeck?.folderId ?? null) // The title is right below, in its own field.
        : [];
  /** One column for reading, writing and studying; screens you browse get more width. */
  // A mode takes the whole window in its own colour (GameFrame); phones get to the rest of the app from the menu in its bar.
  // Review and a quiz do the same, except in the quiz's question editor.
  const inQuiz = view === 'quiz' && Boolean(openQuiz) && !quizEditing;
  const playColor = inQuiz || reviewOpen ? 'c-violet' : showSet && mode !== 'overview' ? MODE_COLOR[mode] : null;
  const inMode = playColor !== null;
  const isReading = view === 'note' || view === 'quiz';
  /** Pages filled in from top to bottom: one sheet of paper in the light theme (evening.css). A note has its own, the size of its words. */
  const onSheet = view === 'deck' || view === 'settings' || view === 'shared';
  const homeActive = view === 'home' || (view === 'set' && !hasExercise);
  const reviewExitLabel =
    reviewReturn === 'set' && openSetId
      ? `Back to ${quizTitle}`
      : reviewReturn === 'ask'
        ? 'Back to Ask AI'
        : `Back to ${VIEW_NAME[reviewReturn] ?? 'Home'}`;
  // Only the first screen's summary line needs this, so skip the storage reads elsewhere.
  // Reuse the last summary when the attempt lists are the same revisions; progress can
  // change while Home stays open (another tab, or a study action), so a plain list of
  // render dependencies would show a stale streak or answer count. Quiz sittings count
  // as activity too, so a learner with only quizzes still sees Today.
  const quizActivity = useMemo(() => (showHome ? quizAttempts(quizzes) : []), [showHome, quizzes]);
  const activityInputs = showHome && (recent.length > 0 || quizActivity.length > 0) ? [...recent.map((item) => loadProgress(item.id).attempts), quizActivity] : null;
  const activityCache = useRef<{ day: number; inputs: ActivityInputs; activity: ActivitySummary } | null>(null);
  let activity: ActivitySummary | null = null;
  if (activityInputs) {
    const cached = activityCache.current;
    if (cached && cached.day === day && sameActivityInputs(cached.inputs, activityInputs)) {
      activity = cached.activity;
    } else {
      activity = summarizeActivity(activityInputs.flat(), day);
      activityCache.current = { day, inputs: activityInputs, activity };
    }
  }
  usePageMotion(view === 'set' ? openSetId && `set/${openSetId}/${mode}` : `${view}/${itemId ?? ''}/${view === 'settings' ? settingsSection : ''}`);
  usePressMotion();
  const commands = buildCommands(paletteOpen);
  const openItem = (kind: RecentItem['kind'] | 'folder', id: string) => (kind === 'set' ? openSet(id) : goTo(kind, id));
  const recents = useMemo(
    (): RecentItem[] => [
      ...recent.map((item) => ({ kind: 'set' as const, id: item.id, title: item.title, updatedAt: item.updatedAt })),
      ...quizzes.map((quiz) => ({ kind: 'quiz' as const, id: quiz.id, title: quiz.title, updatedAt: quiz.updatedAt })),
      ...notes.map((note) => ({ kind: 'note' as const, id: note.id, title: noteTitle(note), updatedAt: note.updatedAt })),
      ...decks.map((deck) => ({ kind: 'deck' as const, id: deck.id, title: deck.title, updatedAt: deck.updatedAt }))
    ],
    [recent, quizzes, notes, decks]
  );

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
      <div className={`stage${phoneBar ? ' is-phone' : ''}${askOpen && view !== 'ask' ? ' has-dock' : ''}${playColor ? ` is-playing ${playColor}` : ''}`}>
        {/* ── The top bar, or a phone's tabs ──────────────────────────── */}
        <AppNav inMode={inMode} onPlayMenuChange={setPlayMenuOpen} playMenuBlocked={askOpen || paletteOpen} focusTimer={settings.focusTimer} view={view} homeActive={homeActive} phoneBar={phoneBar} totalDue={totalDue} reviewOpen={reviewOpen} showSet={showSet} apiOnline={apiOnline} theme={theme} toggleTheme={toggleTheme} openSettings={openSettings} paletteOpen={paletteOpen} setPaletteOpen={setPaletteOpen} goTo={goTo} />

        {/* ── Main: one centred column ─────────────────────────────────── */}
        <main className={view === 'ask' ? 'main is-chat' : inMode ? 'main is-game' : `main${isReading ? '' : ' is-wide'}${onSheet ? ' is-sheet' : ''}`} id="document-panel" tabIndex={-1} inert={inMode && phoneBar && playMenuOpen && !askOpen && !paletteOpen}>
          {inMode && !phoneBar && <h1 className="sr-only">BlankLearn</h1>}
          {!inMode && view !== 'note' && <CrumbRow crumbs={crumbs} />}

          <StatusAlerts
            saveProblem={saveProblem ?? retryingProblem}
            oversizeKind={oversizeKind}
            libraryReplaced={libraryReplaced}
            retryFailed={retryFailed}
            retrying={retryingProblem !== null}
            exportUnsavedBackup={exportUnsavedBackup}
            retrySaving={retrySaving}
            onManageNotes={() => goTo('notes')}
            saveStatusRef={saveStatusRef}
            error={error}
            errorOperation={errorOperation}
            retryFailedOperation={retryFailedOperation}
            onDismissError={() => {
              setError(null);
              setErrorOperation(null);
            }}
            busyActive={busy !== null}
            // Dropped edits are about the open set, so the notice stays on that set's pages.
            notice={notice === DROPPED_EDITS_NOTICE && view !== 'set' ? null : notice}
          />

          {/* Keyed to the page: moving to another page clears a failure here. */}
          <ChunkBoundary resetKey={`${view}/${itemId ?? ''}`}>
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
            {(view === 'notes' || view === 'folder' || view === 'presentations') && (
              <LibraryPage {...libraryProps} place="notes" folderId={view === 'folder' ? itemId : null} kindFilter={view === 'presentations' ? 'deck' : undefined} />
            )}

            {(view === 'sets' || view === 'quizzes') && (
              <LibraryPage {...libraryProps} place="study" folderId={view === 'sets' ? itemId : null} kindFilter={view === 'quizzes' ? 'quiz' : undefined} />
            )}

            {(view === 'study' || view === 'games') && (
              <StudyHub
                sets={recent}
                openSetId={openSetId}
                day={day}
                totalDue={totalDue}
                onOpenSetMode={(id, next) => openRoute({ view: 'set', setId: id, mode: next })}
                onOpenQuiz={(quizId) => openRoute({ view: 'quiz', quizId })}
                onOpenNoteMode={(note, next) => void openNoteInMode(note, next)}
                onOpenDeckMode={(deck, next) => void openDeckInMode(deck, next)}
                open={
                  openSetId && hasExercise
                    ? {
                        setId: openSetId,
                        cards: study.cards,
                        blanks: { answered: answeredCount, total: blanks.length, score: grade?.score ?? null }
                      }
                    : undefined
                }
                updateRecent={updateRecent}
                onOpenItem={openItem}
                onOpenMixMode={(source, next) => void openMixInMode(source, next)}
                onGoReview={openReview}
                onGoAsk={() => goTo('ask')}
                onGoHome={newSet}
                onAddSources={() => addSources()}
                onAskMake={hasAi ? ({ text, setId, context, ...attach }) => askAi(text, setId, context, attach) : undefined}
                onSetUpAi={() => openSettings('ai')}
                ai={settings.ai}
                showToast={showToast}
                list={
                  <LibraryPage
                    {...libraryProps}
                    place="study"
                    folderId={null}
                    limit={5}
                    onStudySet={(id) => {
                      studyItem('set', id);
                      // The page is already this one, so show the top, where what is being studied just changed.
                      requestAnimationFrame(() => {
                        const heading = document.getElementById('study-heading');
                        heading?.focus();
                        heading?.scrollIntoView?.({ block: 'center' });
                      });
                    }}
                  />
                }
              />
            )}

            {reviewOpen && (
              <Review
                sets={reviewSets}
                quizzes={quizzes}
                onExit={closeReview}
                exitLabel={reviewExitLabel}
                onPractice={() => goTo('study')}
                onAsk={hasAi ? (text, context) => askAi(text, null, context) : undefined}
                onOpenQuiz={(quizId) => openRoute({ view: 'quiz', quizId })}
                onOpenSet={(set) => {
                  const saved = recent.find((item) => item.id === set.id);
                  void startQuiz(set.sourceMarkdown, saved?.difficulty ?? difficulty, saved?.overrides, 'flashcards');
                }}
              />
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
                quizzes={quizzes}
                onStudySet={(id) => studyItem('set', id)}
                onReview={openReview}
                onNewSet={() => goTo('home')}
                onSettings={() => openSettings('general')}
              />
            )}


            {view === 'note' && itemId && (
              <NotePage
                key={itemId}
                noteId={itemId}
                crumbs={crumbs}
                sets={recent}
                onBack={() => openFolder(notes.find((n) => n.id === itemId)?.folderId ?? null)}
                onMakeSet={(note) => void makeSetFromNote(note)}
                onOpenSet={openSet}
                onStudy={(note) => studyItem('note', note.id)}
                onAsk={(note) => {
                  const ask = 'Explain this note simply and point out what matters most.';
                  // A photo goes as the attached note, which sends the picture itself.
                  if (notePicture(note)) askAi(ask, null, undefined, { noteId: note.id });
                  else askAi(ask, null, { label: `Note: ${noteTitle(note)}`, text: noteMarkdown(note).slice(0, 20_000) });
                }}
                onQuiz={(note) => {
                  askAi('Quiz me on this note with 5 quick questions, one at a time. Wait for my answer each time, then tell me what I got right.', null, undefined, {
                    auto: true,
                    noteId: note.id
                  });
                }}
                onTutor={async (note) => {
                  // Tutor from the set this note made, when it has missed cards (#295).
                  let context: ReturnType<typeof missedCardsContext> | null = null;
                  const set = note.setId ? recent.find((item) => item.id === note.setId) : undefined;
                  if (set) {
                    try {
                      const progress = loadProgress(set.id);
                      const { cards } = await fetchCards({ sourceMarkdown: set.sourceMarkdown, edits: progress.edits });
                      context = missedCardsContext(
                        summarize(progress, cards, today()).mostMissed.map((m) => ({ term: m.card.term, definition: m.card.definition, misses: m.count }))
                      );
                    } catch {
                      context = null;
                    }
                  }
                  askAi(tutorStarter(true), null, context ?? undefined, { auto: true, tutor: true, noteId: note.id });
                }}
                onAskMake={(note) => askAi('', null, undefined, { make: true, noteId: note.id, folderId: note.folderId ?? undefined })}
                onDeleted={(note) => {
                  openFolder(note.folderId);
                  const media = mediaAssetsForMarkdown([note.body]);
                  sweepOrphanMediaSoon(mediaIdsIn([note.body]));
                  showToast({
                    text: `Deleted ${noteTitle(note)}.`,
                    undo: () => {
                      restoreMediaAssets(media);
                      noteStore.put(note);
                    }
                  });
                }}
                ai={settings.ai}
                onSetUpAi={() => openSettings('ai')}
                showToast={showToast}
              />
            )}

            {view === 'deck' && itemId && (
              <DeckPage
                key={itemId}
                deckId={itemId}
                onBack={() => openFolder(deckStore.get(itemId)?.folderId ?? null)}
                onDeleted={(deck) => openFolder(deck.folderId)}
                onAsk={hasAi ? (text, context) => askAi(text, null, context) : undefined}
                onStudy={(deck) => studyItem('deck', deck.id)}
                onAskMake={(deck) => askAi('', null, undefined, { make: true, deckId: deck.id, folderId: deck.folderId ?? undefined })}
                showToast={showToast}
                startEditing={startEditingDeckId === itemId}
              />
            )}

            {view === 'shared' && (
              <SharedPage payload={itemId ?? ''} onSaveSet={saveSharedSet} onOpenItem={openSharedItem} onStudySet={(id) => studyItem('set', id)} onHome={() => goTo('home')} />
            )}

            {view === 'quiz' && itemId && (
              <QuizPage
                key={itemId}
                quizId={itemId}
                onBack={() => openSets(null)}
                onDeleted={(quiz) => {
                  openSets(null);
                  showToast({ text: `Deleted ${quiz.title}.`, undo: () => quizStore.put(quiz) });
                }}
                onAsk={hasAi ? (text, context) => askAi(text, null, context) : undefined}
                showToast={showToast}
                startEditing={startEditingQuizId === itemId}
                onEditing={setQuizEditing}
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
                theme={theme}
                onAppearance={setAppearance}
                // Storage now holds the restored (or no) data; start over from it.
                onDataReplaced={() => window.location.reload()}
              />
            )}
            </Suspense>
          </ChunkBoundary>

          {/* A phone has no top bar, so Home carries Sign in. */}
          {showHome && phoneBar && import.meta.env.VITE_GOOGLE_SIGN_IN === 'true' && (
            <div className="home-head">
              <Logo />
              <GoogleSignIn />
            </div>
          )}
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
                      <PrivacyNote kind="data" lead="Free and open source, no account needed." onDetails={() => openSettings('about')} />
                    </span>
                    <button type="button" className="btn btn-link" onClick={() => updateSettings({ ...settings, welcomeDismissed: true })}>
                      Got it
                    </button>
                  </p>
                ) : null
              }
              today={
                activity
                  ? { due: totalDue, questions: quizDue > 0, streak: activity.streak, answered: activity.todayAnswers, goal: settings.dailyGoal, onReview: openReview }
                  : null
              }
              starDay={activity && activity.todayAnswers > 0 && activity.activeDays >= STAR_ASK_AFTER_DAYS ? day : null}
              onFiles={addSources}
              onMakeSet={async (folderId) => {
                const text = draft;
                const setId = idForSource(recentRef.current, text);
                const ok = await startQuiz(text, DEFAULT_DIFFICULTY, undefined, 'overview', setId);
                if (ok && folderId) moveSets([setId], folderId);
              }}
              onSaveNote={(folderId) => {
                newNote(folderId, draft);
                setDraft('');
              }}
              onNewNote={() => newNote()}
              onAsk={() => goTo('ask')}
              onAddSources={() => addSources()}
              // Continue picks the open set up where it was left, mode and all.
              onOpenSet={(id) => (id === openSetId ? goTo('set') : openSet(id))}
              onOpenSetMode={(id, next) => openRoute({ view: 'set', setId: id, mode: next })}
              onOpenNoteMode={(note, next) => void openNoteInMode(note, next)}
              onOpenDeckMode={(deck, next) => void openDeckInMode(deck, next)}
              onGoStudy={() => goTo('study')}
              onOpenNote={(id) => goTo('note', id)}
              onOpenQuiz={(id) => goTo('quiz', id)}
              onOpenDeck={(id) => goTo('deck', id)}
              onOpenFolder={openFolder}
              onNewFolder={newFolder}
              onNotes={() => goTo('notes')}
              onSets={() => openSets(null)}
              onClearRecent={clearPickUp}
              onSample={studySample}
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
            // Not compact: this is the whole screen, so a failed load must say so and offer Reload.
            <ChunkBoundary resetKey={`${openSetId ?? ''}/${mode}`}>
              <Suspense
                fallback={
                  <section className="card sheet is-loading" aria-busy="true" aria-labelledby="loading-set-heading">
                    <h2 id="loading-set-heading" className="sr-only">
                      Loading set
                    </h2>
                    <div className="skeleton skeleton-title" />
                    <div className="skeleton" />
                    <div className="skeleton" />
                    <div className="skeleton short" />
                  </section>
                }
              >
                <SetPage
                  mode={mode}
                  quizTitle={quizTitle}
                  study={study}
                  exercise={exercise}
                  generationInput={generationInput}
                  blanks={blanks}
                  answers={answers}
                  gradeByBlankId={gradeByBlankId}
                  grade={grade}
                  retryIds={retryIds}
                  answeredCount={answeredCount}
                  isGenerating={isGenerating}
                  isGrading={isGrading}
                  editingSource={editingSource}
                  setEditingSource={setEditingSource}
                  source={source}
                  setSource={setSource}
                  words={words}
                  feedbackEdited={feedbackEdited}
                  notice={notice}
                  setNotice={setNotice}
                  regenerateOpenSet={regenerateOpenSet}
                  openSaved={openSaved}
                  openExam={openExam}
                  moveSets={moveSets}
                  hasAi={hasAi}
                  askAi={askAi}
                  onMakeMore={() => askAi('', openSetId, undefined, { make: true, folderId: openSaved?.folderId ?? undefined })}
                  openSetId={openSetId}
                  ai={settings.ai}
                  openMode={openMode}
                  onStudy={() => (mode === 'overview' && openSetId ? studyItem('set', openSetId) : leaveMode())}
                  totalDue={totalDue}
                  onReview={openReview}
                  editingBlanks={editingBlanks}
                  setEditingBlanks={setEditingBlanks}
                  blankText={blankText}
                  setBlankText={setBlankText}
                  blankMessage={blankMessage}
                  setBlankMessage={setBlankMessage}
                  blankUndo={blankUndo}
                  blankPhrase={blankPhrase}
                  applyOverrides={applyOverrides}
                  changeLevel={changeLevel}
                  handleGrade={handleGrade}
                  handleRetryIncorrect={handleRetryIncorrect}
                  handleRetryAll={handleRetryAll}
                  handleCopyAnki={handleCopyAnki}
                  handleDownloadAnki={handleDownloadAnki}
                  exportStatus={exportStatus}
                  scoreRef={scoreRef}
                  handleAnswerChange={handleAnswerChange}
                  handleEnterNext={handleEnterNext}
                />
              </Suspense>
            </ChunkBoundary>
          )}

          {/* One Ask AI panel for the page and the dock: the same instance flips
              layout with the route, and stays mounted while a reply runs, so
              opening a saved item from the chat never stops the reply. On
              another page it runs out of sight, with a small status line
              instead, unless the learner opened the dock. */}
          {(view === 'ask' || askOpen || askRunning) && (
            <ChunkBoundary compact>
              <Suspense fallback={null}>
                <div
                  id="assistant"
                  className={view === 'ask' ? 'assistant-page-host' : `assistant-dock${askAway ? ' is-away' : ''}`}
                  hidden={askAway}
                >
                  <Assistant
                    key="assistant"
                    {...assistantProps}
                    layout={view === 'ask' ? 'page' : 'dock'}
                    onClose={closeAsk}
                    onExpand={() => goTo('ask')}
                    onRunningChange={onAskRunning}
                    onStatusChange={setAskStatus}
                  />
                </div>
              </Suspense>
            </ChunkBoundary>
          )}
          {askAway && askStatus && (askRunning ? !askStatus.done : askReady && askStatus.done) && (
            <AskStatus status={askStatus} onView={() => goTo('ask')} onDismiss={() => setAskReady(false)} />
          )}
        </main>
        {fileDragging && (
          <div className="drop-veil" aria-hidden="true">
            <span>Drop to add to BlankLearn</span>
          </div>
        )}
        {adding && (
          <ChunkBoundary compact>
            <Suspense fallback={null}>
              <AddSources
                folderId={adding.folderId}
                drop={adding.drop}
                onSaveCards={async (cards, title, placeFolder) => {
                  const markdowns = [title, olderSourceTitle(title)].map((name) => notesFromCards(name || 'Imported cards', cards));
                  const existing = recentRef.current.find((row) => markdowns.includes(row.sourceMarkdown));
                  if (existing) return { id: existing.id, created: false };
                  const id = await saveCards(cards, title, placeFolder());
                  return id ? { id, created: true } : null;
                }}
                onDeleteSets={deleteSets}
                onStudy={() => goTo('study')}
                onAdded={(folderId, holds) => (holds === 'sets' ? openSets(folderId) : openFolder(folderId))}
                onClose={() => setAdding(null)}
                showToast={showToast}
              />
            </Suspense>
          </ChunkBoundary>
        )}
        <Toast toast={toast} onDismiss={dismissToast} />
        {paletteOpen && (
          <ChunkBoundary compact>
            <Suspense fallback={null}>
              <CommandPalette
                commands={commands}
                start={{
                  recents,
                  folders,
                  current: view === 'set' ? openSetId : itemId,
                  inChat: view === 'ask',
                  openItem,
                  openFolder,
                  openAsk: () => goTo('ask'),
                  onNewNote: () => newNote(view === 'folder' ? itemId : null),
                  onAddSources: () => addSources()
                }}
                onClose={() => setPaletteOpen(false)}
              />
            </Suspense>
          </ChunkBoundary>
        )}
      </div>
    </div>
  );
}
