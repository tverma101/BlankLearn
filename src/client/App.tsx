import { clientStorage } from './clientStorage';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type {
  BlankMetadata,
  DifficultyLevel,
  GenerateResponse,
  GenerationInput,
  GradeResponse,
  ManualOverrides
} from '../core/types';
import { MAX_CARDS, type CardEdits } from '../core/facts';
import { ALGORITHM_VERSION } from '../core/constants';
import { resolveDifficulty } from '../core/difficulty';
import { ApiError, fetchCards, fetchHealth, generateCloze, gradeAnswers } from './api';
import { addBlank, carryAnswers, findInSource, hasOverrides, removeBlank } from './blankEdits';
import { addCards, fileStem, fitFreshCards, mergedEdits, notesFromCards, plainTerm, type CardPair, type SetBackup } from './cardIO';
import type { AddResult, AppTools } from './ai/actions';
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
import { APPEARANCE_KEY, loadAppearance, loadSettings, saveAppearance, saveSettings, SETTINGS_KEY, type Appearance, type Settings as SettingsValue } from './settings';
import type { ReviewSet } from './components/Review';
import { cardsForAnswers, dueCount, msUntilNextDay, quizzesDueCount, recordOutcomes, today } from './progress';
import { childFolders, createFolder, createFolderPath, folderPath, folderStore } from './folders';
import { examSettingsForSet, validExamCapacity, validExamDate } from './exam';
import { MEDIA_PREFIX, restoreMediaAssets, sweepOrphanMediaSoon } from './media';
import type { ImportedCardGroup } from './importFiles';
import { createNote, noteMarkdown, noteStore, noteTitle, type Note } from './notes';
import { createQuiz, quizStore, type QuizQuestion } from './quizzes';
import { libraryTools } from './ai/libraryTools';
import { byteLength, MAX_SOURCE_BYTES, readNotesFile, withFileTitle } from './readNotes';
import { capTextGrowth } from './capText';

/** Paste guard for the notes boxes: past this many characters the incoming text is cut (the 100 KB byte limit still decides at save). */
const MAX_SOURCE_CHARS = 150_000;
const PASTE_CUT_NOTICE = 'That paste was cut at 150,000 characters. Notes can be up to 100 KB; split longer text into more than one set.';

// Kept as an App export for existing callers and tests.
export { readNotesFile };
import ScorePanel from './components/ScorePanel';
import { formatTenths } from './components/Match';
import { DROPPED_EDITS_NOTICE, MODES, MODE_COLOR, ModeGrid, SetCardList, StudyMode, modeLabel as labelForMode, useStudySet, type Mode, type StudySetState } from './components/StudySet';
import PrivacyNote from './components/PrivacyNote';
import { enabledConnections } from './ai/connections';
import type { AskContext } from './ai/ask';
import { currentRoute, parseRoute, routeHash, SETTINGS_LABELS, SETTINGS_SECTIONS, type Route, type SettingsSection } from './route';
import { addAttempt, clearAllProgress, clearProgress, loadProgress, mergeProgress, saveProgress, updateStoredProgress, type SetProgress } from './studyStore';
import { TOP_BOX, type ReviewOutcome } from '../core/review';
import { buildAnkiClozeText, buildAnkiTsv, copyText, downloadTextFile } from './exportAnki';
import { SAMPLE_MARKDOWN } from './sample';
import { loadSession, saveSession, type StoredSetAnswers } from './storage';
import { persist, retryUnsaved, unsavedEntries, useSaveProblem } from './saveHealth';
import {
  canonicalSetId,
  diffRecent,
  loadPickUpHidden,
  loadRecent,
  mergeRecent,
  readRecent,
  RECENT_KEY,
  recordRecentScore,
  PICK_UP_HIDDEN_KEY,
  serializeRecent,
  setIdForSource,
  titleFromMarkdown,
  upsertRecent,
  type RecentQuiz
} from './recent';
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

/** Phones and tablets: no keyboard shortcuts or drag-and-drop to mention, and no autofocused keyboard. */
const COARSE_POINTER =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
const MOD_KEY =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘' : 'Ctrl';

const SAMPLE_ID = 'sample000';

const NEXT_BLANK_LEVEL: Record<DifficultyLevel, string | null> = {
  gentle: 'Focused',
  focused: 'Demanding',
  demanding: 'Expert',
  expert: null
};

/** Answers to carry over when only the blanks change (UX-1). */
type KeepAnswers = { blanks: readonly BlankMetadata[]; answers: Readonly<Record<string, string>> };
function wordCount(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).filter(Boolean).length : 0;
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

type View = Route['view'];
/** The folder, note or quiz a route names. */
const routeItem = (route: Route): string | null =>
  route.view === 'folder' ? route.folderId : route.view === 'note' ? route.noteId : route.view === 'quiz' ? route.quizId : null;
const hasHash = () => typeof location !== 'undefined' && location.hash.length > 1;

type Theme = Exclude<Appearance, 'system'>;
const THEME_COLOR: Record<Theme, string> = { dark: '#0a0e0c', light: '#ffffff' };

/** The chosen appearance (system, dark or light), the theme it resolves to now, and setters. */
function useTheme(): { appearance: Appearance; theme: Theme; setAppearance: (next: Appearance) => void; toggle: () => void } {
  const [appearance, setAppearanceState] = useState<Appearance>(loadAppearance);
  const systemLight = useMediaQuery('(prefers-color-scheme: light)');
  const theme: Theme = appearance === 'system' ? (systemLight ? 'light' : 'dark') : appearance;
  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[theme]);
  }, [theme]);
  // Another tab's theme choice arrives as a storage event (native in localStorage mode, replayed by clientStorage in IndexedDB mode).
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === APPEARANCE_KEY || event.key === null) setAppearanceState(loadAppearance());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  const setAppearance = useCallback((next: Appearance) => {
    setAppearanceState(next);
    saveAppearance(next);
  }, []);
  const toggle = useCallback(() => setAppearance(theme === 'dark' ? 'light' : 'dark'), [setAppearance, theme]);
  return { appearance, theme, setAppearance, toggle };
}

const RAIL_KEY = 'blanklearn:rail';

/** Sidebar open/closed, remembered across visits. Open by default. */
function useRailOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState<boolean>(() => {
    try {
      return clientStorage.getItem(RAIL_KEY) !== 'closed';
    } catch {
      return true;
    }
  });
  const update = useCallback((next: boolean) => {
    setOpen(next);
    try {
      if (next) clientStorage.removeItem(RAIL_KEY);
      else clientStorage.setItem(RAIL_KEY, 'closed');
    } catch {
      // Storage can be unavailable; the choice still applies for this visit.
    }
  }, []);
  return [open, update];
}

