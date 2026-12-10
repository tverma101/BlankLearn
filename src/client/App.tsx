import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type {
  BlankMetadata,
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
import ImportPanel from './components/ImportPanel';
import FocusTimer from './components/FocusTimer';
import NavIcon, { type IconName } from './components/NavIcon';
import CommandPalette, { type Command } from './components/CommandPalette';
import EmptyState from './components/EmptyState';
import HoverCard, { SetPeek } from './components/HoverCard';
import ProgressRing from './components/ProgressRing';
import Toast, { useToast } from './components/Toast';
import type { AskRequest } from './components/Assistant';
import { summarizeActivity } from './activity';
import { loadSettings, saveSettings, type Appearance, type Settings as SettingsValue } from './settings';
import Review, { type ReviewSet } from './components/Review';
import { cardsForAnswers, dueCount, recordOutcomes, today } from './progress';
import { LIBRARY_SORT_KEY, LIBRARY_SORTS, readLibrarySort, sortLibrary, type LibrarySort } from './librarySort';
import { byteLength, MAX_SOURCE_BYTES, readNotesFile, withFileTitle } from './readNotes';

// Kept as an App export for existing callers and tests.
export { readNotesFile };
import ScorePanel from './components/ScorePanel';
import { formatTenths } from './components/Match';
import { DROPPED_EDITS_NOTICE, MODES, MODE_COLOR, ModeGrid, SetCardList, StudyMode, modeLabel as labelForMode, useStudySet, type Mode, type StudySetState } from './components/StudySet';
import PrivacyNote from './components/PrivacyNote';
import { enabledConnections } from './ai/connections';
import type { AskContext } from './ai/ask';
import { currentRoute, routeHash, SETTINGS_LABELS, SETTINGS_SECTIONS, type Route, type SettingsSection } from './route';
import { addAttempt, clearAllProgress, clearProgress, loadProgress, mergeProgress, saveProgress, updateStoredProgress, type SetProgress } from './studyStore';
import { TOP_BOX, type ReviewOutcome } from '../core/review';
import { buildAnkiClozeText, buildAnkiTsv, copyText, downloadTextFile } from './exportAnki';
import { SAMPLE_MARKDOWN } from './sample';
import { loadSession, saveSession, type StoredSetAnswers } from './storage';
import { buildFullBackup } from './backup';
import { persist, retryUnsaved, unsavedEntries, useSaveProblem } from './saveHealth';
import {
  diffRecent,
  loadPickUpHidden,
  loadRecent,
  mergeRecent,
  readRecent,
  RECENT_KEY,
  recentIdFor,
  recordRecentScore,
  PICK_UP_HIDDEN_KEY,
  serializeRecent,
  titleFromMarkdown,
  upsertRecent,
  type RecentQuiz
} from './recent';

// Screens most visits never open load on demand, keeping the first screen's download small.
const Assistant = lazy(() => import('./components/Assistant'));
const ClozeDocument = lazy(() => import('./components/ClozeDocument'));
const Create = lazy(() => import('./components/Create'));
const Dashboard = lazy(() => import('./components/Dashboard'));
const Settings = lazy(() => import('./components/Settings'));

/** Rows in the first screen's "pick up" list; the library shows every saved set. */
const PICK_UP_ROWS = 5;

const DEFAULT_DIFFICULTY = 45;
/** Pasting fewer words than this into the empty box just fills it, without generating. */
const AUTO_GENERATE_MIN_WORDS = 12;
/** Phones and tablets: no keyboard shortcuts or drag-and-drop to mention, and no autofocused keyboard. */
const COARSE_POINTER =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
const MOD_KEY =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘' : 'Ctrl';

export function describeDifficulty(value: number): { label: string } {
  if (value < 20) return { label: 'Gentle' };
  if (value < 45) return { label: 'Steady' };
  if (value < 70) return { label: 'Focused' };
  if (value < 90) return { label: 'Demanding' };
  return { label: 'Expert' };
}

const SAMPLE_ID = recentIdFor(SAMPLE_MARKDOWN);
/** Answers to carry over when only the blanks change (UX-1). */
type KeepAnswers = { blanks: readonly BlankMetadata[]; answers: Readonly<Record<string, string>> };
const NOTES_FILE_ACCEPT =
  '.md,.markdown,.txt,.pdf,.docx,text/plain,text/markdown,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function formatRecentDate(updatedAt: number, now = Date.now()): string {
  const day = 24 * 60 * 60 * 1000;
  const startOfToday = new Date(now).setHours(0, 0, 0, 0);
  if (updatedAt >= startOfToday) return 'Today';
  if (updatedAt >= startOfToday - day) return 'Yesterday';
  return new Date(updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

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

type View = 'home' | 'set' | 'library' | 'review' | 'dashboard' | 'create' | 'settings';
const hasHash = () => typeof location !== 'undefined' && location.hash.length > 1;

type Theme = Exclude<Appearance, 'system'>;
const APPEARANCE_KEY = 'blanklearn:appearance';
/** Before "system" existed every visit saved its theme here, so only an explicit "light" carries over. */
const LEGACY_THEME_KEY = 'blanklearn:theme';
const THEME_COLOR: Record<Theme, string> = { dark: '#0a0e0c', light: '#ffffff' };

function readAppearance(): Appearance {
  try {
    const store = globalThis.localStorage;
    const saved = store?.getItem(APPEARANCE_KEY);
    if (saved === 'dark' || saved === 'light' || saved === 'system') return saved;
    const legacy = store?.getItem(LEGACY_THEME_KEY);
    if (legacy !== null && legacy !== undefined) {
      store?.removeItem(LEGACY_THEME_KEY);
      if (legacy === 'light') {
        store?.setItem(APPEARANCE_KEY, 'light');
        return 'light';
      }
    }
  } catch {
    // Storage can be unavailable (private mode); use the default.
  }
  return 'light';
}

/** The chosen appearance (system, dark or light), the theme it resolves to now, and setters. */
function useTheme(): { appearance: Appearance; theme: Theme; setAppearance: (next: Appearance) => void; toggle: () => void } {
  const [appearance, setAppearanceState] = useState<Appearance>(readAppearance);
  const systemLight = useMediaQuery('(prefers-color-scheme: light)');
  const theme: Theme = appearance === 'system' ? (systemLight ? 'light' : 'dark') : appearance;
  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[theme]);
  }, [theme]);
  const setAppearance = useCallback((next: Appearance) => {
    setAppearanceState(next);
    try {
      globalThis.localStorage?.setItem(APPEARANCE_KEY, next);
    } catch {
      // Storage can be unavailable (private mode); the choice still applies for this visit.
    }
  }, []);
  const toggle = useCallback(() => setAppearance(theme === 'dark' ? 'light' : 'dark'), [setAppearance, theme]);
  return { appearance, theme, setAppearance, toggle };
}

