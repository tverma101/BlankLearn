import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { DEFAULT_DIFFICULTY } from './components/BlankLevel';
import type { Command } from './components/CommandPalette';
import type { CardPair } from './cardIO';
import { MODES, type Mode, type StudySetState } from './components/StudySet';
import { useToast } from './components/Toast';
import { createFolder, type Folder } from './folders';
import { createNote, noteMarkdown, noteStore, noteTitle, type Note } from './notes';
import { createQuiz, quizStore, type Quiz, type QuizQuestion } from './quizzes';
import { createBlankDeck, createDeck, deckStore } from './decks';
import type { MadeSaved } from './ai/create';
import type { SlidesSpec } from './visuals/artifacts/design';
import { clearProgress } from './studyStore';
import { canonicalSetId, type RecentQuiz } from './recent';
import { currentRoute, routeHash, SETTINGS_LABELS, SETTINGS_SECTIONS, type Route, type SettingsSection } from './route';
import { SAMPLE_MARKDOWN } from './sample';
import { hasHash, idForSource, MOD_KEY, routeItem, SAMPLE_ID, type Theme, type View } from './appShared';
import type { Appearance } from './settings';

type ShowToast = ReturnType<typeof useToast>[1];

interface UseNavigationDeps {
  recent: RecentQuiz[];
  recentRef: RefObject<RecentQuiz[]>;
  folders: readonly Folder[];
  notes: readonly Note[];
  quizzes: readonly Quiz[];
  mode: Mode;
  setMode: (mode: Mode) => void;
  setEditingBlanks: (open: boolean) => void;
  openSetId: string | null;
  pickUpHidden: string[];
  setPickUpHidden: (ids: string[]) => void;
  startQuiz: (text: string, level?: number, overrides?: import('../core/types').ManualOverrides, openMode?: Mode, targetSetId?: string) => Promise<boolean>;
  moveSets: (ids: readonly string[], folderId: string | null) => void;
  updateRecent: (change: (list: RecentQuiz[]) => RecentQuiz[]) => void;
  saveCards: (pairs: CardPair[], title: string, folderId?: string | null) => Promise<string | null>;
  showToast: ShowToast;
  setImportOpen: (open: boolean) => void;
  setAskOpen: (open: boolean) => void;
  setNotice: Dispatch<SetStateAction<string | null>>;
  invalidateInFlight: () => void;
  setBusy: (busy: 'generating' | 'grading' | null) => void;
  studyRef: RefObject<StudySetState>;
  initialRoute: Route;
  initialSetId: string | null;
  initialHasExercise: boolean;
  paletteOpen: boolean;
  askOpen: boolean;
  totalDue: number;
  quizTitle: string;
  modeLabel: string;
  theme: Theme;
  toggleTheme: () => void;
  appearance: Appearance;
  setAppearance: (appearance: Appearance) => void;
}

/**
 * Where the learner is: view, item, mode-free navigation, the address bar
 * (each screen's own history entry, Back and Forward), screen focus and
 * tab titles, plus the command palette's command list. The open set's
 * mode lives in the exercise session; this hook drives it through deps.
 */
