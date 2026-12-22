import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { Command } from './components/CommandPalette';
import type { CardPair } from './cardIO';
import { MODES } from './modeInfo';
import type { Mode } from './components/StudySet';
import type { StudySetState } from './useStudySet';
import { useToast } from './components/Toast';
import { canNestFolder, createFolder, folderOptions, type Folder } from './folders';
import { createNote, isPhotoOnly, noteMarkdown, noteStore, noteTitle, type Note } from './notes';
import { createBlankQuiz, isPristineQuiz, quizStore, type Quiz } from './quizzes';
import { savedQuizDraftHasContent } from './quizDraftContent';
import { storedEpochNumber } from './clientStorage';
import { createBlankDeck, deckStore, type Deck } from './decks';
import { clearProgress } from './studyStore';
import { canonicalSetId, type RecentQuiz } from './recent';
import { currentRoute, routeHash, SETTINGS_LABELS, SETTINGS_SECTIONS, type Route, type SettingsSection } from './route';
import { SAMPLE_MARKDOWN } from './sample';
import type { StudySource } from './components/StudySourcePicker';
import { chooseStudySource, loadMixes, mixItems, mixKey, mixLeftText, mixMarkdown, mixSize, mixTitle, rememberMix, type MixSource } from './studyMix';
import { DEFAULT_DIFFICULTY, hasHash, idForSource, MOD_KEY, routeItem, SAMPLE_ID, type Theme, type View } from './appShared';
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
  onAddSources: () => void;
}

/** The address of the old Memory game (#/set/<id>/memory) opens Match with its tiles face down. */
function dealFaceDown(route: Route): void {
  if (route.view === 'set' && route.faceDown) void import('./gameShared').then(({ chooseFaceDown }) => chooseFaceDown());
}

/**
 * Where the learner is: view, item, mode-free navigation, the address bar
 * (each screen's own history entry, Back and Forward), screen focus and
 * tab titles, plus the command palette's command list. The open set's
 * mode lives in the exercise session; this hook drives it through deps.
 */