const RAIL_KEY = 'blanklearn:rail';

/** Sidebar open/closed, remembered across visits. Open by default. */
function useRailOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState<boolean>(() => {
    try {
      return globalThis.localStorage?.getItem(RAIL_KEY) !== 'closed';
    } catch {
      return true;
    }
  });
  const update = useCallback((next: boolean) => {
    setOpen(next);
    try {
      if (next) globalThis.localStorage?.removeItem(RAIL_KEY);
      else globalThis.localStorage?.setItem(RAIL_KEY, 'closed');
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

export default function App() {
  const [initialRoute] = useState<Route>(currentRoute);
  // An address naming another set wins over the restored session.
  const [initialSession] = useState(() => {
    const saved = loadSession();
    const savedId = saved?.generationInput ? recentIdFor(saved.generationInput.sourceMarkdown) : null;
    return initialRoute.view === 'set' && savedId !== initialRoute.setId ? null : saved;
  });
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
  const [recent, setRecent] = useState<RecentQuiz[]>(() => loadRecent());
  const [settings, setSettingsState] = useState<SettingsValue>(loadSettings);
  const updateSettings = useCallback((next: SettingsValue) => {
    setSettingsState(next);
    saveSettings(next);
  }, []);
  const [librarySearch, setLibrarySearch] = useState('');
  const [librarySort, setLibrarySortState] = useState<LibrarySort>(readLibrarySort);
  const setLibrarySort = (next: LibrarySort) => {
    setLibrarySortState(next);
    try {
      localStorage.setItem(LIBRARY_SORT_KEY, next);
    } catch {
      // A private window may refuse storage; the order still applies for this visit.
    }
  };
  const [settingsSection, setSettingsSection] = useState<SettingsSection>(
    initialRoute.view === 'settings' ? (initialRoute.section ?? 'general') : 'general'
  );
  /** The set Create starts from, when opened from a set. */
  const [createFrom, setCreateFrom] = useState<string | null>(null);
  const [askOpen, setAskOpen] = useState(false);
  const [askRequest, setAskRequest] = useState<AskRequest | null>(null);
  /** Text on the first screen, kept apart from the open set's notes. */
  const [draft, setDraft] = useState(
    initialSession?.draftMarkdown ?? (initialSession?.exercise ? '' : initialSession?.sourceMarkdown ?? '')
  );
  const [dragging, setDragging] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  // Where the learner is. The open set stays in memory while they visit other
  // screens, so Back (or the set in the sidebar) returns to it with answers intact.
  const initialSetId = initialSession?.generationInput ? recentIdFor(initialSession.generationInput.sourceMarkdown) : null;
  const [mode, setMode] = useState<Mode>(() =>
    initialRoute.view === 'set' && initialRoute.setId === initialSetId ? initialRoute.mode : 'blanks'
  );
  const [view, setView] = useState<View>(() => {
    if (initialRoute.view === 'home' && !hasHash()) return initialSession?.exercise ? 'set' : 'home';
    return initialRoute.view;
  });
  const libraryOpen = view === 'library';
  const reviewOpen = view === 'review';
  const [importOpen, setImportOpen] = useState(false);
  const [editingBlanks, setEditingBlanks] = useState(false);
  const [blankUndo, setBlankUndo] = useState<Array<ManualOverrides | undefined>>([]);
  const [blankText, setBlankText] = useState('');
  const [blankMessage, setBlankMessage] = useState<string | null>(null);
  /** Library rows ticked for a bulk action. */
  const [selected, setSelected] = useState<string[]>([]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [toast, showToast, dismissToast] = useToast();
  const fileInput = useRef<HTMLInputElement | null>(null);
  /** Set when the browser refused a write (#193); stays until everything is saved. */
  const saveProblem = useSaveProblem();
  const [retryFailed, setRetryFailed] = useState(false);
  const saveStatusRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!saveProblem) setRetryFailed(false);
  }, [saveProblem]);
  const exportUnsavedBackup = () => {
    const day = new Date().toISOString().slice(0, 10);
    const ok = downloadTextFile(`blanklearn-backup-${day}.json`, buildFullBackup(new Date(), undefined, unsavedEntries()));
    showToast({ text: ok ? 'Backup downloaded.' : 'The browser blocked the download.' });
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
  // A clean cards load clears only the dropped-edits warning, never other notices.
  const study = useStudySet(generationInput?.sourceMarkdown ?? null, (message) =>
    setNotice((prev) => (message === null ? (prev === DROPPED_EDITS_NOTICE ? null : prev) : message))
  );

  // --- persistence -------------------------------------------------------
  useEffect(() => {
    saveSession({
      sourceMarkdown: exercise ? source : draft,
      difficulty,
      generationInput,
      exercise,
      answers,
      answersBySet,
      draftMarkdown: draft,
      grade,
      retryBlankIds: retryIds
    });
  }, [source, draft, difficulty, generationInput, exercise, answers, answersBySet, grade, retryIds]);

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


  const clearFeedback = useCallback(() => {
    setDraft('');
    setError(null);
    setErrorOperation(null);
    setNotice(null);
  }, []);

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

  const pickUp = useMemo(() => recent.filter((item) => !pickUpHidden.includes(item.id)), [recent, pickUpHidden]);

  /** Empty Pick up only: saved sets, their progress, the open set and the draft stay. */
  const clearPickUp = useCallback(() => {
    const before = pickUpHidden;
    setPickUpHidden([...new Set([...before, ...recent.map((item) => item.id)])]);
    // The cleared list goes, so hand focus to the notes box.
    document.getElementById('feedback-input')?.focus();
    showToast({ text: 'Cleared Pick up. Your sets are still in the Library.', undo: () => setPickUpHidden(before) });
  }, [pickUpHidden, recent, setPickUpHidden, showToast]);

  /** Settings' "Delete all sets and progress": no Undo, so Settings confirms first. */
  const deleteAllSets = useCallback(() => {
    const ids = recentRef.current.map((item) => item.id);
    ids.forEach(clearProgress);
    clearAllProgress();
    updateRecent(() => []);
    setSelected([]);
    setPickUpHidden([]);
    setAnswersBySet({});
    answersBySetRef.current = {};
    // The open set was one of them: close it so it isn't restored or studied into new progress. The draft stays.
    if (generationInput && ids.includes(recentIdFor(generationInput.sourceMarkdown))) {
      resetExercise();
      setSource('');
    }
  }, [updateRecent, setPickUpHidden, generationInput, resetExercise]);

  /** Delete sets right away; the toast's Undo brings them back with their progress. */
  const deleteSets = useCallback(
    (ids: readonly string[]) => {
      if (!ids.length) return;
      const restoreSets = snapshotSets(ids);
      // The open set is one of them: close it now so it isn't restored on reload
      // or studied into new progress (as in deleteAllSets), and let Undo reopen
      // it exactly as it was. The draft stays, as when deleting all sets.
      const openId = generationInput ? recentIdFor(generationInput.sourceMarkdown) : null;
      const closesOpen = openId !== null && ids.includes(openId);
      const session = { source, difficulty, generationInput, exercise, answers, answersBySet, grade, retryIds, mode, editingBlanks, blankUndo, editingSource };
      const undo = () => {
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
      setSelected((list) => list.filter((id) => !ids.includes(id)));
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
  // An upload borrows the draft slot so a failed start keeps its text; this
  // remembers the draft that was there so a successful start can put it back.
  const uploadedStash = useRef<{ text: string; prev: string } | null>(null);
  const handleGenerate = useCallback(async (
    text: string = source,
    level: number = difficulty,
    overrides?: ManualOverrides,
    keep?: KeepAnswers,
    replaceSetId?: string,
    restoreAnswers?: StoredSetAnswers
  ): Promise<boolean> => {
    lastGenerate.current = [text, level, overrides, keep, lastGenerate.current[4], replaceSetId];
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
          exerciseId: `empty-${recentIdFor(text)}`,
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
      const stash = uploadedStash.current;
      setDraft((current) => (current === text ? (stash?.text === text ? stash.prev : '') : current));
      if (stash?.text === text) uploadedStash.current = null;
      const entry = { sourceMarkdown: text, difficulty: level, blankCount: generated.blanks.length, overrides: input.overrides };
      const newId = recentIdFor(text);
      if (replaceSetId && replaceSetId !== newId) {
        // Edit-notes regenerate: the edited notes replace the open set
        // instead of duplicating it, and the set's progress moves with them.
        saveProgress(newId, loadProgress(replaceSetId));
        clearProgress(replaceSetId);
        // The old set is gone; its stored answers must not linger under the old id.
        setAnswersBySet((prev) => {
          if (!(replaceSetId in prev)) return prev;
          const next = { ...prev };
          delete next[replaceSetId];
          return next;
        });
        updateRecent((list) => upsertRecent(list.filter((r) => r.id !== replaceSetId), entry, Date.now()));
      } else {
        updateRecent((list) => upsertRecent(list, entry, Date.now()));
      }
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

  /** Open notes as a set: new notes start in blanks, saved sets reopen on their home. */
  const startQuiz = useCallback(
    (text: string, level: number = difficulty, overrides?: ManualOverrides, openMode: Mode = 'blanks') => {
      // Switching sets keeps the outgoing set's unfinished answers, and
      // brings back the incoming set's, when it has any stored. Clearing every
      // answer drops the stored copy too, so cleared answers stay cleared.
      const outgoing = generationInputRef.current;
      if (outgoing && exerciseRef.current) {
        const outgoingId = recentIdFor(outgoing.sourceMarkdown);
        const hasAny = Object.values(answersRef.current).some((v) => v !== '');
        const entry: StoredSetAnswers = { answers: answersRef.current, blanks: exerciseRef.current.blanks };
        setAnswersBySet((prev) => {
          const next = { ...prev };
          if (hasAny) next[outgoingId] = entry;
          else delete next[outgoingId];
          return next;
        });
        const nextRef = { ...answersBySetRef.current };
        if (hasAny) nextRef[outgoingId] = entry;
        else delete nextRef[outgoingId];
        answersBySetRef.current = nextRef;
      }
      const restoreAnswers = answersBySetRef.current[recentIdFor(text)];
      resetExercise();
      setSource(text);
      setDifficulty(level);
      setView('set');
      setMode(openMode);
      const opened = handleGenerate(text, level, overrides, undefined, undefined, restoreAnswers);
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
        generationInput ? recentIdFor(generationInput.sourceMarkdown) : undefined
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
      // Keep the extracted text in the New set draft, so a failed generate
      // leaves it editable and copyable instead of losing it. The draft that
      // was there is stashed and restored once a start succeeds.
      uploadedStash.current = { text, prev: draft };
      setDraft(text);
      void startQuiz(text);
    },
    [startQuiz, draft]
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
      updateRecent((list) =>
        recordRecentScore(
          list,
          generationInput.sourceMarkdown,
          { correct: result.score.correct, total: result.score.total },
          Date.now()
        )
      );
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
      const openId = recentIdFor(openInput.sourceMarkdown);
      setAnswersBySet((prev) => {
        if (!(openId in prev)) return prev;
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
  /** Save cards as a set and open it in flashcards; the new set's id, or null when it couldn't be made. */
  const importSet = useCallback(
    async (pairs: CardPair[], title: string): Promise<string | null> => {
      const notes = notesFromCards(title || 'Imported cards', pairs);
      if (byteLength(notes) > MAX_SOURCE_BYTES) {
        setErrorOperation('upload');
        setError('Those cards make more than 100 KB of notes. Split them into smaller sets.');
        return null;
      }
      // Cards the notes don't produce on their own are kept as added cards.
      let made: string[] = [];
      try {
        made = (await fetchCards({ sourceMarkdown: notes })).cards.map((c) => plainTerm(c.term));
      } catch {
        made = [];
      }
      const have = new Set(made);
      // The set keeps at most MAX_CARDS cards; extras past that are dropped on save.
      const missing = fitFreshCards(pairs, have, made.length).fresh;
      if (missing.length) updateStoredProgress(recentIdFor(notes), (p) => ({ ...p, edits: addCards(p.edits, missing) }));
      setImportOpen(false);
      return (await startQuiz(notes, difficulty, undefined, 'flashcards')) ? recentIdFor(notes) : null;
    },
    [startQuiz, difficulty]
  );

  /** Cards from the AI chat, added to a saved set; cards the set already has are skipped. */
  const addCardsToSet = useCallback(async (setId: string, pairs: CardPair[]): Promise<AddResult | null> => {
    const saved = recent.find((item) => item.id === setId);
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
    if (setId === (generationInput ? recentIdFor(generationInput.sourceMarkdown) : null)) studyRef.current.reload();
    return { added: fresh.length, skipped, overflow, before, after };
  }, [recent, generationInput, showToast]);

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

  /** Notes written by AI become a set like pasted notes. */
  const createNotesSet = useCallback(
    (markdown: string) => {
      if (byteLength(markdown) > MAX_SOURCE_BYTES) {
        setErrorOperation('upload');
        setError('Those notes are more than 100 KB. Ask for shorter notes.');
        return;
      }
      void startQuiz(markdown);
    },
    [startQuiz]
  );

  const restoreBackup = useCallback(
    (backup: SetBackup) => {
      if (byteLength(backup.sourceMarkdown) > MAX_SOURCE_BYTES) {
        setErrorOperation('upload');
        setError('That backup holds more than 100 KB of notes.');
        return;
      }
      updateStoredProgress(recentIdFor(backup.sourceMarkdown), (p) => ({
        ...(backup.progress ? mergeProgress(p, backup.progress) : p),
        edits: backup.edits
      }));
      setImportOpen(false);
      void startQuiz(backup.sourceMarkdown, backup.difficulty, backup.overrides, 'flashcards');
    },
    [startQuiz]
  );

  // --- review across sets (PRD-3) ---------------------------------------------
  const reviewSets: ReviewSet[] = [
    ...recent.map((item) => ({ id: item.id, title: item.title, sourceMarkdown: item.sourceMarkdown })),
    ...(recent.some((item) => item.id === SAMPLE_ID)
      ? []
      : [{ id: SAMPLE_ID, title: titleFromMarkdown(SAMPLE_MARKDOWN), sourceMarkdown: SAMPLE_MARKDOWN }])
  ];
  const day = today();
  const totalDue = reviewSets.reduce((n, set) => n + dueCount(loadProgress(set.id), day), 0);

  // --- navigation -------------------------------------------------------------
  const openSetId = generationInput ? recentIdFor(generationInput.sourceMarkdown) : null;
  /** Where review's exit goes: the screen it was opened from. */
  const [reviewReturn, setReviewReturn] = useState<View>('home');
  const goTo = useCallback(
    (next: View) => {
      setSelected([]);
      setImportOpen(false);
      if (next === 'set') {
        // Review may have rescheduled this set's cards.
        studyRef.current.reload();
      } else {
        // Leaving the set drops its pending request, so a late reply can't pull the learner back.
        invalidateInFlight();
        setBusy(null);
      }
      if (next === 'review' && view !== 'review') setReviewReturn(view);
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
  const openRoute = (route: Route) => {
    if (route.view !== 'set') {
      if (route.view === 'settings') setSettingsSection(route.section ?? 'general');
      goTo(route.view);
      return;
    }
    if (route.setId === openSetId) {
      goTo('set');
      setMode(route.mode);
      setEditingBlanks(false);
      return;
    }
    const saved =
      recent.find((item) => item.id === route.setId) ??
      (route.setId === SAMPLE_ID ? { sourceMarkdown: SAMPLE_MARKDOWN, difficulty: DEFAULT_DIFFICULTY, overrides: undefined } : null);
    if (!saved) {
      goTo('library');
      setNotice("That set isn't saved in this browser.");
      return;
    }
    void startQuiz(saved.sourceMarkdown, saved.difficulty, saved.overrides, route.mode);
  };
  const openRouteRef = useRef(openRoute);
  openRouteRef.current = openRoute;
  const openSettings = (section: SettingsSection) => {
    setSettingsSection(section);
    goTo('settings');
  };
  const openCreate = (setId: string | null) => {
    setCreateFrom(setId);
    setAskOpen(false);
    goTo('create');
  };
  // What Ask AI's tools may read and write (AI-5, AI-6): the same data and paths the screens use.
  // Opening a set again brings it back to Pick up after Clear history, whichever way it was opened.
  useEffect(() => {
    if (view === 'set' && openSetId && pickUpHidden.includes(openSetId)) setPickUpHidden(pickUpHidden.filter((id) => id !== openSetId));
  }, [view, openSetId, pickUpHidden, setPickUpHidden]);
  const openSetIdRef = useRef(openSetId);
  openSetIdRef.current = openSetId;
  const goalRef = useRef(settings.dailyGoal);
  goalRef.current = settings.dailyGoal;
  // A reply can run for a while: its tools always call the latest app functions, which see sets made since it started.
  const latest = useRef({ importSet, addCardsToSet, startQuiz, goTo, deleteSets, showToast });
  latest.current = { importSet, addCardsToSet, startQuiz, goTo, deleteSets, showToast };
  const assistantTools = useMemo<AppTools>(() => {
    const exists = (id: string) => recentRef.current.some((s) => s.id === id);
    return {
      sets: () => recentRef.current,
      progress: loadProgress,
      cards: async (set, progress) => (await fetchCards({ sourceMarkdown: set.sourceMarkdown, edits: progress.edits })).cards,
      today,
      dailyGoal: () => goalRef.current,
      createSet: async (cards, title) => {
        const id = recentIdFor(notesFromCards(title || 'Imported cards', cards));
        const created = !exists(id);
        const setId = await latest.current.importSet(cards, title);
        if (!setId) throw new Error('The set could not be made. The learner sees why on screen.');
        return { setId, created };
      },
      addCards: async (setId, cards) => {
        const result = await latest.current.addCardsToSet(setId, cards);
        if (!result) throw new Error(`No saved set has the id ${setId}.`);
        return result;
      },
      createNotesSet: async (markdown) => {
        const created = !exists(recentIdFor(markdown));
        if (!(await latest.current.startQuiz(markdown))) throw new Error('Those notes could not be turned into a set. The learner sees why on screen.');
        return { setId: recentIdFor(markdown), created };
      },
      undoCreate: (setId) => {
        if (!exists(setId) || loadProgress(setId).attempts.length) return false;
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
      }
    };
  }, []);

  /** Cards from AI, added to a set, which then opens in flashcards. */
  const addCardsAndStudy = (setId: string, cards: CardPair[]) => {
    void addCardsToSet(setId, cards).then(() => openRouteRef.current({ view: 'set', setId, mode: 'flashcards' }));
  };

  // A set named in the address when the page loads, other than the restored one.
  useEffect(() => {
    if (initialRoute.view === 'set' && initialRoute.setId !== initialSetId) openRouteRef.current(initialRoute);
    // Run once: later changes arrive through popstate.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Back and Forward (and edits to the address) move between screens.
  useEffect(() => {
    const onPop = () => openRouteRef.current(currentRoute());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // Each screen gets its own history entry. A set gets its address once its notes are known.
  const routeKey =
    view === 'set'
      ? openSetId
        ? routeHash({ view: 'set', setId: openSetId, mode })
        : null
      : view === 'settings'
        ? routeHash({ view, section: settingsSection })
        : routeHash({ view });
  const firstRouteSync = useRef(true);
  useEffect(() => {
    if (!routeKey || typeof window === 'undefined') return;
    const first = firstRouteSync.current;
    firstRouteSync.current = false;
    if (location.hash === routeKey || (!hasHash() && routeKey === '#/')) return;
    if (first) history.replaceState(null, '', routeKey);
    else history.pushState(null, '', routeKey);
  }, [routeKey]);

  // --- render ---------------------------------------------------------------
  const hasExercise = Boolean(exercise);
  const isGenerating = busy === 'generating';
  const isGrading = busy === 'grading';
  const answeredPct = blanks.length ? (answeredCount / blanks.length) * 100 : 0;
  const quizTitle = generationInput ? titleFromMarkdown(generationInput.sourceMarkdown) : 'Current set';
  const modeLabel = labelForMode(mode);
  const showSet = view === 'set' && hasExercise && !isGenerating;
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
  const setMeta = [
    `${wordCount(generationInput?.sourceMarkdown ?? '')} words`,
    cardCount === null ? null : `${cardCount} ${cardCount === 1 ? 'card' : 'cards'}`,
    cardCount ? `${masteredCount} mastered` : null,
    study.progress.testBest === null ? null : `test best ${study.progress.testBest}%`,
    study.progress.matchBest === null ? null : `match best ${formatTenths(study.progress.matchBest)}`
  ]
    .filter(Boolean)
    .join(' · ');
  const optionsToggle = (
    <button
      type="button"
      className="btn btn-link"
      onClick={() => setOptionsOpen((open) => !open)}
      aria-expanded={optionsOpen}
      aria-controls="quiz-options"
    >
      Difficulty: {diff.label}
    </button>
  );

  const optionsPanel = optionsOpen && (
    <section id="quiz-options" className="options-panel" aria-label="Blank options">
      <label className="chip" htmlFor="difficulty-slider">
        Difficulty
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
        aria-valuetext={`${diff.label}, ${difficulty} of 100`}
        style={{ ['--fill' as string]: `${difficulty}%` }}
      />
      <span className="difficulty-value">{diff.label}</span>
    </section>
  );

  const draftWords = wordCount(draft);
  /** The first screen's box (a new set) or the open set's notes editor. */
  const notesTextarea = (kind: 'draft' | 'source') => {
    const isDraft = kind === 'draft';
    const value = isDraft ? draft : source;
    return (
      <textarea
        id="feedback-input"
        className={isDraft ? 'dropzone-input' : 'feedback-input'}
        value={value}
        autoFocus={isDraft && !COARSE_POINTER}
        onChange={(event) => {
          (isDraft ? setDraft : setSource)(event.target.value);
          if (notice) setNotice(null);
        }}
        onPaste={(event) => {
          // Paste is the main entry point: pasting into an empty box generates immediately.
          if (!isDraft || value.trim() || isGenerating) return;
          // Normalise newlines the way the textarea would, so the exercise isn't flagged as edited.
          const pasted = event.clipboardData.getData('text').replace(/\r\n?/g, '\n');
          if (wordCount(pasted) < AUTO_GENERATE_MIN_WORDS) return;
          event.preventDefault();
          setDraft(pasted);
          void startQuiz(pasted);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            if (isDraft) void startQuiz(draft);
            else void regenerateOpenSet();
          }
        }}
        placeholder={isDraft ? 'Paste notes here' : undefined}
        rows={isDraft ? 5 : 8}
        aria-describedby="feedback-hint"
        spellCheck={false}
      />
    );
  };

  const dropzone = (
    <section
      className={`dropzone${dragging ? ' is-dragging' : ''}`}
      aria-label="Add notes"
      onDragOver={(event) => {
        if (!Array.from(event.dataTransfer?.types ?? []).includes('Files')) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        const file = event.dataTransfer?.files?.[0];
        if (!file) return;
        event.preventDefault();
        setDragging(false);
        void handleNotesFile(file);
      }}
    >
      <label className="sr-only" htmlFor="feedback-input">
        Your notes
      </label>
      {notesTextarea('draft')}
      <div className="dropzone-foot">
        <p id="feedback-hint" className="meta">
          {draft.trim() ? (
            <>
              {draftWords} {draftWords === 1 ? 'word' : 'words'}
              <span className="kbd-hint">
                {' '}
                · <kbd>{MOD_KEY}</kbd>
                <kbd>Enter</kbd> to start
              </span>
            </>
          ) : COARSE_POINTER ? (
            <>Paste notes, or choose a .md, .txt, .pdf or .docx file</>
          ) : (
            <>
              <kbd>{MOD_KEY}</kbd>
              <kbd>V</kbd> to paste, or drop a .md, .txt, .pdf or .docx file
            </>
          )}
        </p>
        <div className="btn-row">
          {draft.trim() && (
            <button type="button" className="btn btn-primary" onClick={() => void startQuiz(draft)}>
              Create set
            </button>
          )}
          <button type="button" className="btn btn-link is-strong" onClick={() => fileInput.current?.click()}>
            Choose file
          </button>
          {hasAi && !draft.trim() && (
            <button type="button" className="btn btn-link" onClick={() => openCreate(null)}>
              Create from a topic
            </button>
          )}
          {optionsToggle}
          {draft && (
            <button type="button" className="btn btn-link" onClick={clearFeedback}>
              Clear
            </button>
          )}
        </div>
      </div>
      <input
        ref={fileInput}
        type="file"
        className="sr-only"
        tabIndex={-1}
        accept={NOTES_FILE_ACCEPT}
        aria-label="Notes file"
        onChange={(event) => {
          void handleNotesFile(event.target.files?.[0]);
          event.target.value = '';
        }}
      />
    </section>
  );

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
      {notesTextarea('source')}
      <footer className="card-foot">
        <p id="feedback-hint" className="meta">
          <kbd>{MOD_KEY}</kbd>
          <kbd>Enter</kbd> to regenerate
        </p>
        {feedbackEdited && (
          <button type="button" className="btn btn-primary" onClick={() => void regenerateOpenSet()} disabled={isGenerating}>
            Regenerate
          </button>
        )}
      </footer>
    </section>
  );

  // Only a set sits below the top level, so only a set gets a trail (library › set › mode).
  const crumbs: Array<{ label: string; onClick?: () => void }> = showSet
    ? [
        { label: 'Library', onClick: () => goTo('library') },
        ...(mode === 'overview'
          ? [{ label: quizTitle }]
          : [{ label: quizTitle, onClick: () => openMode('overview') }, { label: modeLabel }])
      ]
    : [];
  const homeActive = view === 'home' || (view === 'set' && !hasExercise);
  const setsMemorized = recent.reduce(
    (n, item) => n + Object.values(loadProgress(item.id).review).filter((r) => r.box === TOP_BOX).length,
    0
  );
  const reviewExitLabel =
    reviewReturn === 'set' && openSetId
      ? `Back to ${quizTitle}`
      : reviewReturn === 'library' || reviewReturn === 'dashboard' || reviewReturn === 'settings'
        ? `Back to ${reviewReturn}`
        : reviewReturn === 'create'
          ? 'Back to create'
          : 'Back to new set';
  // Only the first screen's summary line needs this, so skip the storage reads elsewhere.
  const activity =
    showHome && recent.length > 0 ? summarizeActivity(recent.flatMap((item) => loadProgress(item.id).attempts), day) : null;
  const query = librarySearch.trim().toLowerCase();
  const shownSets = libraryOpen
    ? sortLibrary(
        query
          ? recent.filter((item) => item.title.toLowerCase().includes(query) || item.sourceMarkdown.toLowerCase().includes(query))
          : recent,
        librarySort,
        day
      )
    : [];
  const selectedSets = recent.filter((item) => selected.includes(item.id));
  /** One new set holding the notes of several, titled after them. */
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
    setSelected([]);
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
    if (edits.added?.length || edits.deleted?.length) {
      updateStoredProgress(recentIdFor(notes), (p) => ({ ...p, edits }));
    }
    if (carryFailed) {
      showToast({ text: 'Merged the sets, but hand edits could not be carried over.' });
    }
    void startQuiz(notes, difficulty, undefined, 'overview');
  };
  const exportSets = (items: readonly RecentQuiz[]) => {
    const notes = items.map((item) => item.sourceMarkdown.trim()).join('\n\n---\n\n');
    const name = items.length === 1 && items[0] ? `${fileStem(items[0].title)}.md` : `blanklearn-${items.length}-sets.md`;
    if (downloadTextFile(name, `${notes}\n`)) showToast({ text: `Downloaded ${name}.` });
  };

  // Built only while the palette is open.
  const commands: Command[] = paletteOpen
    ? [
        { id: 'go-home', label: 'New set', group: 'Go to', keywords: 'paste notes home quiz', run: () => goTo('home') },
        { id: 'go-create', label: 'Create with AI', group: 'Go to', run: () => openCreate(null) },
        { id: 'go-dashboard', label: 'Dashboard', group: 'Go to', keywords: 'streak goal stats', run: () => goTo('dashboard') },
        { id: 'go-library', label: 'Library', group: 'Go to', hint: recent.length ? `${recent.length} sets` : undefined, run: () => goTo('library') },
        { id: 'go-review', label: 'Review', group: 'Go to', hint: totalDue ? `${totalDue} due` : undefined, run: openReview },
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
        { id: 'ask', label: 'Ask AI', group: 'Actions', hint: `${MOD_KEY}J`, keywords: 'chat assistant', run: () => setAskOpen(true) },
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
        { id: 'sample', label: 'Start the sample', group: 'Actions', keywords: 'biology demo', run: () => void startQuiz(SAMPLE_MARKDOWN) },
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
      <div className={`stage${railOpen ? '' : ' is-rail-closed'}${iconRail ? ' is-icon-rail' : ''}${askOpen ? ' has-dock' : ''}`}>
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
            {navButton('home', 'new', 'New set', 'New set', null, homeActive)}
            {navButton(
              'create',
              'create',
              <>
                Create<span className="nav-extra"> with AI</span>
              </>,
              'Create with AI',
              null,
              view === 'create',
              () => openCreate(null)
            )}
            {navButton('dashboard', 'dashboard', 'Dashboard', 'Dashboard')}
            {navButton(
              'library',
              'library',
              'Library',
              recent.length ? `Library (${recent.length} sets)` : 'Library',
              recent.length > 0 && <span className="meta nav-count">{recent.length}</span>
            )}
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
            <button
              type="button"
              className={`nav-item${askOpen ? ' is-active' : ''}`}
              aria-expanded={askOpen}
              aria-controls="assistant"
              onClick={() => setAskOpen((open) => !open)}
              title={`Ask AI (${MOD_KEY}J)`}
            >
              <NavIcon name="ask" />
              <span className="nav-label">Ask AI</span>
              <span className="meta nav-kbd" aria-hidden="true">
                {MOD_KEY}J
              </span>
            </button>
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
              <p className="api-status is-offline" role="status">
                <span className="api-dot" aria-hidden="true" />
                Server offline: sets can't be made or checked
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
        <main className="main" id="document-panel" tabIndex={-1}>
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

          {libraryOpen && (
            <section className="library" aria-labelledby="library-heading">
              <div className="page-head-row">
                <h2 id="library-heading" className="page-title">
                  Library
                </h2>
                <div className="page-tools">
                  {totalDue > 0 && (
                    <button type="button" className="btn btn-link" onClick={openReview}>
                      Review {totalDue} due
                    </button>
                  )}
                  <button type="button" className="btn btn-link" aria-expanded={importOpen} onClick={() => setImportOpen((open) => !open)}>
                    Import set
                  </button>
                </div>
              </div>
              {recent.length > 0 && (
                <p className="meta set-meta">
                  {[
                    `${recent.length} ${recent.length === 1 ? 'set' : 'sets'} in this browser`,
                    `${totalDue} due today`,
                    `${setsMemorized} memorized`
                  ].join(' · ')}
                </p>
              )}
              {importOpen && (
                <ImportPanel
                  askTitle
                  actionLabel={(n) => `Create set with ${n} ${n === 1 ? 'card' : 'cards'}`}
                  onImport={(pairs, title) => void importSet(pairs, title)}
                  onBackup={restoreBackup}
                  onCancel={() => setImportOpen(false)}
                />
              )}
              {(recent.length > 1 || query) && (
                <div className="library-search">
                  {/* An active search stays visible (and clearable) after deletes shrink the library. */}
                  {(recent.length > 3 || query) && (
                    <>
                      <label className="sr-only" htmlFor="library-search">
                        Search sets
                      </label>
                      <input
                        id="library-search"
                        className="text-input"
                        type="search"
                        value={librarySearch}
                        placeholder="Search titles and notes"
                        onChange={(event) => setLibrarySearch(event.target.value)}
                      />
                      {query && (
                        <span className="meta">
                          {shownSets.length} of {recent.length}
                        </span>
                      )}
                    </>
                  )}
                  <label className="sort-pick">
                    <span className="meta">Sort</span>
                    <select className="model-picker" value={librarySort} onChange={(event) => setLibrarySort(event.target.value as LibrarySort)}>
                      {LIBRARY_SORTS.map(([id, label]) => (
                        <option key={id} value={id}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              )}
              <div className="rule" aria-hidden="true" />
              {recent.length > 0 && shownSets.length === 0 && (
                <p className="meta">
                  No set matches “{librarySearch.trim()}”.{' '}
                  <button type="button" className="btn btn-link" onClick={() => setLibrarySearch('')}>
                    Clear search
                  </button>
                </p>
              )}
              {recent.length === 0 ? (
                <EmptyState
                  icon="library"
                  title="Nothing saved yet"
                  actions={
                    <>
                      <button type="button" className="btn btn-primary" onClick={() => goTo('home')}>
                        Make a set
                      </button>
                      <button type="button" className="btn btn-outline" onClick={() => void startQuiz(SAMPLE_MARKDOWN)}>
                        Try the sample
                      </button>
                    </>
                  }
                >
                  Sets you make are kept in this browser, with their progress. You can also import cards from a spreadsheet, Quizlet or
                  Anki.
                </EmptyState>
              ) : (
                <ul className="lead-list">
                  {shownSets.map((item) => {
                    const progress = loadProgress(item.id);
                    const mastered = Object.values(progress.mastery).filter((level) => level === 3).length;
                    const due = dueCount(progress, day);
                    const isOpen = item.id === openSetId;
                    const ticked = selected.includes(item.id);
                    const details = [
                      formatRecentDate(item.updatedAt),
                      progress.cardCount === null ? null : `${progress.cardCount} cards`,
                      progress.cardCount ? `${mastered} mastered` : null,
                      due ? `${due} due` : null,
                      progress.testBest === null ? null : `test ${progress.testBest}%`
                    ]
                      .filter(Boolean)
                      .join(' · ');
                    return (
                      <li key={item.id} className={`library-row${ticked ? ' is-selected' : ''}`}>
                        <input
                          type="checkbox"
                          className="row-check"
                          aria-label={`Select ${item.title}`}
                          checked={ticked}
                          onChange={(event) =>
                            setSelected((list) =>
                              event.target.checked ? [...list, item.id] : list.filter((id) => id !== item.id)
                            )
                          }
                        />
                        <HoverCard
                          card={
                            <SetPeek
                              title={item.title}
                              cards={progress.cardCount}
                              mastered={mastered}
                              facts={[
                                due ? `${due} due` : 'nothing due',
                                progress.testBest === null ? null : `test best ${progress.testBest}%`,
                                `saved ${formatRecentDate(item.updatedAt)}`
                              ].filter((f): f is string => Boolean(f))}
                              onMode={(mode) => openRoute({ view: 'set', setId: item.id, mode })}
                            />
                          }
                        >
                          <button
                            type="button"
                            className="lead"
                            onClick={() =>
                              isOpen ? goTo('set') : void startQuiz(item.sourceMarkdown, item.difficulty, item.overrides, 'overview')
                            }
                          >
                            {progress.cardCount ? (
                              <ProgressRing value={mastered} max={progress.cardCount} />
                            ) : (
                              <span className="ring-gap" aria-hidden="true" />
                            )}
                            <span className="lead-title">{item.title}</span>
                            <span className="lead-dots" aria-hidden="true" />
                            <span className="lead-meta">{details}</span>
                            <span className="lead-go" aria-hidden="true">
                              {isOpen ? 'Resume' : 'Open'}
                            </span>
                          </button>
                        </HoverCard>
                        <button
                          type="button"
                          className="btn btn-link library-delete"
                          aria-label={`Delete ${item.title}`}
                          onClick={() => deleteSets([item.id])}
                        >
                          Delete
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {selectedSets.length > 0 && (
                <div className="bulk-bar" role="toolbar" aria-label="Selected sets">
                  <span className="bulk-count" aria-live="polite">
                    {selectedSets.length} selected
                  </span>
                  {selectedSets.length < shownSets.length && (
                    <button type="button" className="btn btn-link" onClick={() => setSelected(shownSets.map((item) => item.id))}>
                      Select all
                    </button>
                  )}
                  <span className="grow" />
                  {selectedSets.length > 1 && (
                    <button type="button" className="btn btn-link" onClick={() => mergeSets(selectedSets)}>
                      Merge
                    </button>
                  )}
                  <button type="button" className="btn btn-link" onClick={() => exportSets(selectedSets)}>
                    Download notes
                  </button>
                  <button type="button" className="btn btn-link btn-danger" onClick={() => deleteSets(selectedSets.map((item) => item.id))}>
                    Delete
                  </button>
                  <button type="button" className="toast-x" aria-label="Clear selection" onClick={() => setSelected([])}>
                    ×
                  </button>
                </div>
              )}
            </section>
          )}

          {reviewOpen && (
            <section className="review-page" aria-labelledby="review-heading">
              <h2 id="review-heading" className="page-title">
                Review
              </h2>
              <p className="meta set-meta">Due cards from every set, typed from memory.</p>
              <Review
                sets={reviewSets}
                onExit={closeReview}
                exitLabel={reviewExitLabel}
                onAsk={hasAi ? (text, context) => askAi(text, null, context) : undefined}
                onOpenSet={(set) => {
                  const saved = recent.find((item) => item.id === set.id);
                  void startQuiz(set.sourceMarkdown, saved?.difficulty ?? difficulty, saved?.overrides, 'flashcards');
                }}
              />
            </section>
          )}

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
            {view === 'dashboard' && (
              <Dashboard
                sets={recent}
                day={day}
                dailyGoal={settings.dailyGoal}
                onOpenSet={(id) => openRoute({ view: 'set', setId: id, mode: 'overview' })}
                onOpenMode={(id, next) => openRoute({ view: 'set', setId: id, mode: next })}
                onReview={openReview}
                onNewSet={() => goTo('home')}
                onSettings={() => openSettings('study')}
              />
            )}

            {view === 'create' && (
              <Create
                sets={recent}
                startSetId={createFrom}
                ai={settings.ai}
                maxOutputTokens={settings.maxOutputTokens}
                costWarnUsd={settings.costWarnUsd}
                onAiChange={(ai) => updateSettings({ ...settings, ai })}
                onManage={() => openSettings('ai')}
                onPrivacy={() => openSettings('about')}
                onCreateSet={(cards, title) => void importSet(cards, title)}
                onAddCards={addCardsAndStudy}
                onCreateNotes={createNotesSet}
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

          {showHome && (
            <>
              <h2 id="empty-heading" className={`hero-title${recent.length > 0 ? ' is-compact' : ''}`}>
                Paste your notes. <em>Get quizzed.</em>
              </h2>
              {recent.length === 0 && <p className="hero-sub">Key terms get blanked. Fill them in from memory, then check.</p>}
              {!settings.welcomeDismissed && recent.length === 0 && (
                <p className="welcome-note" role="note">
                  <span>
                    <PrivacyNote kind="data" lead="Free and open source, no account." onDetails={() => openSettings('about')} />
                  </span>
                  <button
                    type="button"
                    className="btn btn-link"
                    onClick={() => updateSettings({ ...settings, welcomeDismissed: true })}
                  >
                    Got it
                  </button>
                </p>
              )}
              {recent.length > 0 && (
                <p className="today-strip">
                  <span>
                    {totalDue} due · {activity?.streak ?? 0}-day streak · {activity?.todayAnswers ?? 0}/{settings.dailyGoal} today
                  </span>
                  <button type="button" className="btn btn-link" onClick={() => goTo('dashboard')}>
                    Dashboard
                  </button>
                  {totalDue > 0 && (
                    <button type="button" className="btn btn-link is-strong" onClick={openReview}>
                      Review now
                    </button>
                  )}
                </p>
              )}
              {dropzone}
              {optionsPanel}
              {pickUp.length > 0 && (
                <section className="pickup" aria-labelledby="pickup-heading">
                  <div className="pickup-headrow">
                    <h2 id="pickup-heading" className="pickup-head">
                      Pick up
                    </h2>
                    <button type="button" className="btn btn-link pickup-clear" onClick={clearPickUp}>
                      Clear history
                    </button>
                  </div>
                  <div className="rule" aria-hidden="true" />
                  <ul className="lead-list">
                    {pickUp.slice(0, PICK_UP_ROWS).map((item) => {
                      const pct =
                        item.score && item.score.total > 0
                          ? Math.round((item.score.correct / item.score.total) * 100)
                          : null;
                      const isOpen = item.id === openSetId;
                      return (
                        <li key={item.id}>
                          <button
                            type="button"
                            className="lead"
                            onClick={() =>
                              isOpen ? goTo('set') : void startQuiz(item.sourceMarkdown, item.difficulty, item.overrides, 'overview')
                            }
                          >
                            <span className="lead-title">{item.title}</span>
                            <span className="lead-dots" aria-hidden="true" />
                            <span className="lead-meta">
                              {formatRecentDate(item.updatedAt)} · {item.blankCount}{' '}
                              {item.blankCount === 1 ? 'blank' : 'blanks'} · {describeDifficulty(item.difficulty).label}
                            </span>
                            <span className={`lead-badge ${pct === null ? 'is-new' : pct >= 80 ? 'is-ok' : 'is-mid'}`}>
                              {pct === null ? 'Not checked' : `${pct}%`}
                            </span>
                            <span className="lead-go" aria-hidden="true">
                              Resume
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  {recent.length > Math.min(pickUp.length, PICK_UP_ROWS) && (
                    <button type="button" className="btn btn-link pickup-more" onClick={() => goTo('library')}>
                      All {recent.length} sets
                    </button>
                  )}
                </section>
              )}
              {recent.length === 0 && (
                <div className="cta-bar">
                  <p className="cta-text">
                    New here? Try the sample <span className="cta-detail">(biology · {wordCount(SAMPLE_MARKDOWN)} words)</span>
                  </p>
                  <button type="button" className="btn cta-btn" onClick={() => void startQuiz(SAMPLE_MARKDOWN)}>
                    Start sample
                  </button>
                </div>
              )}
            </>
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
                    {hasAi && (
                      <>
                        <button type="button" className="btn btn-link" onClick={() => openCreate(openSetId)}>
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
                  />
                  <SetCardList
                    key={study.setId}
                    title={quizTitle}
                    difficulty={generationInput.difficulty}
                    study={study}
                    overrides={generationInput.overrides}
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
                    title={feedbackEdited ? 'Regenerate first: blank edits apply to the current notes' : undefined}
                  >
                    {editingBlanks ? 'Done editing blanks' : 'Edit blanks'}
                  </button>
                  {optionsToggle}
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

              {optionsPanel}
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
                      Notes or difficulty changed. These blanks still use the previous version until you regenerate;
                      checking grades the blanks you see.
                    </p>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => void regenerateOpenSet()}
                      disabled={isGenerating}
                    >
                      Regenerate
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
                    <p>Raise the difficulty or add more detailed notes, then regenerate.</p>
                  </div>
                ) : (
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
                    />
                  </Suspense>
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
        {paletteOpen && <CommandPalette commands={commands} onClose={() => setPaletteOpen(false)} />}
        {askOpen && (
          <Suspense fallback={null}>
            <div id="assistant" className="assistant-dock">
              <Assistant
                sets={recent}
                contextSetId={showSet ? openSetId : null}
                ai={settings.ai}
                maxOutputTokens={settings.maxOutputTokens}
                costWarnUsd={settings.costWarnUsd}
                onAiChange={(ai) => updateSettings({ ...settings, ai })}
                onManage={() => {
                  setAskOpen(false);
                  openSettings('ai');
                }}
                onPrivacy={() => {
                  setAskOpen(false);
                  openSettings('about');
                }}
                onCreate={() => openCreate(showSet ? openSetId : null)}
                onCreateSet={(cards, title) => {
                  setAskOpen(false);
                  void importSet(cards, title);
                }}
                onAddCards={addCardsAndStudy}
                tools={assistantTools}
                autoApprove={settings.autoApprove}
                onClose={() => setAskOpen(false)}
                request={askRequest}
              />
            </div>
          </Suspense>
        )}
      </div>
    </div>
  );
}