/** Whether a CSS media query matches, following changes (false where there's no matchMedia). */
function useMediaQuery(query: string): boolean {
  const read = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
  const [matches, setMatches] = useState(read);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const list = window.matchMedia(query);
    const onChange = () => setMatches(list.matches);
    onChange();
    list.addEventListener?.('change', onChange);
    return () => list.removeEventListener?.('change', onChange);
  }, [query]);
  return matches;
}

function Chip({ children }: { children: ReactNode }) {
  return <span className="chip">{children}</span>;
}


/** The id for notes being opened, keeping the built-in sample on its reserved alias. */
function idForSource(list: readonly RecentQuiz[], sourceMarkdown: string, preferredId?: string): string {
  if (preferredId) return setIdForSource(list, sourceMarkdown, preferredId);
  if (sourceMarkdown === SAMPLE_MARKDOWN) {
    const exact = list.find((row) => row.sourceMarkdown === SAMPLE_MARKDOWN)?.id;
    if (exact) return exact;
    // Once the sample itself was edited, its stable id belongs to those edited
    // notes; starting the sample again makes a fresh set rather than reverting them.
    return list.some((row) => row.id === SAMPLE_ID) ? setIdForSource(list, sourceMarkdown) : SAMPLE_ID;
  }
  return setIdForSource(list, sourceMarkdown);
}

/** The restored session's stable id, resolving a legacy link through the migrated library. */
function restoredSetId(saved: NonNullable<ReturnType<typeof loadSession>>, recent: readonly RecentQuiz[]): string | null {
  if (!saved.generationInput) return null;
  if (saved.setId) return canonicalSetId(recent, saved.setId);
  return idForSource(recent, saved.generationInput.sourceMarkdown);
}

/**
 * The local day number, refreshed when midnight passes while the tab stays
 * open: a timer to the next midnight, plus a check on refocus (timers are
 * throttled in hidden tabs). Without it, Today, the streak and due counts
 * keep showing yesterday until the learner next interacts.
 */
function useTodayNumber(): number {
  const [day, setDay] = useState(today);
  useEffect(() => {
    let timer: number | undefined;
    const check = () => {
      window.clearTimeout(timer);
      setDay(today());
      timer = window.setTimeout(check, msUntilNextDay() + 1000);
    };
    const onWake = () => check();
    timer = window.setTimeout(check, msUntilNextDay() + 1000);
    document.addEventListener('visibilitychange', onWake);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onWake);
    };
  }, []);
  return day;
}