export function useNavigation(deps: UseNavigationDeps) {
  const { recent, recentRef, folders, notes, quizzes, mode, setMode, setEditingBlanks, openSetId, pickUpHidden, setPickUpHidden, startQuiz, moveSets, updateRecent, saveCards, showToast, setImportOpen, setAskOpen, setNotice, invalidateInFlight, setBusy, studyRef, initialRoute, initialSetId, initialHasExercise, paletteOpen, askOpen, totalDue, quizTitle, modeLabel, theme, toggleTheme, appearance, setAppearance, onAddSources } = deps;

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
  // A quiz/deck conversion may save cards asynchronously before it can open a mode.
  // A later navigation supersedes only that opening, not the requested save.
  const navigationEpoch = useRef(0);
  /** Where review's exit goes: the screen it was opened from. */
  const [reviewReturn, setReviewReturn] = useState<View>('home');
  const goTo = useCallback(
    (next: View, id: string | null = null) => {
      navigationEpoch.current += 1;
      setImportOpen(false);
      if (next === 'set') {
        // Review may have rescheduled this set's cards.
        studyRef.current.reload();
      } else {
        // Leaving the set drops its pending request, so a late reply can't pull the learner back.
        invalidateInFlight();
        setBusy(null);
      }
      // A folder, note or quiz would need its id back; the page that lists it is close enough.
      if (next === 'review' && view !== 'review') setReviewReturn(view === 'folder' || view === 'note' || view === 'deck' ? 'notes' : view === 'quiz' ? 'sets' : view);
      // The page itself replaces the panel.
      if (next === 'ask') setAskOpen(false);
      setItemId(id);
      setView(next);
    },
    [invalidateInFlight, view]
  );
  /** Open the Study page on something saved: every mode and game starts there. */
  const openStudy = (source: StudySource) => {
    chooseStudySource(source);
    goTo('study');
  };
  const openReview = () => goTo('review');
  const closeReview = () => goTo(reviewReturn === 'set' && !openSetId ? 'home' : reviewReturn);
  const openMode = (next: Mode) => {
    navigationEpoch.current += 1;
    setMode(next);
    setView('set');
    setEditingBlanks(false);
  };
  const inMode = view === 'set' && mode !== 'overview';
  /** What the open mode's set was made from, when that is a note, quiz, presentation or mix rather than the set itself. */
  const studiedFrom = useRef<{ setId: string; source: StudySource } | null>(null);
  // Whatever way a mode was opened, the Study page it goes back to shows what is being studied.
  useEffect(() => {
    if (!inMode || !openSetId) return;
    const from = studiedFrom.current;
    chooseStudySource(from?.setId === openSetId ? from.source : { kind: 'item', choice: { kind: 'set', id: openSetId } });
  }, [inMode, openSetId]);
  // Esc on a mode's page goes back to the Study page, unless the key belongs to a field or panel.
  useEffect(() => {
    if (!inMode || paletteOpen || askOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], .assistant')) return;
      goTo('study');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inMode, paletteOpen, askOpen, goTo]);
  /** Show what a URL names: a screen, or a saved set (regenerated from its notes). */
  const openRoute = (route: Route, fromUrl = false) => {
    navigationEpoch.current += 1;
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
      // Settings sections and the old '#/chat', '#/create' and '#/library' spellings are rewritten in place:
      // the route-sync effect would otherwise push the canonical address on top,
      // and Back would land on the old entry again and again.
      if (route.view === 'settings' || route.view === 'ask' || route.view === 'notes') canonicalize(routeHash(route));
      return;
    }
    dealFaceDown(route);
    // Opened as a set in its own right; Back and Forward return to it as it was.
    if (!fromUrl) studiedFrom.current = null;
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
      goTo('sets');
      setNotice("That set isn't saved in this browser.");
      canonicalize('#/sets');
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
  /** A set's own page: what it holds, whichever mode it was last studied in. */
  const openSet = (id: string) => openRoute({ view: 'set', setId: id, mode: 'overview' });
  const openFolder = (id: string | null) => goTo(id ? 'folder' : 'notes', id);
  /** The sets and quizzes in Study, all of them or one folder's. */
  const openSets = (folderId: string | null) => goTo('sets', folderId);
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
  /** A quiz started by hand opens in its question editor; the flag clears when its page is left. */
  const [startEditingQuizId, setStartEditingQuizId] = useState<string | null>(null);
  const newQuiz = (folderId: string | null = null) => {
    const quiz = createBlankQuiz(folderId);
    if (!quiz) return;
    setStartEditingQuizId(quiz.id);
    goTo('quiz', quiz.id);
  };
  useEffect(() => {
    if (!startEditingQuizId) return;
    if (view === 'quiz' && itemId === startEditingQuizId) return;
    // Leaving the editor of a quiz that was never filled in leaves nothing
    // behind: the starter row is removed, not kept as "Untitled quiz" (#360).
    const quiz = quizStore.get(startEditingQuizId);
    if (quiz && isPristineQuiz(quiz) && !savedQuizDraftHasContent(startEditingQuizId, storedEpochNumber())) quizStore.remove(startEditingQuizId);
    setStartEditingQuizId(null);
  }, [view, itemId, startEditingQuizId]);
  const newFolder = (name: string, parentId: string | null = null) => {
    if (!canNestFolder(parentId)) {
      showToast({ text: 'Folders nest two levels deep. Open a top-level folder to add one inside it.' });
      return;
    }
    const folder = createFolder(name, parentId);
    if (folder) openFolder(folder.id);
  };
  const newSet = () => {
    goTo('home');
    requestAnimationFrame(() => document.getElementById('feedback-input')?.focus());
  };
  /** Make or refresh the study set that belongs to a note, and open it in a mode. */
  const openNoteInMode = async (note: Note, target: Mode) => {
    navigationEpoch.current += 1;
    const markdown = noteMarkdown(note);
    if (!markdown.trim()) {
      showToast({ text: 'That note is empty, so there is nothing to study from it yet.' });
      return;
    }
    if (isPhotoOnly(note)) {
      showToast({ text: 'That photo has no text to study yet. Open it and choose “Turn into text”, or type it in.' });
      return;
    }
    const noteSetId = note.setId;
    const old = noteSetId ? recentRef.current.find((item) => item.id === canonicalSetId(recentRef.current, noteSetId)) : undefined;
    const same = old && old.sourceMarkdown === markdown;
    const setId = idForSource(recentRef.current, markdown, old?.id);
    // An identical set already saved elsewhere is reused where it is; only a new set goes in the note's folder.
    const isNew = !recentRef.current.some((item) => item.id === setId);
    studiedFrom.current = { setId, source: { kind: 'item', choice: { kind: 'note', id: note.id } } };
    if (!(await startQuiz(markdown, old?.difficulty ?? DEFAULT_DIFFICULTY, same ? old?.overrides : undefined, target, setId))) return;
    if (!old && isNew) moveSets([setId], note.folderId);
    noteStore.change(note.id, (n) => ({ ...n, setId }));
  };
  const makeSetFromNote = (note: Note) => openNoteInMode(note, 'overview');
  /**
   * Study a whole folder or several picked notes and sets as one set: the
   * set this same pick made before is refreshed in place (keeping its
   * progress), otherwise a new one is saved, in the folder for a folder.
   */
  const openMixInMode = async (source: MixSource, target: Mode) => {
    navigationEpoch.current += 1;
    const items = mixItems(source, notes, recentRef.current, folders);
    const built = mixMarkdown(mixTitle(source, items, folders), items);
    if ('error' in built) {
      showToast({ text: built.error });
      return;
    }
    const remembered = loadMixes()[mixKey(source)];
    const old = remembered ? recentRef.current.find((item) => item.id === canonicalSetId(recentRef.current, remembered)) : undefined;
    const same = old && old.sourceMarkdown === built.markdown;
    const setId = idForSource(recentRef.current, built.markdown, old?.id);
    const isNew = !recentRef.current.some((item) => item.id === setId);
    studiedFrom.current = { setId, source };
    if (!(await startQuiz(built.markdown, old?.difficulty ?? DEFAULT_DIFFICULTY, same ? old?.overrides : undefined, target, setId))) return;
    if (!old && isNew && source.kind === 'folder') moveSets([setId], source.folderId);
    rememberMix(source, setId);
    const partial = mixLeftText(mixSize(items), built.left);
    if (partial) showToast({ text: partial });
  };
  /**
   * Study a quiz as flashcards: reuse the card set already made from it when
   * there is one (the same conversion the AI's create_set_from_quiz uses),
   * otherwise make it on this first tap, then open the mode.
   */
  const openQuizInMode = async (quiz: Quiz, target: Mode) => {
    const epoch = ++navigationEpoch.current;
    // Loaded on the first tap: the card conversion stays out of the first download.
    const { findSetForCards, quizToCards } = await import('./studyNav');
    if (epoch !== navigationEpoch.current) return;
    const cards = quizToCards(quiz);
    if (!cards.length) {
      showToast({ text: 'That quiz has no questions a flashcard set can be made from.' });
      return;
    }
    const existing = findSetForCards(recentRef.current, quiz.title, cards);
    if (existing) {
      openRoute({ view: 'set', setId: existing, mode: target });
      studiedFrom.current = { setId: existing, source: { kind: 'item', choice: { kind: 'quiz', id: quiz.id } } };
      return;
    }
    const setId = await saveCards(cards, quiz.title, quiz.folderId);
    if (!setId || epoch !== navigationEpoch.current) return;
    openRoute({ view: 'set', setId, mode: target });
    studiedFrom.current = { setId, source: { kind: 'item', choice: { kind: 'quiz', id: quiz.id } } };
  };
  /**
   * Study a presentation's slides as flashcards, making or reusing the set
   * for its slide text. False when the slides hold nothing to study yet.
   */
  const openDeckInMode = async (deck: Deck, target: Mode): Promise<boolean> => {
    const epoch = ++navigationEpoch.current;
    const { deckToCards, findSetForCards } = await import('./studyNav');
    if (epoch !== navigationEpoch.current) return false;
    const cards = deckToCards(deck);
    if (!cards.length) {
      showToast({ text: 'These slides have no titled text to study yet. Add a slide title and some points first.' });
      return false;
    }
    const existing = findSetForCards(recentRef.current, deck.title, cards);
    if (existing) {
      openRoute({ view: 'set', setId: existing, mode: target });
      studiedFrom.current = { setId: existing, source: { kind: 'item', choice: { kind: 'deck', id: deck.id } } };
      return true;
    }
    const setId = await saveCards(cards, deck.title, deck.folderId);
    if (!setId || epoch !== navigationEpoch.current) return false;
    openRoute({ view: 'set', setId, mode: target });
    studiedFrom.current = { setId, source: { kind: 'item', choice: { kind: 'deck', id: deck.id } } };
    return true;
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
    else dealFaceDown(initialRoute);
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
          : view === 'sets'
            ? routeHash({ view, folderId: itemId ?? undefined })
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
    if (view === 'study' || view === 'games') title = 'Study · BlankLearn';
    else if (view === 'notes') title = 'Notes · BlankLearn';
    else if (view === 'sets') title = 'Sets and quizzes · BlankLearn';
    else if (view === 'quizzes') title = 'Quizzes · BlankLearn';
    else if (view === 'presentations') title = 'Presentations · BlankLearn';
    else if (view === 'folder') title = `${folders.find((f) => f.id === itemId)?.name ?? 'Notes'} · BlankLearn`;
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
    else if (view === 'dashboard') title = 'Progress · BlankLearn';
    else if (view === 'ask') title = 'Ask AI · BlankLearn';
    else if (view === 'settings') title = `${settingsSection === 'general' ? 'Settings' : SETTINGS_LABELS[settingsSection]} · BlankLearn`;
    document.title = title;
  }, [view, itemId, folders, notes, quizzes, openSetId, quizTitle, mode, modeLabel, settingsSection]);
  // Built only while the palette is open.
  const buildCommands = (open: boolean): Command[] =>
    open ? [
        { id: 'go-home', label: 'Home', group: 'Go to', keywords: 'new set paste notes quiz', run: () => goTo('home') },
        { id: 'go-ask', label: 'Ask AI', group: 'Go to', keywords: 'chat assistant', run: () => goTo('ask') },
        { id: 'go-study', label: 'Study', group: 'Go to', hint: totalDue ? `${totalDue} due` : undefined, keywords: 'flashcards learn test recall blanks practise games play match memory crossword true false assemble', run: () => goTo('study') },
        { id: 'go-dashboard', label: 'Progress', group: 'Go to', keywords: 'dashboard streak goal stats', run: () => goTo('dashboard') },
        { id: 'go-notes', label: 'Notes', group: 'Go to', keywords: 'library write saved notes folders photos', run: () => goTo('notes') },
        { id: 'go-sets', label: 'Sets and quizzes', group: 'Go to', hint: recent.length ? `${recent.length} sets` : undefined, keywords: 'library flashcards card sets decks study sets', run: () => goTo('sets') },
        { id: 'go-quizzes', label: 'Quizzes', group: 'Go to', keywords: 'multiple choice test questions', run: () => goTo('quizzes') },
        { id: 'go-presentations', label: 'Presentations', group: 'Go to', keywords: 'slides deck present', run: () => goTo('presentations') },
        { id: 'go-review', label: 'Review', group: 'Go to', hint: totalDue ? `${totalDue} due` : undefined, run: openReview },
        ...(() => {
          const current = (openSetId ? recent.find((item) => item.id === openSetId) : undefined) ?? recent[0];
          return current
            ? MODES.map((m) => ({
                id: `mode-${current.id}-${m.id}`,
                label: m.kind === 'game' ? `Play ${m.label}` : m.id === 'blanks' ? 'Fill in blanks' : `Study with ${m.label}`,
                group: 'Study',
                hint: current.title,
                keywords: `${m.label} ${m.blurb} ${current.title}${m.id === 'match' ? ' memory concentration' : ''}`,
                run: () => openRoute({ view: 'set', setId: current.id, mode: m.id })
              }))
            : [];
        })(),
        ...(() => {
          const paths = new Map(folderOptions(folders).map(({ id, label }) => [id, label]));
          // The picker limits displayed depth, but the palette still needs to reach every saved folder.
          return folders.map((f) => ({ id: `folder-${f.id}`, label: paths.get(f.id) ?? f.name, group: 'Folders', run: () => openFolder(f.id) }));
        })(),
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
        { id: 'new-note', label: 'New note', group: 'Actions', keywords: 'write', run: () => newNote(view === 'folder' ? itemId : null) },
        { id: 'new-presentation', label: 'New presentation', group: 'Actions', keywords: 'slides deck blank', run: () => newDeck(view === 'folder' ? itemId : null) },
        { id: 'new-quiz', label: 'New quiz', group: 'Actions', keywords: 'questions multiple choice blank by hand', run: () => newQuiz(view === 'folder' ? itemId : null) },
        { id: 'ask', label: 'Ask AI in the side panel', group: 'Actions', hint: `${MOD_KEY}J`, run: () => setAskOpen(true) },
        { id: 'add-sources', label: 'Add sources', group: 'Actions', keywords: 'upload files pdf word powerpoint slides folder import notes zip', run: onAddSources },
        {
          id: 'import',
          label: 'Import cards',
          group: 'Actions',
          keywords: 'csv quizlet anki spreadsheet',
          run: () => {
            goTo('sets');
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

  return { view, setView, itemId, settingsSection, reviewReturn, goTo, openRoute, openSettings, openSet, openStudy, openFolder, openSets, newNote, newDeck, startEditingDeckId, newQuiz, startEditingQuizId, newFolder, newSet, makeSetFromNote, openNoteInMode, openMixInMode, openQuizInMode, openDeckInMode, openReview, closeReview, openMode, replaceRoute, buildCommands };
}