export function useNavigation(deps: UseNavigationDeps) {
  const { recent, recentRef, folders, notes, quizzes, mode, setMode, setEditingBlanks, openSetId, pickUpHidden, setPickUpHidden, startQuiz, moveSets, updateRecent, saveCards, showToast, setImportOpen, setAskOpen, setNotice, invalidateInFlight, setBusy, studyRef, initialRoute, initialSetId, initialHasExercise, paletteOpen, askOpen, totalDue, quizTitle, modeLabel, theme, toggleTheme, appearance, setAppearance } = deps;

  // Where the learner is. The open set stays in memory while they visit other
  // screens, so Back (or the set in the sidebar) returns to it with answers intact.
  const [view, setView] = useState<View>(() => {
    if (initialRoute.view === 'home' && !hasHash()) return initialHasExercise ? 'set' : 'home';
    return initialRoute.view;
  });
  /** The folder, note or quiz on screen, when the view is one. */
  const [itemId, setItemId] = useState<string | null>(routeItem(initialRoute));
  const [settingsSection, setSettingsSection] = useState<SettingsSection>(
    initialRoute.view === 'settings' ? (initialRoute.section ?? 'general') : 'general'
  );
  /** What Make with AI starts from, when opened from a set, note, quiz, presentation or folder. */
  const [createFrom, setCreateFrom] = useState<{ setId?: string | null; noteId?: string; quizId?: string; deckId?: string; folderId?: string | null }>({});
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
      if (next === 'review' && view !== 'review') setReviewReturn(view === 'folder' || view === 'note' || view === 'quiz' || view === 'deck' ? 'library' : view);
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
  /** A deck just started blank opens in edit mode; the flag clears when its page is left. */
  const [startEditingDeckId, setStartEditingDeckId] = useState<string | null>(null);
  const newDeck = (folderId: string | null = null) => {
    const deck = createBlankDeck({ folderId });
    if (!deck) return;
    setStartEditingDeckId(deck.id);
    goTo('deck', deck.id);
  };
  useEffect(() => {
    if (startEditingDeckId && !(view === 'deck' && itemId === startEditingDeckId)) setStartEditingDeckId(null);
  }, [view, itemId, startEditingDeckId]);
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
  /**
   * Save what Make with AI made, in the chosen folder, and say what was saved
   * (the Make screen links to each item and to every study mode for the set).
   * The caller stays on screen; Undo takes the new items back out, but only
   * while they are still exactly as saved, and a set that already existed
   * keeps the cards this save added to it.
   */
  const saveMade = async (made: {
    title: string;
    folderId: string | null;
    notes?: string;
    cards?: CardPair[];
    quiz?: QuizQuestion[];
    transcript?: string;
    slides?: SlidesSpec;
  }): Promise<MadeSaved | null> => {
    const { title, folderId } = made;
    const setsBefore = new Set(recentRef.current.map((row) => row.id));
    const setId = made.cards?.length ? await saveCards(made.cards, title, folderId) : null;
    // saveCards already said why on screen; failing here keeps the result open to try again.
    if (made.cards?.length && !setId) throw new Error('The flashcards could not be saved.');
    const note = made.notes?.trim() ? createNote({ title, body: made.notes, folderId }) : null;
    // An audio/video transcript saves as its own editable note, never folded into the study notes.
    const transcriptNote = made.transcript?.trim() ? createNote({ title: `${title} — transcript`, body: made.transcript, folderId }) : null;
    const quiz = made.quiz?.length ? createQuiz({ title, questions: made.quiz, folderId }) : null;
    const deck = made.slides ? createDeck({ spec: { ...made.slides, title: title || made.slides.title }, folderId }) : null;
    const saved = [note && 'notes', transcriptNote && 'transcript', setId && 'flashcards', quiz && 'quiz', deck && 'presentation'].filter(Boolean);
    if (!saved.length) return null;
    const setWasNew = Boolean(setId && !setsBefore.has(setId));
    let undone = false;
    const undo = (): boolean => {
      if (undone) return false;
      undone = true;
      let removed = false;
      if (note && noteStore.get(note.id)?.updatedAt === note.updatedAt) {
        noteStore.remove(note.id);
        removed = true;
      }
      if (transcriptNote && noteStore.get(transcriptNote.id)?.updatedAt === transcriptNote.updatedAt) {
        noteStore.remove(transcriptNote.id);
        removed = true;
      }
      if (quiz && quizStore.get(quiz.id)?.updatedAt === quiz.updatedAt) {
        quizStore.remove(quiz.id);
        removed = true;
      }
      if (deck && deckStore.get(deck.id)?.updatedAt === deck.updatedAt) {
        deckStore.remove(deck.id);
        removed = true;
      }
      if (setId && setWasNew) {
        updateRecent((list) => list.filter((row) => row.id !== setId));
        clearProgress(setId);
        removed = true;
      }
      return removed;
    };
    const folder = folders.find((f) => f.id === folderId)?.name ?? 'your library';
    showToast({ text: `Saved ${saved.join(', ').replace(/, ([^,]*)$/, ' and $1')} to ${folder}.`, undo });
    return { noteId: note?.id ?? null, transcriptNoteId: transcriptNote?.id ?? null, setId, quizId: quiz?.id ?? null, deckId: deck?.id ?? null, undo };
  };
  // What Ask AI's tools may read and write (AI-5, AI-6): the same data and paths the screens use.
  // Opening something again brings it back to Recent after Clear history, whichever way it was opened.
  useEffect(() => {
    const shown = view === 'set' ? openSetId : itemId;
    if (shown && pickUpHidden.includes(shown)) setPickUpHidden(pickUpHidden.filter((id) => id !== shown));
  }, [view, openSetId, itemId, pickUpHidden, setPickUpHidden]);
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
    // "Not found" and a shared link leave the address as typed, so it can be checked or fixed.
    view === 'notfound' || view === 'shared'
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
                : view === 'deck'
                  ? routeHash({ view, deckId: itemId ?? '' })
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
    else if (view === 'deck') title = `${deckStore.get(itemId ?? '')?.title ?? 'Presentation'} · BlankLearn`;
    else if (view === 'set' && openSetId) title = `${mode === 'overview' ? quizTitle : `${modeLabel} · ${quizTitle}`} · BlankLearn`;
    else if (view === 'review') title = 'Review · BlankLearn';
    else if (view === 'notfound') title = 'Page not found · BlankLearn';
    else if (view === 'shared') title = 'Shared link · BlankLearn';
    else if (view === 'dashboard') title = 'Dashboard · BlankLearn';
    else if (view === 'ask') title = 'Ask AI · BlankLearn';
    else if (view === 'create') title = 'Make with AI · BlankLearn';
    else if (view === 'settings') title = `${settingsSection === 'general' ? 'Settings' : SETTINGS_LABELS[settingsSection]} · BlankLearn`;
    document.title = title;
  }, [view, itemId, folders, notes, quizzes, openSetId, quizTitle, mode, modeLabel, settingsSection]);
  // Built only while the palette is open.
  const buildCommands = (open: boolean): Command[] =>
    open ? [
        { id: 'go-home', label: 'Home', group: 'Go to', keywords: 'new set paste notes quiz', run: () => goTo('home') },
        { id: 'go-ask', label: 'Ask AI', group: 'Go to', keywords: 'chat assistant', run: () => goTo('ask') },
        { id: 'go-create', label: 'Make with AI', group: 'Go to', keywords: 'create generate', run: () => openCreate() },
        { id: 'go-dashboard', label: 'Dashboard', group: 'Go to', keywords: 'streak goal stats', run: () => goTo('dashboard') },
        { id: 'go-library', label: 'Library', group: 'Go to', hint: recent.length ? `${recent.length} sets` : undefined, run: () => goTo('library') },
        { id: 'go-review', label: 'Review', group: 'Go to', hint: totalDue ? `${totalDue} due` : undefined, run: openReview },
        ...folders.map((f) => ({ id: `folder-${f.id}`, label: f.name, group: 'Folders', run: () => openFolder(f.id) })),
        ...notes.map((n) => ({ id: `note-${n.id}`, label: noteTitle(n), group: 'Notes', run: () => goTo('note', n.id) })),
        ...quizzes.map((q) => ({ id: `quiz-${q.id}`, label: q.title, group: 'Quizzes', run: () => goTo('quiz', q.id) })),
        ...deckStore.all().map((d) => ({ id: `deck-${d.id}`, label: d.title, group: 'Presentations', keywords: 'slides deck', run: () => goTo('deck', d.id) })),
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
        { id: 'new-presentation', label: 'New presentation', group: 'Actions', keywords: 'slides deck blank', run: () => newDeck() },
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

  return { view, setView, itemId, settingsSection, createFrom, reviewReturn, goTo, openRoute, openSettings, openCreate, openSet, openFolder, newNote, newDeck, startEditingDeckId, newFolder, newSet, makeSetFromNote, saveMade, openReview, closeReview, openMode, replaceRoute, buildCommands };
}