export default function App() {
  const [initialRoute] = useState<Route>(currentRoute);
  const [recent, setRecent] = useState<RecentQuiz[]>(() => loadRecent());
  // An address naming another set wins over the restored session.
  const [initialOpen] = useState(() => {
    const saved = loadSession();
    if (!saved) return { session: null, setId: null as string | null };
    const setId = restoredSetId(saved, recent);
    const routeSetId = initialRoute.view === 'set' ? canonicalSetId(recent, initialRoute.setId) : null;
    const keep = initialRoute.view !== 'set' || setId === routeSetId;
    return { session: keep ? saved : null, setId: keep ? setId : null };
  });
  const initialSession = initialOpen.session;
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
  const [error, setError] = useState<string | null>(null);
  const [errorOperation, setErrorOperation] = useState<'generate' | 'grade' | 'upload' | null>(null);
  const [editingSource, setEditingSource] = useState(false);
  const [notice, setNotice] = useState<string | null>(
    initialSession?.exercise ? 'Restored your last exercise from this browser.' : null
  );
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [apiOnline, setApiOnline] = useState<boolean | null>(null);
  const [showRestored] = useState(Boolean(initialSession?.exercise));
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
  const [settingsSection, setSettingsSection] = useState<SettingsSection>(
    initialRoute.view === 'settings' ? (initialRoute.section ?? 'general') : 'general'
  );
  /** What Make with AI starts from, when opened from a set, a note or a folder. */
  const [createFrom, setCreateFrom] = useState<{ setId?: string | null; noteId?: string; folderId?: string | null }>({});
  const [askOpen, setAskOpen] = useState(false);
  const [askRequest, setAskRequest] = useState<AskRequest | null>(null);
  /** Text on the first screen, kept apart from the open set's notes. */
  const [draft, setDraft] = useState(
    initialSession?.draftMarkdown ?? (initialSession?.exercise ? '' : initialSession?.sourceMarkdown ?? '')
  );
  // Where the learner is. The open set stays in memory while they visit other
  // screens, so Back (or the set in the sidebar) returns to it with answers intact.
  const initialSetId = initialOpen.setId;
  const [mode, setMode] = useState<Mode>(() =>
    initialRoute.view === 'set' && canonicalSetId(recent, initialRoute.setId) === initialSetId ? initialRoute.mode : 'blanks'
  );
  const [view, setView] = useState<View>(() => {
    if (initialRoute.view === 'home' && !hasHash()) return initialSession?.exercise ? 'set' : 'home';
    return initialRoute.view;
  });
  /** The folder, note or quiz on screen, when the view is one. */
  const [itemId, setItemId] = useState<string | null>(routeItem(initialRoute));
  const folders = folderStore.useAll();
  const notes = noteStore.useAll();
  const quizzes = quizStore.useAll();
  const reviewOpen = view === 'review';
  const [importOpen, setImportOpen] = useState(false);
  const [editingBlanks, setEditingBlanks] = useState(false);
  const [blankUndo, setBlankUndo] = useState<Array<ManualOverrides | undefined>>([]);
  const [blankText, setBlankText] = useState('');
  const [blankMessage, setBlankMessage] = useState<string | null>(null);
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

  /** The library as of the last change, ahead of the next render (Ask AI's tools read it mid-reply). */
  const recentRef = useRef(recent);
  recentRef.current = recent;
  /** Sets Clear history hid from Pick up (#216); they stay in the Library until opened again. */
  const [pickUpHidden, setPickUpHiddenState] = useState<string[]>(loadPickUpHidden);
  const setPickUpHidden = useCallback((ids: string[]) => {
    setPickUpHiddenState(ids);
    persist(PICK_UP_HIDDEN_KEY, () => (ids.length ? JSON.stringify(ids) : null));
  }, []);
  /** This tab's changes a failed write left out of storage, kept for the next save. */
  const unsavedRecent = useRef({ upserts: new Map<string, RecentQuiz>(), deletes: new Set<string>() });
  const updateRecent = useCallback((change: (list: RecentQuiz[]) => RecentQuiz[]) => {
    const before = recentRef.current;
    const { upserts, deletes } = diffRecent(before, change(before));
    const pending = unsavedRecent.current;
    upserts.forEach((row) => {
      pending.upserts.set(row.id, row);
      pending.deletes.delete(row.id);
    });
    deletes.forEach((id) => {
      pending.deletes.add(id);
      pending.upserts.delete(id);
    });
    // Another tab may have saved since this one last read the list: apply only this
    // tab's changes, by set id, to what is stored now. A retry merges again the same way.
    const merged = () => mergeRecent(readRecent() ?? recentRef.current, [...pending.upserts.values()], pending.deletes);
    const next = merged();
    recentRef.current = next;
    persist(RECENT_KEY, () => serializeRecent(merged()), () => {
      pending.upserts.clear();
      pending.deletes.clear();
    });
    setRecent(next);
  }, []);
  // Keep the Library and Pick up in step when another tab changes them.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === PICK_UP_HIDDEN_KEY || event.key === null) setPickUpHiddenState(loadPickUpHidden());
      if (event.key !== RECENT_KEY && event.key !== null) return;
      const stored = readRecent();
      if (!stored) return;
      const pending = unsavedRecent.current;
      const next = mergeRecent(stored, [...pending.upserts.values()], pending.deletes);
      recentRef.current = next;
      setRecent(next);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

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

  // --- API health (non-blocking indicator) -------------------------------
  // Probed once on load, again whenever connectivity returns, and slowly
  // while the server looks down (it may just have started after the page):
  // the banner must track the connection, not the first probe's luck. The
  // offline worker answers generation and grading without the network, so
  // "offline" here only means network-dependent features are unavailable.
  useEffect(() => {
    let cancelled = false;
    let serverDown = false;
    const probe = () => {
      fetchHealth()
        .then(() => {
          if (cancelled) return;
          serverDown = false;
          setApiOnline(true);
        })
        .catch(() => {
          if (cancelled) return;
          serverDown = true;
          setApiOnline(false);
        });
    };
    probe();
    const onOnline = () => probe();
    const onOffline = () => {
      serverDown = true;
      setApiOnline(false);
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    const retry = window.setInterval(() => {
      if (serverDown) probe();
    }, 20000);
    return () => {
      cancelled = true;
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.clearInterval(retry);
    };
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



  /** Saved sets and their progress, kept so a delete can be undone. */
  const snapshotSets = useCallback(
    (ids: readonly string[]) => {
      const progress = new Map<string, SetProgress>(ids.map((id) => [id, loadProgress(id)]));
      const before = recent;
      return () => {
        progress.forEach((p, id) => saveProgress(id, p));
        // Put the sets back where they were, keeping any made since.
        updateRecent((list) => {
          const now = new Set(list.map((item) => item.id));
          return [...before.filter((item) => ids.includes(item.id) && !now.has(item.id)), ...list].sort(
            (a, b) => before.indexOf(a) - before.indexOf(b)
          );
        });
      };
    },
    [recent, updateRecent]
  );

  /** Empty Home's Recent list only: everything in it stays saved. */
  const clearPickUp = useCallback(
    (ids: string[]) => {
      const before = pickUpHidden;
      setPickUpHidden([...new Set([...before, ...ids])]);
      // The cleared list goes, so hand focus to the notes box.
      document.getElementById('feedback-input')?.focus();
      showToast({ text: 'Cleared. Everything is still in your library.', undo: () => setPickUpHidden(before) });
    },
    [pickUpHidden, setPickUpHidden, showToast]
  );

  /** Settings' "Delete all sets and progress": no Undo, so Settings confirms first. */
  const deleteAllSets = useCallback(() => {
    const ids = recentRef.current.map((item) => item.id);
    ids.forEach(clearProgress);
    clearAllProgress();
    updateRecent(() => []);
    setPickUpHidden([]);
    setAnswersBySet({});
    answersBySetRef.current = {};
    // No Undo here (Settings confirms first), so pictures only these sets
    // used go with them instead of filling the quota forever.
    sweepOrphanMediaSoon();
    // The open set was one of them: close it so it isn't restored or studied into new progress. The draft stays.
    if (activeSetId && ids.includes(activeSetId)) {
      resetExercise();
      setSource('');
    }
  }, [updateRecent, setPickUpHidden, activeSetId, resetExercise]);

  /** Delete sets right away; the toast's Undo brings them back with their progress. */
  const deleteSets = useCallback(
    (ids: readonly string[]) => {
      if (!ids.length) return;
      const restoreSets = snapshotSets(ids);
      // Card-image payloads of these sets, captured for Undo before the sweep
      // below removes unreferenced pictures. They stay in storage until the
      // sweep runs, so the lazy capture still reads them in time.
      const mediaReady = import('./mediaSweep')
        .then((m) => m.mediaAssetsForDeletedSets(ids))
        .catch(() => ({} as Record<string, string>));
      // The open set is one of them: close it now so it isn't restored on reload
      // or studied into new progress (as in deleteAllSets), and let Undo reopen
      // it exactly as it was. The draft stays, as when deleting all sets.
      const openId = activeSetId;
      const closesOpen = openId !== null && ids.includes(openId);
      const session = { source, difficulty, activeSetId, generationInput, exercise, answers, answersBySet, grade, retryIds, mode, editingBlanks, blankUndo, editingSource };
      const undo = () => {
        void mediaReady.then((media) => restoreMediaAssets(media));
        restoreSets();
        // Deleted sets get their stored answers back, whatever is open now.
        setAnswersBySet((prev) => {
          const next = { ...prev };
          let changed = false;
          ids.forEach((id) => {
            const saved = session.answersBySet[id];
            if (saved && !(id in next)) {
              next[id] = saved;
              changed = true;
            }
          });
          return changed ? next : prev;
        });
        // A new exercise opened since the delete wins: never replace it with the deleted set's session.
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
        // Grouped undos run in one tick, before the next render refreshes the refs:
        // keep them current so an older delete's undo cannot overwrite this session.
        exerciseRef.current = session.exercise;
        generationInputRef.current = session.generationInput;
        focusedExerciseId.current = session.exercise?.exerciseId ?? null;
      };
      const title = recent.find((item) => item.id === ids[0])?.title ?? 'set';
      ids.forEach(clearProgress);
      setAnswersBySet((prev) => {
        const next = { ...prev };
        ids.forEach((id) => delete next[id]);
        return next;
      });
      updateRecent((list) => list.filter((item) => !ids.includes(item.id)));
      // Pictures only the deleted sets used go once their payloads are safely
      // captured above for Undo; the sweep itself also loads lazily.
      void mediaReady.then((media) => sweepOrphanMediaSoon(Object.keys(media).map((key) => key.slice(MEDIA_PREFIX.length))));
      if (closesOpen) {
        resetExercise();
        setSource('');
      }
      const label = (n: number) => (n === 1 ? `Deleted ${title}.` : `Deleted ${n} sets.`);
      // Deletes made while the last one's toast shows share its Undo, so each stays recoverable.
      showToast({ text: label(ids.length), undo, group: { key: 'delete-sets', count: ids.length, label } });
    },
    [
      recent,
      updateRecent,
      snapshotSets,
      showToast,
      activeSetId,
      generationInput,
      resetExercise,
      source,
      difficulty,
      exercise,
      answers,
      answersBySet,
      grade,
      retryIds,
      mode,
      editingBlanks,
      blankUndo,
      editingSource
    ]
  );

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
        if (!exerciseRef.current) setView('home');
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
          ? carryAnswers(keep.blanks, keep.answers, generated.blanks)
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
      updateRecent((list) => upsertRecent(list, entry, Date.now()));
      return true;
    } catch (err) {
      if (epoch !== requestEpoch.current) return false;
      if (err instanceof DOMException && err.name === 'AbortError') return false;
      setErrorOperation('generate');
      setError(err instanceof ApiError ? err.message : 'Could not generate blanks. Please try again.');
      if (!exerciseRef.current) setView('home');
      return false;
    } finally {
      if (generateAbort.current === controller) {
        setBusy(null);
        generateAbort.current = null;
      }
    }
  }, [source, difficulty, invalidateInFlight, updateRecent]);

  /** Open notes as a set, on its home unless a mode is named. */
  const startQuiz = useCallback(
    (text: string, level: number = difficulty, overrides?: ManualOverrides, openMode: Mode = 'overview', targetSetId?: string) => {
      // Switching sets keeps the outgoing set's unfinished answers, and
      // brings back the incoming set's, when it has any stored. Clearing every
      // answer drops the stored copy too, so cleared answers stay cleared.
      const outgoing = generationInputRef.current;
      if (outgoing && exerciseRef.current) {
        const outgoingId = activeSetIdRef.current;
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
      setView('set');
      setMode(openMode);
      const opened = handleGenerate(text, level, overrides, undefined, nextSetId, restoreAnswers);
      lastGenerate.current[4] = openMode;
      return opened;
    },
    [difficulty, resetExercise, handleGenerate]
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

  const handleNotesFile = useCallback(
    async (file: File | undefined) => {
      if (!file) return;
      const slow = /\.(pdf|docx)$/i.test(file.name);
      if (slow) setNotice(`Reading ${file.name}…`);
      const result = await readNotesFile(file);
      if (slow) setNotice(null);
      if ('error' in result) {
        setErrorOperation('upload');
        setError(result.error);
        return;
      }
      const text = withFileTitle(result.text, file.name);
      // Into the box, after whatever is there: what it becomes is the learner's call.
      setError(null);
      setDraft((current) => (current.trim() ? `${current.trimEnd()}\n\n${text}` : text));
      document.getElementById('feedback-input')?.focus();
    },
    []
  );

  // Graded notes blanks that match a card's term feed that card's review schedule (PRD-3, PRD-4).
  const studyRef = useRef(study);
  studyRef.current = study;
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
    const epoch = requestEpoch.current;
    const controller = new AbortController();
    gradeAbort.current = controller;
    const notesStudy = studyRef.current;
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
      // The cards map each answer to a card for review. Record once they arrive, so
      // a grade that lands mid-load still feeds the missed card into review; showing
      // the result never waits on them. The previous-grade snapshot advances only
      // here, so a recording dropped by a newer check never swallows an attempt.
      void notesStudy.waitForCards().then((cards) => {
        if (epoch !== requestEpoch.current) return;
        const previous = prevGradeRef.current;
        prevGradeRef.current = result;
        recordNotesAttempt(result, cards, notesStudy, previous);
      });
      if (activeSetIdRef.current) {
        updateRecent((list) =>
          recordRecentScore(
            list,
            activeSetIdRef.current as string,
            { correct: result.score.correct, total: result.score.total },
            Date.now()
          )
        );
      }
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
  }, [exercise, generationInput, answers, busy, invalidateInFlight, updateRecent, recordNotesAttempt]);

  const retryFailedOperation = useCallback(async () => {
    if (errorOperation === 'grade') await handleGrade();
    else if (!exerciseRef.current && lastGenerate.current[4]) {
      // The first attempt bounced home before any set opened; replay the
      // opening (view and mode included), not just the generate call.
      const [text, level, overrides, , mode] = lastGenerate.current;
      await startQuiz(text ?? source, level, overrides, mode);
    } else {
      const [text, level, overrides, keep, , replaceSetId] = lastGenerate.current;
      await handleGenerate(text, level, overrides, keep, replaceSetId);
    }
  }, [errorOperation, handleGrade, handleGenerate, startQuiz, source]);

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
    prevGradeRef.current = null;
    setRetryIds([]);
    setError(null);
    setErrorOperation(null);
    setAnswers((prev) => Object.fromEntries(Object.keys(prev).map((id) => [id, ''])));
    // Resetting also drops this set's stored unfinished answers.
    const openInput = generationInputRef.current;
    if (openInput) {
      const openId = activeSetIdRef.current;
      setAnswersBySet((prev) => {
        if (!openId || !(openId in prev)) return prev;
        const next = { ...prev };
        delete next[openId];
        return next;
      });
    }
    setNotice('Answers cleared. Fill every blank again when ready.');
    const first = exerciseRef.current?.blanks[0];
    if (first) requestAnimationFrame(() => focusBlankById(first.blankId));
  }, [invalidateInFlight]);

  const handleCopyAnki = useCallback(async () => {
    if (!exercise) return;
    if (!grade) {
      setExportStatus('Check your answers first — Anki export needs the checked answers.');
      return;
    }
    const text = buildAnkiClozeText(exercise.clozeMarkdown, exercise.blanks, expectedByBlankId);
    const ok = await copyText(text);
    setExportStatus(ok ? 'Anki cloze copied to the clipboard.' : 'Copy was blocked — use Download .txt instead.');
  }, [exercise, grade, expectedByBlankId]);

  const handleDownloadAnki = useCallback(() => {
    if (!exercise) return;
    if (!grade) {
      setExportStatus('Check your answers first — Anki export needs the checked answers.');
      return;
    }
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
  /** Put sets in a folder (null: in none). */
  const moveSets = useCallback(
    (ids: readonly string[], folderId: string | null) =>
      updateRecent((list) =>
        list.map((item) => {
          if (!ids.includes(item.id)) return item;
          const { folderId: _was, ...rest } = item;
          return folderId ? { ...rest, folderId } : rest;
        })
      ),
    [updateRecent]
  );

  /** Save notes as a set without opening it; its id, or null when they can't be one. */
  const saveSet = useCallback(
    async (markdown: string, folderId?: string | null): Promise<string | null> => {
      if (!markdown.trim() || byteLength(markdown) > MAX_SOURCE_BYTES) {
        setErrorOperation('upload');
        setError(markdown.trim() ? 'That makes more than 100 KB of notes. Split it into smaller sets.' : 'There is nothing to save yet.');
        return null;
      }
      const id = idForSource(recentRef.current, markdown);
      if (recentRef.current.some((item) => item.id === id)) {
        if (folderId !== undefined) moveSets([id], folderId);
        return id;
      }
      let blankCount = 0;
      try {
        blankCount = (await generateCloze({ sourceMarkdown: markdown, difficulty: DEFAULT_DIFFICULTY })).blanks.length;
      } catch {
        // Saving never depends on the server: opening the set makes its blanks.
      }
      updateRecent((list) => upsertRecent(list, { id, sourceMarkdown: markdown, difficulty: DEFAULT_DIFFICULTY, blankCount, folderId }, Date.now()));
      return id;
    },
    [updateRecent, moveSets]
  );

  /** Save cards as a set; its id, or null when it couldn't be made. */
  const saveCards = useCallback(
    async (pairs: CardPair[], title: string, folderId?: string | null): Promise<string | null> => {
      const markdown = notesFromCards(title || 'Imported cards', pairs);
      // Cards the notes don't produce on their own are kept as added cards.
      let made: string[] = [];
      try {
        made = (await fetchCards({ sourceMarkdown: markdown })).cards.map((c) => plainTerm(c.term));
      } catch {
        made = [];
      }
      const setId = await saveSet(markdown, folderId);
      if (!setId) return null;
      // The set keeps at most MAX_CARDS cards; extras past that are dropped on save.
      const missing = fitFreshCards(pairs, new Set(made), made.length).fresh;
      if (missing.length) updateStoredProgress(setId, (p) => ({ ...p, edits: addCards(p.edits, missing) }));
      return setId;
    },
    [saveSet]
  );

  /** Save each imported deck as its own set, in folders from the deck names. Adds only; nothing is overwritten. */
  const importGroups = useCallback(
    async (groups: ImportedCardGroup[], baseFolderId: string | null): Promise<void> => {
      let saved = 0;
      for (const group of groups) {
        const folderId = group.folderPath.length ? createFolderPath(group.folderPath) : baseFolderId;
        if (await saveCards(group.cards, group.title, folderId)) saved += 1;
      }
      setImportOpen(false);
      showToast({
        text:
          saved === groups.length
            ? groups.length === 1
              ? `Imported \u201C${groups[0]?.title}\u201D as a set.`
              : `Imported ${groups.length} decks as sets.`
            : saved === 0
              ? 'No decks were imported.'
              : `Imported ${saved} of ${groups.length} decks as sets.`
      });
    },
    [saveCards, showToast]
  );

  /** Save cards as a set and open it. */
  const importSet = useCallback(
    async (pairs: CardPair[], title: string, folderId?: string | null): Promise<void> => {
      const setId = await saveCards(pairs, title, folderId);
      if (!setId) return;
      setImportOpen(false);
      openRouteRef.current({ view: 'set', setId, mode: 'overview' });
    },
    [saveCards]
  );

  /** Cards from the AI chat, added to a saved set; cards the set already has are skipped. */
  const addCardsToSet = useCallback(async (setId: string, pairs: CardPair[]): Promise<AddResult | null> => {
    const saved = recentRef.current.find((item) => item.id === setId);
    if (!saved) return null;
    const progress = loadProgress(setId);
    let have = new Set<string>();
    // How many cards the set already holds, for the 200-card cap. Without a
    // successful fetch, fall back to the stored count or the added-cards count.
    let held = Math.max(progress.cardCount ?? 0, progress.edits.added?.length ?? 0);
    try {
      const { cards } = await fetchCards({ sourceMarkdown: saved.sourceMarkdown, edits: progress.edits });
      have = new Set(cards.map((c) => plainTerm(c.term)));
      held = cards.length;
    } catch {
      // Without the set's cards, add them all; duplicates can be deleted in the card list.
    }
    const { fresh, skipped, overflow } = fitFreshCards(pairs, have, held);
    const before = loadProgress(setId).edits;
    const after = fresh.length ? updateStoredProgress(setId, (p) => ({ ...p, edits: addCards(p.edits, fresh) })).edits : before;
    const notes = [
      ...(skipped ? [`${skipped} already there`] : []),
      ...(overflow ? [`${overflow} over the ${MAX_CARDS}-card limit`] : [])
    ];
    showToast({
      text: `Added ${fresh.length} ${fresh.length === 1 ? 'card' : 'cards'} to ${saved.title}${notes.length ? ` (${notes.join('; ')})` : ''}.`
    });
    if (setId === activeSetIdRef.current) studyRef.current.reload();
    return { added: fresh.length, skipped, overflow, before, after };
  }, [generationInput, showToast]);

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

  const restoreBackup = useCallback(
    (backup: SetBackup) => {
      if (byteLength(backup.sourceMarkdown) > MAX_SOURCE_BYTES) {
        setErrorOperation('upload');
        setError('That backup holds more than 100 KB of notes.');
        return;
      }
      restoreMediaAssets(backup.media);
      const setId = idForSource(recentRef.current, backup.sourceMarkdown);
      updateStoredProgress(setId, (p) => ({
        ...(backup.progress ? mergeProgress(p, backup.progress) : p),
        edits: backup.edits
      }));
      setImportOpen(false);
      void startQuiz(backup.sourceMarkdown, backup.difficulty, backup.overrides, 'flashcards', setId).then((opened) => {
        if (!opened) return;
        const examDate = validExamDate(backup.examDate);
        const examCapacity = validExamCapacity(backup.examCapacity);
        if (!examDate && !examCapacity) return;
        updateRecent((list) =>
          list.map((row) =>
            row.id === setId
              ? {
                  ...row,
                  ...(examDate ? { examDate } : {}),
                  ...(examCapacity ? { examCapacity } : {})
                }
              : row
          )
        );
      });
    },
    [startQuiz, updateRecent]
  );

  // --- review across sets (PRD-3) ---------------------------------------------
  const reviewSets: ReviewSet[] = [
    ...recent.map((item) => ({ id: item.id, title: item.title, sourceMarkdown: item.sourceMarkdown })),
    ...(recent.some((item) => item.id === SAMPLE_ID || item.sourceMarkdown === SAMPLE_MARKDOWN)
      ? []
      : [{ id: SAMPLE_ID, title: titleFromMarkdown(SAMPLE_MARKDOWN), sourceMarkdown: SAMPLE_MARKDOWN }])
  ];
  const day = useTodayNumber();
  const quizDue = quizzesDueCount(quizzes, day);
  const totalDue = reviewSets.reduce((n, set) => n + dueCount(loadProgress(set.id), day), 0) + quizDue;

  // --- navigation -------------------------------------------------------------
  const openSetId = generationInput ? activeSetId : null;
  /** Where review's exit goes: the screen it was opened from. */
  const [reviewReturn, setReviewReturn] = useState<View>('home');
  const goTo = useCallback(
    (next: View, id: string | null = null) => {
      setImportOpen(false);
      if (next === 'set') {
        // Review may have rescheduled this set's cards.
        studyRef.current.reload();
      } else {
        // Leaving the set drops its pending request, so a late reply can't pull the learner back.
        invalidateInFlight();
        setBusy(null);
      }
      // A folder, note or quiz would need its id back; the library is close enough.
      if (next === 'review' && view !== 'review') setReviewReturn(view === 'folder' || view === 'note' || view === 'quiz' ? 'library' : view);
      // The page itself replaces the panel.
      if (next === 'ask') setAskOpen(false);
      setItemId(id);
      setView(next);
    },
    [invalidateInFlight, view]
  );
  const openReview = () => goTo('review');
  const closeReview = () => goTo(reviewReturn === 'set' && !openSetId ? 'home' : reviewReturn);
  const openMode = (next: Mode) => {
    setMode(next);
    setView('set');
    setEditingBlanks(false);
  };

  // Esc on a mode's page goes back to the set's home, unless the key belongs to a field or panel.
  const inMode = view === 'set' && mode !== 'overview';
  useEffect(() => {
    if (!inMode || paletteOpen || askOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], .assistant')) return;
      setMode('overview');
      setEditingBlanks(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inMode, paletteOpen, askOpen]);

  /** Show what a URL names: a screen, or a saved set (regenerated from its notes). */
  const openRoute = (route: Route, fromUrl = false) => {
    // Arriving from the address (Back, Forward, a pasted link), the entry being
    // shown may name a gone set or an old spelling of this screen. Rewrite it to
    // the canonical address in place: when the screen was already showing, the
    // route-sync effect below sees no change and would leave the stale address.
    const canonicalize = (hash: string) => {
      if (fromUrl && typeof window !== 'undefined' && location.hash !== hash) history.replaceState(null, '', hash);
    };
    if (route.view !== 'set') {
      if (route.view === 'settings') setSettingsSection(route.section ?? 'general');
      goTo(route.view, routeItem(route));
      // Settings sections and the old '#/chat' spelling are rewritten in place:
      // the route-sync effect would otherwise push the canonical address on top,
      // and Back would land on the old entry again and again.
      if (route.view === 'settings' || route.view === 'create') canonicalize(routeHash(route));
      return;
    }
    const routeSetId = canonicalSetId(recentRef.current, route.setId);
    if (routeSetId === openSetId) {
      goTo('set');
      setMode(route.mode);
      setEditingBlanks(false);
      canonicalize(routeHash({ view: 'set', setId: routeSetId, mode: route.mode }));
      return;
    }
    const sampleRow = route.setId === SAMPLE_ID ? recentRef.current.find((item) => item.sourceMarkdown === SAMPLE_MARKDOWN) : undefined;
    const savedRow = recentRef.current.find((item) => item.id === routeSetId) ?? sampleRow;
    const saved =
      savedRow ??
      (route.setId === SAMPLE_ID ? { sourceMarkdown: SAMPLE_MARKDOWN, difficulty: DEFAULT_DIFFICULTY, overrides: undefined } : null);
    if (!saved) {
      goTo('library');
      setNotice("That set isn't saved in this browser.");
      canonicalize('#/library');
      return;
    }
    // An old mode spelling ('#/set/<id>/notes') is rewritten in place, as when
    // the set was already showing above; otherwise the route sync pushes the
    // canonical address when the set opens, leaving a duplicate entry behind.
    if (savedRow) canonicalize(routeHash({ view: 'set', setId: savedRow.id, mode: route.mode }));
    void startQuiz(saved.sourceMarkdown, saved.difficulty, saved.overrides, route.mode, savedRow?.id);
  };
  const openRouteRef = useRef(openRoute);
  openRouteRef.current = openRoute;
  const openSettings = (section: SettingsSection) => {
    setSettingsSection(section);
    goTo('settings');
  };
  const openCreate = (from: typeof createFrom = {}) => {
    setCreateFrom(from);
    setAskOpen(false);
    goTo('create');
  };
  const openSet = (id: string) => (id === openSetId ? goTo('set') : openRoute({ view: 'set', setId: id, mode: 'overview' }));
  const openFolder = (id: string | null) => goTo(id ? 'folder' : 'library', id);
  const newNote = (folderId: string | null = null, body = '') => goTo('note', createNote({ body, folderId }).id);
  const newFolder = (name: string, parentId: string | null = null) => {
    const folder = createFolder(name, parentId);
    if (folder) openFolder(folder.id);
  };
  const newSet = () => {
    goTo('home');
    requestAnimationFrame(() => document.getElementById('feedback-input')?.focus());
  };
  /** Make or refresh the study set that belongs to a note, and open it. */
  const makeSetFromNote = async (note: Note) => {
    const markdown = noteMarkdown(note);
    const noteSetId = note.setId;
    const old = noteSetId ? recentRef.current.find((item) => item.id === canonicalSetId(recentRef.current, noteSetId)) : undefined;
    const same = old && old.sourceMarkdown === markdown;
    const setId = idForSource(recentRef.current, markdown, old?.id);
    // An identical set already saved elsewhere is reused where it is; only a new set goes in the note's folder.
    const isNew = !recentRef.current.some((item) => item.id === setId);
    if (!(await startQuiz(markdown, old?.difficulty ?? DEFAULT_DIFFICULTY, same ? old?.overrides : undefined, 'overview', setId))) return;
    if (!old && isNew) moveSets([setId], note.folderId);
    noteStore.change(note.id, (n) => ({ ...n, setId }));
  };
  /** Save what Make with AI made, then show it. */
  const saveMade = async (made: { title: string; folderId: string | null; notes?: string; cards?: CardPair[]; quiz?: QuizQuestion[] }) => {
    const { title, folderId } = made;
    const setId = made.cards?.length ? await saveCards(made.cards, title, folderId) : null;
    // saveCards already said why on screen; failing here keeps the result open to try again.
    if (made.cards?.length && !setId) throw new Error('The flashcards could not be saved.');
    const note = made.notes?.trim() ? createNote({ title, body: made.notes, folderId }) : null;
    const quiz = made.quiz?.length ? createQuiz({ title, questions: made.quiz, folderId }) : null;
    const saved = [note && 'notes', setId && 'flashcards', quiz && 'quiz'].filter(Boolean);
    if (!saved.length) return;
    const folder = folders.find((f) => f.id === folderId)?.name ?? 'your library';
    showToast({ text: `Saved ${saved.join(', ').replace(/, ([^,]*)$/, ' and $1')} to ${folder}.` });
    if (saved.length > 1) openFolder(folderId);
    else if (note) goTo('note', note.id);
    else if (quiz) goTo('quiz', quiz.id);
    else if (setId) openRouteRef.current({ view: 'set', setId, mode: 'overview' });
  };
  // What Ask AI's tools may read and write (AI-5, AI-6): the same data and paths the screens use.
  // Opening something again brings it back to Recent after Clear history, whichever way it was opened.
  useEffect(() => {
    const shown = view === 'set' ? openSetId : itemId;
    if (shown && pickUpHidden.includes(shown)) setPickUpHidden(pickUpHidden.filter((id) => id !== shown));
  }, [view, openSetId, itemId, pickUpHidden, setPickUpHidden]);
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
      setStarred: (setId, cardIds, starred) => {
        if (!exists(setId)) return false;
        updateStoredProgress(setId, (p) => ({
          ...p,
          starred: starred ? [...new Set([...p.starred, ...cardIds])] : p.starred.filter((id) => !cardIds.includes(id))
        }));
        if (openSetIdRef.current === setId) studyRef.current.reload();
        return true;
      },
      openRoute: (href) => {
        openRouteRef.current(parseRoute(href));
        return true;
      },
      setExamSettings: (kind, id, change) => {
        const apply = <T extends { examDate?: string; examCapacity?: number }>(row: T): T => {
          const next = { ...row };
          if (change.examDate === null) delete next.examDate;
          else if (change.examDate) next.examDate = change.examDate;
          if (change.examCapacity === null) delete next.examCapacity;
          else if (change.examCapacity !== undefined) next.examCapacity = change.examCapacity;
          return next;
        };
        if (kind === 'folder') {
          if (!folderStore.get(id)) return false;
          folderStore.change(id, (f) => apply(f));
          return true;
        }
        if (!exists(id)) return false;
        updateRecent((list) => list.map((row) => (row.id === id ? apply(row) : row)));
        return true;
      },
      setDifficulty: (setId, level) => {
        if (!exists(setId)) return false;
        updateRecent((list) => list.map((row) => (row.id === setId ? { ...row, difficulty: level } : row)));
        return true;
      },
      linkNoteToSet: (noteId, setId) => {
        if (noteStore.get(noteId)) noteStore.change(noteId, (n) => ({ ...n, setId }));
      }
    };
  }, []);

  /** Cards from AI, added to a set, which then opens in flashcards. */
  const addCardsAndStudy = (setId: string, cards: CardPair[]) => {
    void addCardsToSet(setId, cards).then(() => openRouteRef.current({ view: 'set', setId, mode: 'flashcards' }));
  };

  // A set named in the address when the page loads, other than the restored one.
  useEffect(() => {
    if (initialRoute.view === 'set' && canonicalSetId(recentRef.current, initialRoute.setId) !== initialSetId) openRouteRef.current(initialRoute);
    // Run once: later changes arrive through popstate.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Back and Forward (and edits to the address) move between screens.
  useEffect(() => {
    const onPop = () => openRouteRef.current(currentRoute(), true);
    window.addEventListener('popstate', onPop);
    // Hash-only navigation can happen while the asynchronous storage cache is
    // still loading; listening for both keeps an early address from being lost.
    window.addEventListener('hashchange', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('hashchange', onPop);
    };
  }, []);

  // Each screen gets its own history entry. A set gets its address once its notes are known.
  const routeKey =
    // "Not found" leaves the address as typed, so it can be checked or fixed.
    view === 'notfound'
      ? null
      : view === 'set'
        ? openSetId
          ? routeHash({ view: 'set', setId: openSetId, mode })
          : null
        : view === 'settings'
          ? routeHash({ view, section: settingsSection })
          : view === 'folder'
            ? routeHash({ view, folderId: itemId ?? '' })
            : view === 'note'
              ? routeHash({ view, noteId: itemId ?? '' })
              : view === 'quiz'
                ? routeHash({ view, quizId: itemId ?? '' })
                : routeHash({ view });
  const firstRouteSync = useRef(true);
  /** The next address replaces this one, so Back never returns to a page that is gone. */
  const replaceRoute = useRef(false);
  useEffect(() => {
    if (!routeKey || typeof window === 'undefined') return;
    const first = firstRouteSync.current;
    // A hash typed or navigated to while storage was loading is the user's
    // address, not a stale first render to overwrite. Follow it once instead
    // of replacing it back to Home.
    if (first && location.hash && location.hash !== routeKey) {
      const addressed = currentRoute();
      // Only a different route means the address changed while storage loaded.
      // The same route with a legacy or non-canonical spelling still belongs to
      // this render and is canonicalized below.
      if (JSON.stringify(addressed) !== JSON.stringify(initialRoute)) {
        openRouteRef.current(addressed);
        return;
      }
    }
    firstRouteSync.current = false;
    if (location.hash === routeKey || (!hasHash() && routeKey === '#/')) return;
    const replace = first || replaceRoute.current;
    replaceRoute.current = false;
    if (replace) history.replaceState(null, '', routeKey);
    else history.pushState(null, '', routeKey);
  }, [routeKey]);

  // --- render ---------------------------------------------------------------
  const hasExercise = Boolean(exercise);
  const isGenerating = busy === 'generating';
  const isGrading = busy === 'grading';
  const answeredPct = blanks.length ? (answeredCount / blanks.length) * 100 : 0;
  const quizTitle = generationInput ? titleFromMarkdown(generationInput.sourceMarkdown) : 'Current set';
  const modeLabel = labelForMode(mode);
  // A new screen (or study mode) usually unmounts the button that opened it;
  // when that strands focus on <body>, land on the main panel instead. A
  // screen that focuses its own first control wins: those effects run first.
  const screenRef = useRef({ view, itemId, mode });
  useEffect(() => {
    const prev = screenRef.current;
    screenRef.current = { view, itemId, mode };
    if (prev.view === view && prev.itemId === itemId && prev.mode === mode) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    document.getElementById('document-panel')?.focus({ preventScroll: false });
  }, [view, itemId, mode]);
  // The tab names the screen (and the folder, note, quiz or set on it), so
  // several open tabs can be told apart.
  useEffect(() => {
    let title = 'BlankLearn';
    if (view === 'library') title = 'Library · BlankLearn';
    else if (view === 'folder') title = `${folders.find((f) => f.id === itemId)?.name ?? 'Library'} · BlankLearn`;
    else if (view === 'note') {
      const found = notes.find((n) => n.id === itemId);
      title = `${found ? noteTitle(found) : 'Note'} · BlankLearn`;
    }
    else if (view === 'quiz') title = `${quizzes.find((q) => q.id === itemId)?.title ?? 'Quiz'} · BlankLearn`;
    else if (view === 'set' && openSetId) title = `${mode === 'overview' ? quizTitle : `${modeLabel} · ${quizTitle}`} · BlankLearn`;
    else if (view === 'review') title = 'Review · BlankLearn';
    else if (view === 'notfound') title = 'Page not found · BlankLearn';
    else if (view === 'dashboard') title = 'Dashboard · BlankLearn';
    else if (view === 'ask') title = 'Ask AI · BlankLearn';
    else if (view === 'create') title = 'Make with AI · BlankLearn';
    else if (view === 'settings') title = `${settingsSection === 'general' ? 'Settings' : SETTINGS_LABELS[settingsSection]} · BlankLearn`;
    document.title = title;
  }, [view, itemId, folders, notes, quizzes, openSetId, quizTitle, mode, modeLabel, settingsSection]);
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
  /** One new set holding the notes of several, titled after them. */
  const setsById = (ids: readonly string[]) => recent.filter((item) => ids.includes(item.id));
  const mergeSets = async (items: readonly RecentQuiz[]) => {
    const [first, second] = items;
    if (!first || !second) return;
    const title = items.length === 2 ? `${first.title} + ${second.title}` : `${first.title} + ${items.length - 1} more`;
    const notes = [`# ${title}`, ...items.map((item) => item.sourceMarkdown.trim())].join('\n\n');
    if (byteLength(notes) > MAX_SOURCE_BYTES) {
      setErrorOperation('upload');
      setError('Those sets make more than 100 KB of notes together. Merge fewer.');
      return;
    }
    // Merging the same sets again finds the merged set already saved: open it
    // as it is, keeping the hand edits and settings made on it since.
    const already = recentRef.current.find((item) => item.id === idForSource(recentRef.current, notes));
    if (already) {
      showToast({ text: 'Those sets are already merged, so the merged set is open.' });
      void startQuiz(notes, already.difficulty, already.overrides, 'overview', already.id);
      return;
    }
    // Carry each source set's hand edits into the merged set, which starts
    // with no progress of its own. The server supplies each source's cards
    // with and without its edits; that pair is all the derivation needs.
    // A source with no cards (every card deleted, or none extractable) is
    // empty data, not a failure: /api/cards answers it with that code.
    const fetchCardsOrEmpty = async (source: { sourceMarkdown: string; edits?: CardEdits }) => {
      try {
        return (await fetchCards(source)).cards;
      } catch (err) {
        if (err instanceof ApiError && err.code === 'NO_ELIGIBLE_CANDIDATES') return [];
        throw err;
      }
    };
    const sources = [];
    let carryFailed = false;
    for (const item of items) {
      try {
        const sourceEdits = loadProgress(item.id).edits;
        const hasEdits = Boolean(sourceEdits.changed || sourceEdits.deleted?.length || sourceEdits.added?.length);
        const extracted = await fetchCardsOrEmpty({ sourceMarkdown: item.sourceMarkdown });
        const effective = hasEdits
          ? await fetchCardsOrEmpty({ sourceMarkdown: item.sourceMarkdown, edits: sourceEdits })
          : extracted;
        sources.push({ extracted, effective });
      } catch {
        carryFailed = true;
      }
    }
    const edits = mergedEdits(sources);
    const mergedSetId = idForSource(recentRef.current, notes);
    if (edits.added?.length || edits.deleted?.length) {
      updateStoredProgress(mergedSetId, (p) => ({ ...p, edits }));
    }
    if (carryFailed) {
      showToast({ text: 'Merged the sets, but hand edits could not be carried over.' });
    }
    void startQuiz(notes, first.difficulty, undefined, 'overview', mergedSetId);
  };
  const exportSets = (items: readonly RecentQuiz[]) => {
    const notes = items.map((item) => item.sourceMarkdown.trim()).join('\n\n---\n\n');
    const name = items.length === 1 && items[0] ? `${fileStem(items[0].title)}.md` : `blanklearn-${items.length}-sets.md`;
    if (downloadTextFile(name, `${notes}\n`)) showToast({ text: `Downloaded ${name}.` });
  };

  // Built only while the palette is open.
  const commands: Command[] = paletteOpen
    ? [
        { id: 'go-home', label: 'Home', group: 'Go to', keywords: 'new set paste notes quiz', run: () => goTo('home') },
        { id: 'go-ask', label: 'Ask AI', group: 'Go to', keywords: 'chat assistant', run: () => goTo('ask') },
        { id: 'go-create', label: 'Make with AI', group: 'Go to', keywords: 'create generate', run: () => openCreate() },
        { id: 'go-dashboard', label: 'Dashboard', group: 'Go to', keywords: 'streak goal stats', run: () => goTo('dashboard') },
        { id: 'go-library', label: 'Library', group: 'Go to', hint: recent.length ? `${recent.length} sets` : undefined, run: () => goTo('library') },
        { id: 'go-review', label: 'Review', group: 'Go to', hint: totalDue ? `${totalDue} due` : undefined, run: openReview },
        ...folders.map((f) => ({ id: `folder-${f.id}`, label: f.name, group: 'Folders', run: () => openFolder(f.id) })),
        ...notes.map((n) => ({ id: `note-${n.id}`, label: noteTitle(n), group: 'Notes', run: () => goTo('note', n.id) })),
        ...quizzes.map((q) => ({ id: `quiz-${q.id}`, label: q.title, group: 'Quizzes', run: () => goTo('quiz', q.id) })),
        ...recent.flatMap((item) => [
          { id: `set-${item.id}`, label: item.title, group: 'Sets', run: () => openRoute({ view: 'set', setId: item.id, mode: 'overview' }) },
          ...MODES.map((m) => ({
            id: `set-${item.id}-${m.id}`,
            label: `${item.title} · ${m.label.toLowerCase()}`,
            group: 'Sets',
            typed: true,
            run: () => openRoute({ view: 'set', setId: item.id, mode: m.id })
          }))
        ]),
        { id: 'new-note', label: 'New note', group: 'Actions', keywords: 'write', run: () => newNote() },
        { id: 'ask', label: 'Ask AI in the side panel', group: 'Actions', hint: `${MOD_KEY}J`, run: () => setAskOpen(true) },
        {
          id: 'import',
          label: 'Import set',
          group: 'Actions',
          keywords: 'csv quizlet anki spreadsheet',
          run: () => {
            goTo('library');
            setImportOpen(true);
          }
        },
        { id: 'sample', label: 'Start the sample', group: 'Actions', keywords: 'biology demo', run: () => void startQuiz(SAMPLE_MARKDOWN, DEFAULT_DIFFICULTY) },
        {
          id: 'theme',
          label: theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme',
          group: 'Actions',
          keywords: 'dark light mode appearance',
          run: toggleTheme
        },
        ...(appearance === 'system'
          ? []
          : [
              {
                id: 'theme-system',
                label: 'Use the system theme',
                group: 'Actions',
                keywords: 'dark light mode appearance auto device',
                run: () => setAppearance('system')
              }
            ]),
        ...SETTINGS_SECTIONS.map((section) => ({
          id: `settings-${section}`,
          label: SETTINGS_LABELS[section],
          group: 'Settings',
          keywords: 'settings preferences',
          run: () => openSettings(section)
        }))
      ]
    : [];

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
