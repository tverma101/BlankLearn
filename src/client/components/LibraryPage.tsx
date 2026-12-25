/**
 * What the learner has saved, shown in two places that never mix.
 * Notes: folders first, then notes as cards and presentations as rows; drag
 * them onto a folder or a folder in the trail, or use "Move to folder". Study:
 * the sets and quizzes from every folder, as the Study page's short list and as
 * a page of their own. Notes, presentations and sets can be ticked (or picked
 * with Shift and Ctrl/Cmd+click) to move or delete together.
 */
import { clientStorage, flushClientStorage } from '../clientStorage';
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import type { CardPair, SetBackup } from '../cardIO';
import { LIBRARY_SORT_KEY, LIBRARY_SORTS, readLibrarySort, sortLibrary, type LibrarySort } from '../librarySort';
import {
  canNestFolder,
  childFolders,
  colorFolder,
  createFolder,
  createFolderPath,
  effectiveParentIds,
  effectiveParentOf,
  folderOptions,
  folderPath,
  folderStore,
  FOLDER_COLORS,
  MAX_FOLDER_DEPTH,
  renameFolder,
  type Folder,
  type FolderColor
} from '../folders';
import { createNotes, isPhotoOnly, notePicture, noteStore, notePreview, noteTitle, type Note } from '../notes';
import type { ImportedCardGroup, ImportedNoteFile } from '../importFiles';
import type { FileDrop } from '../sourceFiles';
import { folderAndBelow } from '../studyMix';
import { bringsFiles, takeDrop } from '../useFileDrop';
import { quizStore, type Quiz } from '../quizzes';
import { deckStore, deckText, type Deck } from '../decks';
import { dueCount, memorizedCount, quizDueCount } from '../progress';
import { DEFAULT_EXAM_CAPACITY, MAX_EXAM_CAPACITY, PAST_EXAM_DATE_MESSAGE, activeExamDate, examLabel, todayInputValue, validExamCapacity } from '../exam';
import { canonicalSetId, loadRecent, type RecentQuiz } from '../recent';
import { loadProgress } from '../studyStore';
import { mediaAssetsForMarkdown, mediaIdsIn, restoreMediaAssets, sweepOrphanMediaSoon } from '../media';
import { useMediaQuery } from '../appShared';
import FolderArt from './FolderArt';
import FolderPicker from './FolderPicker';
import NavIcon from './NavIcon';
import HoverCard, { SetPeek } from './HoverCard';
import SearchResultsMore, { SEARCH_RESULT_BATCH } from './SearchResultsMore';
import ImportPanel from './ImportPanel';
import ItemLead from './ItemRow';
import PhotoThumb from './PhotoThumb';
import { MoreMenu } from './PopMenu';
import SetTile from './SetTile';
import { growFrom } from '../motion';
import '../styles/study.css';
import type { ToastValue } from './Toast';
import type { ShareableItem } from '../share';
import '../styles/library.css';
import '../styles/sources.css';

/** The share panel (and its compressor) loads only when Share link is pressed. */
const ShareLinkDialog = lazy(() => import('./ShareLink'));

/** Things added together share a time, so a pile of photos falls back to its names: page 2 before page 10. */
const titleOrder = (a: Item, b: Item) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true });
const byTitle = (a: Item, b: Item) => titleOrder(a, b) || b.updatedAt - a.updatedAt;
const newestFirst = (a: Item, b: Item) => b.updatedAt - a.updatedAt || titleOrder(a, b);

/** "Photo", or how long a scan is. */
const photoMeta = (note: Note): string => {
  const pages = mediaIdsIn([note.body]).length;
  return pages > 1 ? `${pages} pages` : 'Photo';
};

export type LibraryPageProps = {
  /** Notes holds folders, notes and presentations; Study holds sets and quizzes. */
  place: 'notes' | 'study';
  /** The folder on screen, or in Study the one folder the list is narrowed to; null is everything. */
  folderId: string | null;
  /** #/presentations shows presentations alone; #/quizzes opens the list on its quizzes. */
  kindFilter?: 'quiz' | 'deck';
  /** The Study page's short list: only this many rows, under a heading, with a way to the rest. */
  limit?: number;
  /** Open the sets and quizzes, all of them or one folder's. */
  onOpenSets: (folderId: string | null) => void;
  onGoStudy: () => void;
  sets: readonly RecentQuiz[];
  day: number;
  onOpenFolder: (id: string | null) => void;
  /** The open folder no longer exists: show everything instead, without a step back to it. */
  onFolderGone?: () => void;
  onOpenSet: (id: string) => void;
  /** Open the Study page on a set or folder. */
  onStudySet: (id: string) => void;
  onStudyFolder: (id: string) => void;
  onOpenNote: (id: string) => void;
  onOpenQuiz: (id: string) => void;
  onOpenDeck: (id: string) => void;
  onNewNote: (folderId: string | null) => void;
  /** Start a blank presentation; absent where the screen does not offer it. */
  onNewDeck?: (folderId: string | null) => void;
  /** Start a quiz by hand, in the open folder. */
  onNewQuiz?: (folderId: string | null) => void;
  onNewSet: (folderId: string | null) => void;
  /** Open Add sources for a folder, with any files already dropped on it. */
  onAddSources: (folderId: string | null, drop?: FileDrop) => void;
  onAskAi: (folderId: string | null) => void;
  onTrySample: () => void;
  onMoveSets: (ids: readonly string[], folderId: string | null) => void;
  onDeleteSets: (ids: readonly string[]) => void;
  onMergeSets: (ids: readonly string[]) => void;
  onExportSets: (ids: readonly string[]) => void;
  onImportSet: (cards: CardPair[], title: string, folderId: string | null) => void | Promise<void>;
  /** Anki decks: one set per deck, folders from the deck hierarchy, under the folder on screen when a deck has none. */
  onImportGroups?: (groups: ImportedCardGroup[], baseFolderId: string | null) => void;
  onRestoreSet: (backup: SetBackup) => void;
  importOpen: boolean;
  onImportOpen: (open: boolean) => void;
  showToast: (toast: ToastValue) => void;
};

type Kind = 'set' | 'note' | 'quiz' | 'deck';
type Tab = 'all' | Kind;
type Item = {
  kind: Kind;
  id: string;
  title: string;
  folderId: string | null;
  updatedAt: number;
  set?: RecentQuiz;
  note?: Note;
  quiz?: Quiz;
  deck?: Deck;
};
/** What a drag from this page carries: the ids of its rows, under a type no text field would paste. */
const DRAG_TYPE = 'application/x-blanklearn-items';
/** The parts of a row that open it: Shift and Ctrl/Cmd+click there pick the row instead. */
const OPENS = '.note-card-open, .item-lead, .home-tile';
const NOUNS: Record<Kind, readonly [one: string, many: string]> = { set: ['set', 'sets'], note: ['note', 'notes'], quiz: ['quiz', 'quizzes'], deck: ['presentation', 'presentations'] };
/** "3 notes", or "3 items" when they are not all of one kind. */
const countItems = (items: readonly Item[]): string => {
  const [one, many] = items.every((item) => item.kind === items[0]?.kind) && items[0] ? NOUNS[items[0].kind] : ['item', 'items'];
  return countOf(items.length, one, many);
};

/** Which kinds each place holds, in the order they are listed. */
const PLACE_KINDS: Record<LibraryPageProps['place'], readonly Kind[]> = { notes: ['note', 'deck'], study: ['set', 'quiz'] };

const countOf = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
/** What a folder's tile counts, in the order its page and then Study show them. */
const FOLDER_HOLDS: ReadonlyArray<readonly [Kind | 'folder', one: string, many?: string]> = [['folder', 'folder'], ['note', 'note'], ['deck', 'presentation'], ['set', 'set'], ['quiz', 'quiz', 'quizzes']];

/** "2 sets and 1 quiz"; empty when there are neither. */
const setsAndQuizzes = (sets: number, quizzes: number): string => [sets ? countOf(sets, 'set') : '', quizzes ? countOf(quizzes, 'quiz', 'quizzes') : ''].filter(Boolean).join(' and ');

/** Search text with accents and spacing folded away, so "cafe" finds "Café" and a line break reads as a space. */
const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

function formatDate(updatedAt: number): string {
  const day = 24 * 60 * 60 * 1000;
  const startOfToday = new Date().setHours(0, 0, 0, 0);
  if (updatedAt >= startOfToday) return 'Today';
  if (updatedAt >= startOfToday - day) return 'Yesterday';
  return new Date(updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Arrow-key handling shared by the menus on this page. */
function menuKeys(event: KeyboardEvent<HTMLElement>, close: () => void, focusBack?: () => void) {
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
  const at = items.indexOf(document.activeElement as HTMLElement);
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    close();
    focusBack?.();
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    const next = items[(at + step + items.length) % items.length];
    next?.focus();
  } else if (event.key === 'Home') {
    event.preventDefault();
    items[0]?.focus();
  } else if (event.key === 'End') {
    event.preventDefault();
    items[items.length - 1]?.focus();
  } else if (event.key === 'Tab') {
    close();
  }
}

/**
 * Put focus back on a row's Move button when its popover closes. The row
 * may be gone by then (moved out of the folder being browsed); only then
 * fall back to the main panel instead of stranding focus on <body>.
 */
function focusMoveTrigger(trigger: HTMLElement | null) {
  trigger?.focus();
  requestAnimationFrame(() => {
    if (trigger?.isConnected) return;
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) {
      document.getElementById('document-panel')?.focus({ preventScroll: false });
    }
  });
}

/** Close a menu when a press lands outside it. */
function useOutsideClose(ref: { current: HTMLElement | null }, open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onPress = (event: PointerEvent) => {
      if (ref.current && event.target instanceof Node && !ref.current.contains(event.target)) close();
    };
    document.addEventListener('pointerdown', onPress);
    return () => document.removeEventListener('pointerdown', onPress);
  }, [ref, open, close]);
}

export default function LibraryPage(props: LibraryPageProps) {
  const { place, folderId, sets, day, showToast, limit } = props;
  const inStudy = place === 'study';
  const onlyDecks = props.kindFilter === 'deck';
  const folders = folderStore.useAll();
  const notes = noteStore.useAll();
  const quizzes = quizStore.useAll();
  const decks = deckStore.useAll();

  const [search, setSearch] = useState('');
  const [searchLimit, setSearchLimit] = useState(SEARCH_RESULT_BATCH);
  const changeSearch = (value: string) => {
    setSearch(value);
    setSearchLimit(SEARCH_RESULT_BATCH);
  };
  const [sort, setSortState] = useState<LibrarySort>(readLibrarySort);
  const [tab, setTabState] = useState<Tab>(props.kindFilter ?? 'all');
  const setTab = (next: Tab) => {
    setTabState(next);
    setSearchLimit(SEARCH_RESULT_BATCH);
  };
  // The address says what to start on: #/quizzes on quizzes, the others on everything they hold.
  const routeFilter = useRef({ place, kindFilter: props.kindFilter });
  useEffect(() => {
    // The initial state already matches the address. A lazy page may receive
    // its first search input before passive effects run: don't erase it.
    if (routeFilter.current.place === place && routeFilter.current.kindFilter === props.kindFilter) return;
    routeFilter.current = { place, kindFilter: props.kindFilter };
    setTab(props.kindFilter ?? 'all');
    changeSearch('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place, props.kindFilter]);
  const [selected, setSelected] = useState<string[]>([]);
  /** The row last picked by hand: a Shift+click picks everything from it. */
  const pickedFrom = useRef<string | null>(null);
  // Ticks belong to the list on screen: changing folder, search or tab clears
  // them, so the bulk bar and drags never act on rows the learner cannot see.
  useEffect(() => {
    pickedFrom.current = null;
    setSelected([]);
  }, [folderId, props.kindFilter, search, tab]);
  // While focused, the Reviews/day field shows the learner's draft (even an
  // empty or unfinished one); the stored value returns on blur.
  const [capacityDraft, setCapacityDraft] = useState<string | null>(null);
  const [examDateErrorFolder, setExamDateErrorFolder] = useState<string | null>(null);
  const [capacityFocused, setCapacityFocused] = useState(false);
  useEffect(() => {
    setCapacityFocused(false);
    setCapacityDraft(null);
  }, [folderId]);
  /** On a phone the header is one row: search opens from its icon, and the trail is a back button. */
  const phone = useMediaQuery('(max-width: 640px)');
  const [searchOpen, setSearchOpen] = useState(false);
  const [examOpen, setExamOpen] = useState(false);
  useEffect(() => {
    setSearchOpen(false);
    setExamOpen(false);
  }, [folderId]);
  const [newOpen, setNewOpen] = useState(false);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [folderMenuId, setFolderMenuId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [movingFolderId, setMovingFolderId] = useState<string | null>(null);
  const [moveFor, setMoveFor] = useState<string | null>(null);
  const [shareItem, setShareItem] = useState<Item | null>(null);
  const [bulkMoveOpen, setBulkMoveOpen] = useState(false);
  const headingId = limit ? 'study-sets-heading' : 'library-heading';
  const [dropOn, setDropOn] = useState<string | null>(null);
  const newMenuRef = useRef<HTMLDivElement>(null);
  const folderMenuRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<readonly string[] | null>(null);
  const newButtonRef = useRef<HTMLButtonElement>(null);
  const folderTriggerRefs = useRef(new Map<string, HTMLButtonElement>());
  const bulkMoveButtonRef = useRef<HTMLButtonElement>(null);

  useOutsideClose(newMenuRef, newOpen, () => setNewOpen(false));
  useOutsideClose(folderMenuRef, folderMenuId !== null, () => setFolderMenuId(null));

  const folderIds = new Set(folders.map((f) => f.id));
  /** A folder that no longer exists counts as no folder. */
  const inFolder = (id: string | null | undefined): string | null => (id && folderIds.has(id) ? id : null);
  const folderName = (id: string | null): string => folderPath(folders, id).map((f) => f.name).join(' / ');
  const currentId = inFolder(folderId);
  const currentFolder = currentId ? folders.find((f) => f.id === currentId) : undefined;
  // A link (or another tab) naming a folder that is gone lands on the library,
  // address included, instead of showing the top level under the folder's URL.
  const folderGone = Boolean(folderId && !currentFolder);
  const leaveFolder = props.onFolderGone ?? (() => props.onOpenFolder(null));
  useEffect(() => {
    if (folderGone) leaveFolder();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folderGone]);
  const path = folderPath(folders, currentId);
  const changeFolderExam = (change: { examDate?: string | null; examCapacity?: number | null }) => {
    if (!currentFolder) return;
    folderStore.change(currentFolder.id, (folder) => {
      const next = { ...folder };
      if (change.examDate === null) delete next.examDate;
      else {
        const examDate = activeExamDate(change.examDate);
        if (examDate) next.examDate = examDate;
      }
      if (change.examCapacity === null) delete next.examCapacity;
      else {
        const examCapacity = validExamCapacity(change.examCapacity);
        if (examCapacity) next.examCapacity = examCapacity;
      }
      return next;
    });
  };

  const query = fold(search);
  const searching = query.length > 0;
  // Study lists sets and quizzes from every folder, or from one folder and those inside it.
  const acrossFolders = searching || inStudy || onlyDecks;
  const below = currentId ? folderAndBelow(folders, currentId) : null;
  const kinds: readonly Kind[] = onlyDecks ? ['deck'] : PLACE_KINDS[place];

  const allItems: Item[] = [
    ...sets.map((set) => ({ kind: 'set' as const, id: set.id, title: set.title, folderId: inFolder(set.folderId), updatedAt: set.updatedAt, set })),
    ...notes.map((note) => ({ kind: 'note' as const, id: note.id, title: noteTitle(note), folderId: inFolder(note.folderId), updatedAt: note.updatedAt, note })),
    ...quizzes.map((quiz) => ({ kind: 'quiz' as const, id: quiz.id, title: quiz.title, folderId: inFolder(quiz.folderId), updatedAt: quiz.updatedAt, quiz })),
    ...decks.map((deck) => ({ kind: 'deck' as const, id: deck.id, title: deck.title, folderId: inFolder(deck.folderId), updatedAt: deck.updatedAt, deck }))
  ];
  // Folded once per library contents, not per search keystroke: a restored
  // library can hold tens of megabytes of note text.
  const foldedById = useMemo(() => {
    const map = new Map<string, { title: string; body: string }>();
    for (const set of sets) map.set(set.id, { title: fold(set.title), body: fold(set.sourceMarkdown ?? '') });
    for (const note of notes) map.set(note.id, { title: fold(noteTitle(note)), body: fold(note.body ?? '') });
    for (const quiz of quizzes) {
      const quizText = quiz.questions.map((q) => `${q.prompt} ${q.choices.join(' ')} ${q.why}`).join(' ');
      map.set(quiz.id, { title: fold(quiz.title), body: fold(quizText) });
    }
    for (const deck of decks) map.set(deck.id, { title: fold(deck.title), body: fold(deckText(deck)) });
    return map;
  }, [sets, notes, quizzes, decks]);
  const matches = (item: Item): boolean => {
    const folded = foldedById.get(item.id);
    return Boolean(folded && (folded.title.includes(query) || folded.body.includes(query)));
  };
  const placeItems = allItems.filter((item) => kinds.includes(item.kind) && (!inStudy || !below || (item.folderId !== null && below.has(item.folderId))));
  const scoped = placeItems.filter((item) => (!searching || matches(item)) && (acrossFolders || item.folderId === currentId));
  const shownFolders = inStudy || onlyDecks
    ? []
    : searching
      ? folders.filter((f) => fold(f.name).includes(query))
      : childFolders(folders, currentId);

  const presentKinds = kinds.filter((k) => scoped.some((i) => i.kind === k));
  // Each chip carries how many of its kind this folder (or search) holds.
  const kindCounts = new Map<Kind, number>();
  for (const item of scoped) kindCounts.set(item.kind, (kindCounts.get(item.kind) ?? 0) + 1);
  // A filter chosen elsewhere (another folder, a search) may name a type that
  // is not here; fall back to everything instead of hiding what there is.
  const effTab: Tab = tab === 'all' || presentKinds.includes(tab) ? tab : 'all';
  // The search count's total is everything the tab searches: every kind here (and folders) on All, just that kind on its tab.
  const searchTotal = effTab === 'all' ? placeItems.length + (inStudy || onlyDecks ? 0 : folders.length) : placeItems.filter((item) => item.kind === effTab).length;
  const visible = effTab === 'all' ? scoped : scoped.filter((i) => i.kind === effTab);
  const scopedSets = scoped.filter((i) => i.kind === 'set').map((i) => i.set!);
  const orderedSets = sortLibrary(scopedSets, sort, day);
  const shown: Item[] = (() => {
    // Notes come before presentations, each in the chosen order; only sets have anything due or memorized.
    if (!inStudy) return kinds.flatMap((kind) => visible.filter((item) => item.kind === kind).sort(sort === 'az' ? byTitle : newestFirst));
    if (limit) return [...visible].sort(newestFirst).slice(0, limit);
    if (effTab !== 'all') {
      if (effTab === 'set') {
        const byId = new Map(visible.map((i) => [i.id, i]));
        return orderedSets.flatMap((s) => byId.get(s.id) ?? []);
      }
      return sort === 'az' ? [...visible].sort(byTitle) : [...visible].sort(newestFirst);
    }
    if (sort === 'az') return [...visible].sort(byTitle);
    if (sort === 'recent') return [...visible].sort(newestFirst);
    const byId = new Map(visible.map((i) => [i.id, i]));
    const setRows = orderedSets.flatMap((s) => byId.get(s.id) ?? []);
    const rest = visible.filter((i) => i.kind !== 'set').sort(newestFirst);
    return [...setRows, ...rest];
  })();

  // Aggregate direct contents once, rather than scanning the library for every folder card.
  const countsByFolder = new Map<string, number>();
  const countIn = (id: string | null) => {
    if (id) countsByFolder.set(id, (countsByFolder.get(id) ?? 0) + 1);
  };
  /** What each folder holds, by kind: its page lists the notes, and its sets and quizzes are in Study. */
  const kindsByFolder = new Map<string, Map<Kind | 'folder', number>>();
  const countKind = (id: string | null, kind: Kind | 'folder') => {
    if (!id) return;
    const kindsIn = kindsByFolder.get(id) ?? new Map<Kind | 'folder', number>();
    kindsByFolder.set(id, kindsIn.set(kind, (kindsIn.get(kind) ?? 0) + 1));
  };
  for (const item of allItems) {
    countIn(item.folderId);
    countKind(item.folderId, item.kind);
  }
  const parentsWithChildren = new Set<string>();
  for (const parentId of effectiveParentIds(folders).values()) {
    if (parentId) parentsWithChildren.add(parentId);
    countIn(parentId);
    countKind(parentId, 'folder');
  }
  // Build destinations only for the open picker. At two levels, a folder
  // with children can only go to the root; a leaf can also go inside a top-level folder.
  const moveOptions = movingFolderId && !parentsWithChildren.has(movingFolderId)
    ? childFolders(folders, null).filter((option) => option.id !== movingFolderId)
    : [];

  const libraryEmpty = sets.length === 0 && notes.length === 0 && quizzes.length === 0 && decks.length === 0 && folders.length === 0;
  const totalItems = placeItems.length;

  const setSort = (next: LibrarySort) => {
    setSortState(next);
    try {
      clientStorage.setItem(LIBRARY_SORT_KEY, next);
    } catch {
      // Private window refusing storage: the order still applies this visit.
    }
  };

  /** A folder id that still exists, or null: dangling ids count as the top level. */
  const normFolder = (folderId: string | null | undefined): string | null =>
    folderId && folderStore.all().some((f) => f.id === folderId) ? folderId : null;
  /** Where an item lives right now, read fresh: Undo closures hold render-time props. */
  const freshFolderOf = (kind: Kind, id: string): string | null => {
    if (kind === 'set') return normFolder(loadRecent().find((s) => s.id === id)?.folderId);
    if (kind === 'note') return normFolder(noteStore.get(id)?.folderId);
    if (kind === 'deck') return normFolder(deckStore.get(id)?.folderId);
    return normFolder(quizStore.get(id)?.folderId);
  };

  /** What a row's Share link carries: the item's content only, never its folder, progress or scores. */
  const shareableOf = (item: Item): ShareableItem | null => {
    if (item.kind === 'set' && item.set)
      return {
        kind: 'set',
        sourceMarkdown: item.set.sourceMarkdown,
        difficulty: item.set.difficulty,
        cardEdits: loadProgress(item.set.id).edits,
        ...(item.set.overrides ? { overrides: item.set.overrides } : {})
      };
    if (item.kind === 'note' && item.note) return { kind: 'note', title: item.note.title, body: item.note.body };
    if (item.kind === 'quiz' && item.quiz) return { kind: 'quiz', title: item.quiz.title, questions: item.quiz.questions };
    if (item.kind === 'deck' && item.deck) return { kind: 'deck', title: item.deck.title, theme: item.deck.theme, slides: item.deck.slides };
    return null;
  };

  /** File rows somewhere, in one write per collection, each read fresh so a concurrent edit to its text is kept. */
  const fileRows = (items: ReadonlyArray<Pick<Item, 'kind' | 'id'>>, folderId: string | null) => {
    const ids = (kind: Kind) => items.filter((item) => item.kind === kind).map((item) => item.id);
    const setIds = ids('set');
    if (setIds.length) props.onMoveSets(setIds, folderId);
    const file = <T extends { id: string }>(store: { all: () => readonly T[]; put: (...rows: T[]) => void }, kind: Kind) => {
      const moving = new Set(ids(kind));
      const rows = moving.size ? store.all().filter((row) => moving.has(row.id)).map((row) => ({ ...row, folderId })) : [];
      if (rows.length) store.put(...rows);
    };
    file(noteStore, 'note');
    file(quizStore, 'quiz');
    file(deckStore, 'deck');
  };
  const moveItems = (items: readonly Item[], folderId: string | null) => {
    const moving = items.filter((item) => item.folderId !== folderId);
    if (!moving.length) return;
    fileRows(moving, folderId);
    const what = moving.length === 1 ? moving[0]!.title : countItems(moving);
    showToast({
      text: folderId ? `Moved ${what} to ${folderName(folderId)}.` : `Moved ${what} out of ${moving.length === 1 ? 'its folder' : 'their folders'}.`,
      // Undo only what is still where this move put it.
      undo: () => {
        const still = moving.filter((item) => freshFolderOf(item.kind, item.id) === folderId);
        for (const before of new Set(still.map((item) => item.folderId))) fileRows(still.filter((item) => item.folderId === before), before);
      }
    });
  };

  /** A delete unmounts the button that had focus; land on the heading instead of <body>. */
  const focusHeadingIfStranded = () => {
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (!active || active === document.body || !active.isConnected) {
        document.getElementById(headingId)?.focus({ preventScroll: false });
      }
    });
  };

  /** Delete rows of any kind with one toast, whose Undo brings back all of them and their pictures. */
  const deleteItems = (items: readonly Item[]) => {
    if (!items.length) return;
    const setIds = items.filter((item) => item.kind === 'set').map((item) => item.id);
    if (setIds.length) props.onDeleteSets(setIds);
    const goneNotes = items.flatMap((item) => item.note ?? []);
    const goneQuizzes = items.flatMap((item) => item.quiz ?? []);
    const goneDecks = items.flatMap((item) => item.deck ?? []);
    const gone = [...goneNotes, ...goneQuizzes, ...goneDecks];
    setSelected((ids) => ids.filter((id) => !items.some((item) => item.id === id)));
    focusHeadingIfStranded();
    if (!gone.length) return;
    const texts = [...goneNotes.map((note) => note.body), ...[...goneQuizzes, ...goneDecks].map((row) => JSON.stringify(row))];
    const media = mediaAssetsForMarkdown(texts);
    if (goneNotes.length) noteStore.remove(...goneNotes.map((note) => note.id));
    if (goneQuizzes.length) quizStore.remove(...goneQuizzes.map((quiz) => quiz.id));
    if (goneDecks.length) deckStore.remove(...goneDecks.map((deck) => deck.id));
    sweepOrphanMediaSoon(mediaIdsIn(texts));
    const kind = items.every((item) => item.kind === items[0]!.kind) ? items[0]!.kind : null;
    const many = kind ? NOUNS[kind][1] : 'items';
    showToast({
      text: `Deleted ${items.length === 1 ? items[0]!.title : countItems(items)}.`,
      undo: () => {
        restoreMediaAssets(media);
        if (goneNotes.length) noteStore.put(...goneNotes);
        if (goneQuizzes.length) quizStore.put(...goneQuizzes);
        if (goneDecks.length) deckStore.put(...goneDecks);
      },
      group: { key: `delete-${many}`, count: items.length, label: (n) => `Deleted ${n} ${many}.` }
    });
  };

  /** Deleting a folder moves everything in it to its parent; Undo puts it all back. */
  const deleteFolder = (folder: Folder) => {
    // Effective parents (W3-10): the spill target and the sub-folder set come
    // from the repaired tree, so deleting a cycle member spills to the top
    // level and can never leave a folder parented to itself.
    const parent = effectiveParentOf(folders, folder.id);
    // Raw children too: a cycle member that named this folder as its parent
    // shows at the top level, and must not keep pointing at a deleted folder.
    const subs = folders.filter((f) => f.id !== folder.id && (f.parentId === folder.id || effectiveParentOf(folders, f.id) === folder.id));
    // The spill is also a folder move. As with an explicit move, never
    // introduce duplicate sibling names: their identical paths send later
    // imports and picker choices to an ambiguous destination.
    const names = new Set(childFolders(folders, parent).filter((f) => f.id !== folder.id).map((f) => f.name.toLowerCase()));
    for (const sub of subs) {
      if (effectiveParentOf(folders, sub.id) === parent) continue;
      const name = sub.name.toLowerCase();
      if (names.has(name)) {
        showToast({ text: `Cannot delete ${folder.name}: rename or move ${sub.name} first, as a folder with that name already exists at the destination.` });
        return;
      }
      names.add(name);
    }
    const childSets = sets.filter((s) => inFolder(s.folderId) === folder.id);
    const childNotes = notes.filter((n) => inFolder(n.folderId) === folder.id);
    const childQuizzes = quizzes.filter((q) => inFolder(q.folderId) === folder.id);
    const childDecks = decks.filter((d) => inFolder(d.folderId) === folder.id);
    const children = [
      ...childSets.map(({ id }) => ({ kind: 'set' as const, id })),
      ...childNotes.map(({ id }) => ({ kind: 'note' as const, id })),
      ...childQuizzes.map(({ id }) => ({ kind: 'quiz' as const, id })),
      ...childDecks.map(({ id }) => ({ kind: 'deck' as const, id }))
    ];
    const apply = (toFolder: string | null) => {
      subs.forEach((f) => folderStore.change(f.id, (row) => ({ ...row, parentId: toFolder })));
      fileRows(children, toFolder);
    };
    folderStore.remove(folder.id);
    apply(parent);
    if (currentId === folder.id) props.onOpenFolder(parent);
    showToast({
      text: `Deleted folder ${folder.name}.`,
      undo: () => {
        folderStore.put(folder);
        // Only contents still where the delete spilled them come back; anything
        // filed elsewhere since Undo would steal it out of its new folder.
        const back = children.filter((child) => freshFolderOf(child.kind, child.id) === parent);
        subs.forEach((f) => {
          const cur = folderStore.get(f.id);
          if (cur && normFolder(cur.parentId) === parent) {
            folderStore.change(f.id, (row) => ({ ...row, parentId: folder.id }));
          }
        });
        fileRows(back, folder.id);
      }
    });
    focusHeadingIfStranded();
  };

  /** A refused name (already taken beside it) says why and keeps the field open to fix. */
  const saveRename = (folder: Folder) => {
    if (renameFolder(folder.id, renameDraft)) setRenamingId(null);
    else if (renameDraft.trim()) showToast({ text: `There is already a folder called ${renameDraft.trim()} here.` });
  };

  const moveFolder = (folder: Folder, parentId: string | null) => {
    const before = inFolder(folder.parentId);
    if (before === parentId) return;
    if (childFolders(folders, parentId).some((f) => f.id !== folder.id && f.name.toLowerCase() === folder.name.toLowerCase())) {
      showToast({ text: `There is already a folder called ${folder.name} there.` });
      return;
    }
    folderStore.change(folder.id, (f) => ({ ...f, parentId }));
    showToast({
      text: parentId ? `Moved folder ${folder.name} to ${folderName(parentId)}.` : `Moved folder ${folder.name} to the top level.`,
      undo: () => {
        const cur = folderStore.get(folder.id);
        if (cur && normFolder(cur.parentId) === parentId) folderStore.change(folder.id, (f) => ({ ...f, parentId: before }));
      }
    });
  };

  const droppedIds = (event: DragEvent): readonly string[] => {
    if (dragRef.current) return dragRef.current;
    // Dragged over from another window of the app.
    try {
      const ids: unknown = JSON.parse(event.dataTransfer.getData(DRAG_TYPE));
      return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
    } catch {
      return [];
    }
  };
  const dropOnFolder = (event: DragEvent, folderId: string | null) => {
    event.preventDefault();
    setDropOn(null);
    // Files and dropped folders (whose files list can be empty) go into the folder they were dropped on.
    if (bringsFiles(event)) {
      dragRef.current = null;
      return props.onAddSources(folderId, takeDrop(event.dataTransfer));
    }
    const ids = droppedIds(event);
    dragRef.current = null;
    const items = allItems.filter((item) => ids.includes(item.id));
    if (!items.length) return;
    moveItems(items, folderId);
    setSelected([]);
  };
  /** A folder's tile, or its name in the trail: rows and files dropped here are filed in it. */
  const dropTarget = (folderId: string | null) => {
    const key = folderId ?? '__top__';
    return {
      onDragOver: (event: DragEvent) => {
        event.preventDefault();
        setDropOn(key);
      },
      onDragLeave: (event: DragEvent) => {
        // Moving over something inside the folder has not left it.
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        setDropOn((at) => (at === key ? null : at));
      },
      onDrop: (event: DragEvent) => dropOnFolder(event, folderId)
    };
  };

  /** Close the inline new-folder field and put focus back on New, where it came from. */
  const closeNewFolder = () => {
    setNewFolderOpen(false);
    newButtonRef.current?.focus();
  };

  const createNewFolder = () => {
    if (!canNestFolder(currentId)) {
      showToast({ text: 'Folders nest two levels deep. Open a top-level folder to add one inside it.' });
      closeNewFolder();
      return;
    }
    const existing = new Set(folderStore.all().map((f) => f.id));
    const folder = createFolder(newFolderName, currentId);
    if (!folder) return;
    // createFolder hands back a same-named sibling instead of a new folder.
    if (existing.has(folder.id)) {
      showToast({ text: `There is already a folder called ${folder.name} here.` });
      return;
    }
    closeNewFolder();
    setNewFolderName('');
    showToast({ text: `Created folder ${folder.name}.` });
  };

  const addSources: [string, () => void] = ['Add sources', () => props.onAddSources(currentId)];
  const askAi: [string, () => void] = ['Ask AI', () => props.onAskAi(currentId)];
  const newItems: Array<[string, () => void]> = inStudy
    ? [
        ['Study set', () => props.onNewSet(currentId)],
        ...(props.onNewQuiz ? [['Quiz', () => props.onNewQuiz!(currentId)] as [string, () => void]] : []),
        ['Import cards', () => props.onImportOpen(true)],
        addSources,
        askAi
      ]
    : [
        addSources,
        ['Note', () => props.onNewNote(currentId)],
        ...(props.onNewDeck ? [['Presentation', () => props.onNewDeck!(currentId)] as [string, () => void]] : []),
        ...(onlyDecks
          ? []
          : [
              [
                'Folder',
                () => {
                  setNewFolderOpen(true);
                  setNewFolderName('');
                }
              ] as [string, () => void]
            ]),
        askAi
      ];

  const focusMenuFirst = (selector: string) => {
    const run = () => document.querySelector<HTMLElement>(selector)?.focus();
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 0);
  };

  const folderCard = (folder: Folder): ReactNode => {
    const count = countsByFolder.get(folder.id) ?? 0;
    const holds = kindsByFolder.get(folder.id);
    const countText = FOLDER_HOLDS.flatMap(([kind, one, many]) => (holds?.get(kind) ? [countOf(holds.get(kind)!, one, many)] : [])).join(' · ') || 'Empty';
    const parentName = searching && folder.parentId ? folderName(folder.parentId) : '';
    const metaText = parentName ? `${parentName} · ${countText}` : countText;
    const menuOpen = folderMenuId === folder.id;
    return (
      <li key={folder.id} className="lib-folder-li">
        <div
          className={`lib-folder c-${folder.color}${dropOn === folder.id ? ' is-drop' : ''}`}
          {...dropTarget(folder.id)}
        >
          <FolderArt items={count} />
          <div className="lib-folder-row">
            <span className="lib-folder-text">
              <button type="button" className="lib-folder-name" onClick={() => props.onOpenFolder(folder.id)}>
                {folder.name}
              </button>
              <span className="meta lib-folder-count">{metaText}</span>
            </span>
            <span className="lib-menu-wrap" ref={menuOpen ? folderMenuRef : undefined}>
              <button
                type="button"
                ref={(el) => {
                  if (el) folderTriggerRefs.current.set(folder.id, el);
                  else folderTriggerRefs.current.delete(folder.id);
                }}
                className="lib-more"
                aria-label={`More actions for ${folder.name}`}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={() => {
                  setFolderMenuId(menuOpen ? null : folder.id);
                  if (!menuOpen) focusMenuFirst(`[data-folder-menu="${folder.id}"] [role="menuitem"]`);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowDown' && !menuOpen) {
                    event.preventDefault();
                    setFolderMenuId(folder.id);
                    focusMenuFirst(`[data-folder-menu="${folder.id}"] [role="menuitem"]`);
                  }
                }}
              >
                <span aria-hidden="true">…</span>
              </button>
              {menuOpen && (
                <span
                  className="lib-menu lib-folder-menu"
                  role="menu"
                  aria-label={`Actions for ${folder.name}`}
                  data-folder-menu={folder.id}
                  onKeyDown={(event) =>
                    menuKeys(event, () => setFolderMenuId(null), () => folderTriggerRefs.current.get(folder.id)?.focus())
                  }
                >
                  <button
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    className="lib-menu-item"
                    onClick={() => {
                      setFolderMenuId(null);
                      setRenamingId(folder.id);
                      setRenameDraft(folder.name);
                    }}
                  >
                    Rename
                  </button>
                  <span className="lib-menu-label" aria-hidden="true">Colour</span>
                  <span className="lib-swatches" role="group" aria-label="Colour">
                    {FOLDER_COLORS.map((color: FolderColor) => (
                      <button
                        key={color}
                        type="button"
                        role="menuitemradio"
                        tabIndex={-1}
                        className={`lib-swatch c-${color}${folder.color === color ? ' is-on' : ''}`}
                        aria-label={`Colour ${color}`}
                        aria-checked={folder.color === color}
                        onClick={() => {
                          colorFolder(folder.id, color);
                          setFolderMenuId(null);
                        }}
                      />
                    ))}
                  </span>
                  <button
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    className="lib-menu-item"
                    onClick={() => {
                      setFolderMenuId(null);
                      setMovingFolderId(folder.id);
                    }}
                  >
                    Move to…
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    className="lib-menu-item lib-menu-danger"
                    onClick={() => {
                      setFolderMenuId(null);
                      deleteFolder(folder);
                    }}
                  >
                    Delete
                  </button>
                </span>
              )}
            </span>
          </div>
          {renamingId === folder.id && (
            <span className="lib-folder-rename">
              <input
                className="text-input lib-rename-input"
                aria-label={`Rename ${folder.name}`}
                value={renameDraft}
                maxLength={60}
                autoFocus
                onChange={(event) => setRenameDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    saveRename(folder);
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    setRenamingId(null);
                  }
                }}
              />
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!renameDraft.trim()}
                onClick={() => {
                  saveRename(folder);
                }}
              >
                Save
              </button>
              <button type="button" className="btn btn-link" onClick={() => setRenamingId(null)}>
                Cancel
              </button>
            </span>
          )}
          {movingFolderId === folder.id && (
            <span className="lib-folder-move">
              <label className="meta" htmlFor={`lib-move-${folder.id}`}>
                Move to
              </label>
              <select
                id={`lib-move-${folder.id}`}
                className="text-input lib-folder-move-select"
                aria-label={`Move ${folder.name} to folder`}
                value={inFolder(folder.parentId) ?? ''}
                onChange={(event) => {
                  moveFolder(folder, event.target.value || null);
                  setMovingFolderId(null);
                }}
              >
                <option value="">Top level</option>
                {moveOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name}
                  </option>
                ))}
              </select>
              <button type="button" className="btn btn-link" onClick={() => setMovingFolderId(null)}>
                Cancel
              </button>
            </span>
          )}
        </div>
      </li>
    );
  };

  const folderMeta = (item: Item): string | null => (acrossFolders && item.folderId ? folderName(item.folderId) : null);
  const setMeta = (item: Item, progress: ReturnType<typeof loadProgress>, due: number): string => {
    return [
      // A set whose cards were never counted would otherwise say nothing.
      progress.cardCount === null ? formatDate(item.updatedAt) : countOf(progress.cardCount, 'card'),
      due ? `${due} due` : null,
      folderMeta(item)
    ]
      .filter(Boolean)
      .join(' · ');
  };
  const quizMetaOf = (item: Item): string => {
    const due = item.quiz ? quizDueCount(item.quiz, day) : 0;
    return [
      `${item.quiz?.questions.length ?? 0} question${item.quiz?.questions.length === 1 ? '' : 's'}`,
      item.quiz?.best ? `best ${item.quiz.best.correct}/${item.quiz.best.total}` : null,
      due ? `${due} due` : null,
      folderMeta(item)
    ]
      .filter(Boolean)
      .join(' · ');
  };

  const deckMetaOf = (item: Item): string =>
    [`${item.deck?.slides.length ?? 0} slide${item.deck?.slides.length === 1 ? '' : 's'}`, formatDate(item.updatedAt), folderMeta(item)].filter(Boolean).join(' · ');

  /** A folder with notes, photos or sets, in it or in its subfolders, can be studied whole. */
  const folderStudyable = Boolean(currentFolder && below && [...sets, ...notes].some((item) => item.folderId && below.has(item.folderId)));
  /** What this folder keeps in Study, so a class split over two pages never looks like it lost something. */
  const inStudyText = currentFolder && !inStudy && below ? setsAndQuizzes(sets.filter((s) => s.folderId && below.has(s.folderId)).length, quizzes.filter((q) => q.folderId && below.has(q.folderId)).length) : '';

  const shownFoldersVisible = shownFolders;
  const renderedFolders = searching ? shownFoldersVisible.slice(0, searchLimit) : shownFoldersVisible;
  const renderedItems = searching ? shown.slice(0, Math.max(0, searchLimit - renderedFolders.length)) : shown;
  const matchCount = shownFoldersVisible.length + shown.length;
  const renderedCount = renderedFolders.length + renderedItems.length;
  /** What can be ticked: everything listed in Notes, and the sets in Study. */
  const pickable = limit ? [] : renderedItems.filter((item) => !inStudy || item.kind === 'set');
  const pickableIds = new Set(pickable.map((item) => item.id));
  const picked = pickable.filter((item) => selected.includes(item.id));
  // An individual row move (or an edit elsewhere) can remove a row from the
  // current list without changing the folder, search or tab. Never include
  // a hidden selection in bulk actions, or silently reselect it when it returns.
  useEffect(() => {
    if (selected.some((id) => !pickableIds.has(id))) {
      setSelected((ids) => ids.filter((id) => pickableIds.has(id)));
      if (!picked.length) setBulkMoveOpen(false);
    }
  }, [selected, pickableIds, picked.length]);
  const picking = picked.length > 0;
  useEffect(() => {
    if (!picking) {
      pickedFrom.current = null;
      setBulkMoveOpen(false);
      return;
    }
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || (event.target as Element | null)?.closest?.('input[type="search"], input[type="text"], textarea, select, dialog, [role="dialog"]')) return;
      setSelected([]);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [picking]);
  const pick = (id: string, on: boolean, range = false) => {
    const from = range && pickedFrom.current ? pickable.findIndex((item) => item.id === pickedFrom.current) : -1;
    const to = pickable.findIndex((item) => item.id === id);
    const ids = from < 0 || to < 0 ? [id] : pickable.slice(Math.min(from, to), Math.max(from, to) + 1).map((item) => item.id);
    // A range grows from the same row until another is picked by hand.
    if (from < 0) pickedFrom.current = id;
    setSelected((list) => (on ? [...new Set([...list, ...ids])] : list.filter((one) => !ids.includes(one))));
  };
  /** Ctrl or Cmd+click picks a row, Shift+click everything up to it; a plain click still opens it. */
  const pickProps = (item: Item) =>
    pickableIds.has(item.id)
      ? {
          // Shift+click would also select the text in between.
          onMouseDown: (event: MouseEvent) => {
            if (event.shiftKey && (event.target as Element).closest(`${OPENS}, .row-check`)) event.preventDefault();
          },
          onClickCapture: (event: MouseEvent) => {
            if (!(event.shiftKey || event.ctrlKey || event.metaKey) || !(event.target as Element).closest(OPENS)) return;
            event.preventDefault();
            event.stopPropagation();
            pick(item.id, event.shiftKey || !selected.includes(item.id), event.shiftKey);
          }
        }
      : {};
  const tickBox = (item: Item): ReactNode =>
    pickableIds.has(item.id) && (
      <input
        type="checkbox"
        className="row-check"
        aria-label={`Select ${item.title}`}
        checked={selected.includes(item.id)}
        onChange={(event) => pick(item.id, event.target.checked, (event.nativeEvent as globalThis.MouseEvent).shiftKey)}
      />
    );

  const parentFolder = path.at(-2);
  const canSearch = totalItems > 3 || (!inStudy && !onlyDecks && folders.length > 0) || searching;
  const searchLabel = inStudy ? 'Search sets and quizzes' : onlyDecks ? 'Search presentations' : 'Search notes';
  const showSearch = searching || (searchOpen && canSearch);
  const studyButton = currentFolder && folderStudyable && (
    <button
      type="button"
      className="btn btn-outline"
      onClick={() => props.onStudyFolder(currentFolder.id)}
    >
      Study folder
    </button>
  );
  const sorts: ReadonlyArray<[LibrarySort, string]> = inStudy ? LIBRARY_SORTS : [['recent', 'Newest first'], ['az', 'A–Z']];
  const sortSelect = (
    <select className="model-picker" aria-label="Sort" value={sorts.some(([id]) => id === sort) ? sort : 'recent'} onChange={(event) => setSort(event.target.value as LibrarySort)}>
      {sorts.map(([id, label]) => (
        <option key={id} value={id}>
          {label}
        </option>
      ))}
    </select>
  );

  const openItem = (item: Item) =>
    item.kind === 'set' ? props.onOpenSet(item.id) : item.kind === 'note' ? props.onOpenNote(item.id) : item.kind === 'deck' ? props.onOpenDeck(item.id) : props.onOpenQuiz(item.id);
  const dragProps = (item: Item) => ({
    draggable: true,
    onDragStart: (event: DragEvent) => {
      // A ticked row brings the other ticked ones along.
      const ids = picked.some((one) => one.id === item.id) ? picked.map((one) => one.id) : [item.id];
      dragRef.current = ids;
      try {
        event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(ids));
        event.dataTransfer.effectAllowed = 'move';
        if (ids.length > 1) {
          const count = document.createElement('div');
          count.className = 'drag-count';
          count.textContent = countItems(picked);
          document.body.append(count);
          event.dataTransfer.setDragImage(count, -14, -6);
          setTimeout(() => count.remove(), 0);
        }
      } catch {
        // The ids kept above still carry the drop.
      }
    },
    onDragEnd: () => {
      dragRef.current = null;
      setDropOn(null);
    }
  });
  const itemMenu = (item: Item, key: string): ReactNode => (
    <MoreMenu
      title={item.title}
      className="row-more"
      groups={() => [
        {
          id: 'keep',
          items: [
            // The Study page's rows start studying, so the set's own page opens from here.
            ...(limit && item.kind === 'set' ? [{ id: 'open', label: 'Open', name: `Open ${item.title}`, icon: 'note' as const, run: () => openItem(item) }] : []),
            // Tick boxes show on hover, which a finger cannot do.
            ...(!inStudy && !selected.includes(item.id) ? [{ id: 'select', label: 'Select', name: `Select ${item.title}`, icon: 'test' as const, run: () => pick(item.id, true) }] : []),
            { id: 'share', label: 'Share link', name: `Share link for ${item.title}`, icon: 'link', run: () => setShareItem(item) },
            {
              id: 'move',
              label: 'Move to folder',
              name: `Move to folder: ${item.title}`,
              icon: 'folder',
              run: () => {
                setBulkMoveOpen(false);
                setMoveFor(key);
                requestAnimationFrame(() => document.getElementById(`move-${key}`)?.focus());
              }
            }
          ]
        },
        {
          id: 'remove',
          items: [
            {
              id: 'delete',
              label: 'Delete',
              name: `Delete ${item.title}`,
              icon: 'trash',
              danger: true,
              run: () => deleteItems([item])
            }
          ]
        }
      ]}
    />
  );
  const movePicker = (item: Item, key: string): ReactNode =>
    moveFor === key && (
      <span
        className="lib-move-pop"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.currentTarget.closest('li')?.querySelector<HTMLElement>('.row-more')?.focus();
            setMoveFor(null);
          }
        }}
        onBlur={(event) => {
          const target = event.relatedTarget as Node | null;
          if (!event.currentTarget.contains(target)) setMoveFor(null);
        }}
      >
        <FolderPicker
          id={`move-${key}`}
          label={`Folder for ${item.title}`}
          value={item.folderId}
          onChange={(folderId) => {
            const trigger = document.getElementById(`move-${key}`)?.closest('li')?.querySelector<HTMLElement>('.row-more') ?? null;
            moveItems([item], folderId);
            setMoveFor(null);
            focusMoveTrigger(trigger);
          }}
        />
        <button
          type="button"
          className="btn btn-link"
          onClick={(event) => {
            focusMoveTrigger(event.currentTarget.closest('li')?.querySelector<HTMLElement>('.row-more') ?? null);
            setMoveFor(null);
          }}
        >
          Cancel
        </button>
      </span>
    );

  /** A note looks like a page: its first words, or its photo. */
  const noteCard = (item: Item): ReactNode => {
    const key = `note-${item.id}`;
    const note = item.note!;
    const photo = notePicture(note);
    // Notes often open with their own title as a heading; the card already shows it.
    const words = notePreview(note);
    const preview = words.startsWith(item.title) && !/^[\p{L}\p{N}]/u.test(words.slice(item.title.length)) ? words.slice(item.title.length).trim() : words;
    const setId = note.setId ? canonicalSetId(sets, note.setId) : null;
    const cards = setId && sets.some((set) => set.id === setId) ? loadProgress(setId).cardCount : null;
    return (
      <li key={key} className={`library-row note-card${selected.includes(item.id) ? ' is-selected' : ''}`} {...dragProps(item)} {...pickProps(item)}>
        {tickBox(item)}
        <button type="button" className="note-card-open" onClick={() => openItem(item)}>
          <span className="note-card-title">{item.title}</span>
          {photo ? <PhotoThumb id={photo} /> : preview && <span className="note-card-text">{preview}</span>}
          <span className="note-card-foot">
            <span>{[isPhotoOnly(note) ? photoMeta(note) : null, formatDate(item.updatedAt), folderMeta(item)].filter(Boolean).join(' · ')}</span>
            {cards ? <span className="note-card-cards">{countOf(cards, 'card')}</span> : null}
          </span>
        </button>
        {itemMenu(item, key)}
        {movePicker(item, key)}
      </li>
    );
  };

  const itemRow = (item: Item): ReactNode => {
    const isSet = item.kind === 'set';
    const progress = isSet ? loadProgress(item.id) : null;
    const memorized = progress ? memorizedCount(progress) : 0;
    const due = progress ? dueCount(progress, day) : 0;
    const ticked = pickableIds.has(item.id) && selected.includes(item.id);
    const key = `${item.kind}-${item.id}`;
    const tile = inStudy && !limit;
    const lead = tile ? (
      <SetTile
        title={item.title}
        meta={isSet && progress ? setMeta(item, progress, due) : `Quiz · ${quizMetaOf(item)}`}
        markdown={item.set?.sourceMarkdown}
        known={memorized}
        cards={progress?.cardCount}
        onOpen={(picture) => (isSet ? openItem(item) : growFrom(picture, () => openItem(item)))}
      />
    ) : (
      <ItemLead
        kind={item.kind}
        title={item.title}
        meta={isSet && progress ? setMeta(item, progress, due) : item.kind === 'deck' ? deckMetaOf(item) : quizMetaOf(item)}
        go={item.kind === 'quiz' ? 'Take quiz' : item.kind === 'deck' ? 'Present' : limit ? 'Study' : 'Open'}
        onOpen={() => (limit && isSet ? props.onStudySet(item.id) : openItem(item))}
      />
    );
    return (
      <li key={key} className={`library-row ${tile ? 'set-tile' : 'item-row'}${ticked ? ' is-selected' : ''}`} {...(inStudy ? {} : dragProps(item))} {...pickProps(item)}>
        {tickBox(item)}
        {isSet && progress && !limit ? (
          <HoverCard
            card={
              <SetPeek
                title={item.title}
                cards={progress.cardCount}
                memorized={memorized}
                facts={[
                  due ? `${due} due` : 'nothing due',
                  progress.testBest === null ? null : `test best ${progress.testBest}%`,
                  `saved ${formatDate(item.updatedAt)}`
                ].filter((f): f is string => Boolean(f))}
                onStudy={() => props.onStudySet(item.id)}
              />
            }
          >
            {lead}
          </HoverCard>
        ) : (
          lead
        )}
        {itemMenu(item, key)}
        {movePicker(item, key)}
      </li>
    );
  };

  const shareDialog = shareItem && shareableOf(shareItem) && (
    <Suspense fallback={null}>
      <ShareLinkDialog key={`${shareItem.kind}-${shareItem.id}`} item={shareableOf(shareItem)!} onClose={() => setShareItem(null)} />
    </Suspense>
  );

  if (limit) {
    return (
      <section className="study-sets" aria-labelledby={headingId}>
        <div className="lib-section-head">
          <h2 id={headingId} className="lib-section-title" tabIndex={-1}>
            Your sets and quizzes
          </h2>
          {totalItems > 0 && <span className="meta">{totalItems}</span>}
          <button type="button" className="btn btn-link" onClick={() => props.onOpenSets(null)}>
            {totalItems > 0 ? 'See all' : 'Add one'}
          </button>
        </div>
        {shareDialog}
        {shown.length > 0 ? <ul className="item-list">{shown.map(itemRow)}</ul> : <p className="meta">None yet. Sets made from your notes, cards you import and quizzes all go here.</p>}
      </section>
    );
  }

  const noteItems = renderedItems.filter((item) => item.kind === 'note');
  const rowItems = renderedItems.filter((item) => item.kind !== 'note');
  const deckTotal = shown.filter((item) => item.kind === 'deck').length;
  const title = currentFolder && !inStudy ? currentFolder.name : inStudy ? 'Sets and quizzes' : onlyDecks ? 'Presentations' : 'Notes';
  /** Where the phone's back button goes: up a folder, or to the page this one belongs to. */
  const back: { to: string; run: () => void } | null = inStudy
    ? { to: 'Study', run: props.onGoStudy }
    : currentFolder || onlyDecks
      ? { to: parentFolder?.name ?? 'Notes', run: () => props.onOpenFolder(parentFolder?.id ?? null) }
      : null;

  return (
    <section className="library lib-page" aria-labelledby="library-heading">
      {(inStudy || onlyDecks) && !phone && (
        <nav className="crumb lib-crumb" aria-label="Breadcrumb">
          <ol>
            <li>
              <button type="button" className="crumb-link" onClick={() => (inStudy ? props.onGoStudy() : props.onOpenFolder(null))}>
                {inStudy ? 'Study' : 'Notes'}
              </button>
            </li>
            <li>
              <span aria-current="page">{title}</span>
            </li>
          </ol>
        </nav>
      )}
      {currentFolder && !inStudy && !phone && (
        <nav
          className="crumb lib-crumb"
          aria-label="Breadcrumb"
        >
          <ol>
            <li className={dropOn === '__top__' ? 'is-drop' : undefined} {...dropTarget(null)}>
              <button type="button" className="crumb-link" onClick={() => props.onOpenFolder(null)}>
                Notes
              </button>
            </li>
            {path.map((folder, i) =>
              i === path.length - 1 ? (
                <li key={folder.id}>
                  <span aria-current="page">{folder.name}</span>
                </li>
              ) : (
                <li key={folder.id} className={dropOn === folder.id ? 'is-drop' : undefined} {...dropTarget(folder.id)}>
                  <button type="button" className="crumb-link" onClick={() => props.onOpenFolder(folder.id)}>
                    {folder.name}
                  </button>
                </li>
              )
            )}
          </ol>
        </nav>
      )}
      <div className="page-head-row lib-head">
        {phone && back && (
          <button type="button" className="icon-more lib-back" aria-label={`Back to ${back.to}`} onClick={back.run}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M15 5l-7 7 7 7" />
            </svg>
          </button>
        )}
        <h2 id="library-heading" className="page-title" tabIndex={-1} title={phone ? title : undefined}>
          {title}
        </h2>
        <div className="page-tools lib-tools">
          {phone && canSearch && (
            <button
              type="button"
              className="icon-more"
              aria-label={showSearch ? 'Close search' : 'Search'}
              aria-expanded={showSearch}
              onClick={() => {
                if (showSearch) changeSearch('');
                setSearchOpen(!showSearch);
              }}
            >
              <NavIcon name="search" />
            </button>
          )}
          {phone && totalItems > 1 && (
            <label className="icon-more lib-sort-icon">
              <NavIcon name="sort" />
              {sortSelect}
            </label>
          )}
          {!phone && !inStudy && studyButton}
          <span className="lib-new-wrap" ref={newMenuRef}>
            <button
              ref={newButtonRef}
              type="button"
              className="btn btn-primary lib-new-button"
              aria-haspopup="menu"
              aria-expanded={newOpen}
              onClick={() => {
                // A menu button opens onto its first item, from Enter and Space as from a click.
                setNewOpen(!newOpen);
                if (!newOpen) focusMenuFirst('[data-new-menu] [role="menuitem"]');
              }}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown' && !newOpen) {
                  event.preventDefault();
                  setNewOpen(true);
                  focusMenuFirst('[data-new-menu] [role="menuitem"]');
                }
              }}
            >
              <NavIcon name="new" />
              <span className="lib-new-word">Add</span>
              <span className="pop-caret" aria-hidden="true" />
            </button>
            {newOpen && (
              <span
                className="lib-menu lib-new-menu"
                role="menu"
                aria-label="Add"
                data-new-menu=""
                onKeyDown={(event) => menuKeys(event, () => setNewOpen(false), () => newButtonRef.current?.focus())}
              >
                {newItems.map(([label, run]) => (
                  <button
                    key={label}
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    className="lib-menu-item"
                    onClick={() => {
                      setNewOpen(false);
                      run();
                    }}
                  >
                    {label}
                  </button>
                ))}
              </span>
            )}
          </span>
        </div>
      </div>
      {currentFolder && !inStudy && (
        <div className="meta lib-meta">
          {inStudyText && (
            <button type="button" className="btn btn-link" onClick={() => props.onOpenSets(currentFolder.id)}>
              {inStudyText} in Study
            </button>
          )}
          <button type="button" className="btn btn-link" aria-expanded={examOpen} aria-controls="lib-exam-plan" onClick={() => setExamOpen(!examOpen)}>
            {examLabel(currentFolder)}
          </button>
        </div>
      )}
      {currentFolder && !inStudy && examOpen && (
        <div id="lib-exam-plan" className="exam-plan lib-exam-plan" role="group" aria-label="Folder exam plan">
          <div className="exam-controls">
            <label>
              Folder exam date
              <input
                className="text-input"
                type="date"
                min={todayInputValue()}
                value={currentFolder.examDate ?? ''}
                aria-invalid={examDateErrorFolder === currentFolder.id || undefined}
                onChange={(event) => {
                  const value = event.target.value;
                  const invalid = !!value && !activeExamDate(value);
                  setExamDateErrorFolder(invalid ? currentFolder.id : null);
                  if (!invalid) changeFolderExam({ examDate: value || null });
                }}
              />
            </label>
            <label>
              Reviews/day
              <input
                className="text-input"
                type="number"
                min={1}
                max={MAX_EXAM_CAPACITY}
                value={
                  capacityFocused && capacityDraft !== null
                    ? capacityDraft
                    : (currentFolder.examCapacity ?? DEFAULT_EXAM_CAPACITY)
                }
                onFocus={() => {
                  setCapacityFocused(true);
                  setCapacityDraft(String(currentFolder.examCapacity ?? DEFAULT_EXAM_CAPACITY));
                }}
                onBlur={() => setCapacityFocused(false)}
                onChange={(event) => {
                  setCapacityDraft(event.target.value);
                  if (event.target.value === '') return changeFolderExam({ examCapacity: null });
                  const capacity = Number(event.target.value);
                  if (Number.isInteger(capacity) && capacity >= 1 && capacity <= MAX_EXAM_CAPACITY) changeFolderExam({ examCapacity: capacity });
                }}
              />
            </label>
          </div>
          {examDateErrorFolder === currentFolder.id && <p className="field-error" role="alert">{PAST_EXAM_DATE_MESSAGE}</p>}
          {currentFolder.examDate && <p className="meta">{activeExamDate(currentFolder.examDate)
            ? 'Sets in this folder use it unless they have their own exam date.'
            : 'This exam date has passed and is not used for study plans.'}</p>}
        </div>
      )}
      {props.importOpen && (
        <ImportPanel
          askTitle
          actionLabel={(n) => (n ? `Create set with ${n} ${n === 1 ? 'card' : 'cards'}` : 'Create set')}
          onImport={(pairs, title) => props.onImportSet(pairs, title, currentId)}
          onImportMany={props.onImportGroups ? (groups) => props.onImportGroups?.(groups, currentId) : undefined}
          onImportNotes={(notes: ImportedNoteFile[]) => {
            // One storage write for the whole zip, and the toast waits for it
            // to commit: a per-note loop queued a whole-list write per note, so
            // closing the tab could silently keep only the committed prefix.
            const folderByPath = new Map<string, string | null>();
            createNotes(
              notes.map((note) => {
                let folderId: string | null;
                if (!note.folderPath.length) {
                  // Notes at the zip's root go in the folder on screen, like decks without a folder path.
                  folderId = currentId;
                } else {
                  const key = note.folderPath.join('/');
                  if (!folderByPath.has(key)) folderByPath.set(key, createFolderPath(note.folderPath));
                  folderId = folderByPath.get(key) ?? null;
                }
                return { title: note.title, body: note.body, folderId };
              })
            );
            props.onImportOpen(false);
            void flushClientStorage()
              .catch(() => undefined)
              .then(() => props.showToast({ text: `Imported ${countOf(notes.length, 'note')} into Notes.` }));
          }}
          onBackup={(backup) => props.onRestoreSet(backup)}
          onCancel={() => props.onImportOpen(false)}
        />
      )}
      {newFolderOpen && (
        <div className="lib-new-folder">
          <label className="sr-only" htmlFor="lib-new-folder-name">
            New folder name
          </label>
          <input
            id="lib-new-folder-name"
            className="text-input lib-new-folder-input"
            value={newFolderName}
            placeholder="Folder name"
            maxLength={60}
            autoFocus
            onChange={(event) => setNewFolderName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                createNewFolder();
              } else if (event.key === 'Escape') {
                event.preventDefault();
                closeNewFolder();
              }
            }}
          />
          <button type="button" className="btn btn-primary btn-sm" disabled={!newFolderName.trim()} onClick={createNewFolder}>
            Create folder
          </button>
          <button type="button" className="btn btn-link" onClick={closeNewFolder}>
            Cancel
          </button>
        </div>
      )}
      {(phone ? showSearch || (inStudy && folders.length > 0) : totalItems > 1 || canSearch || (inStudy && folders.length > 0)) && (
        <div className="library-search lib-search">
          {(phone ? showSearch : canSearch) && (
            <>
              <label className="sr-only" htmlFor="library-search">
                {searchLabel}
              </label>
              <input
                id="library-search"
                className="text-input"
                type="search"
                value={search}
                placeholder={searchLabel}
                autoFocus={phone && searchOpen}
                onChange={(event) => changeSearch(event.target.value)}
              />
              {searching && (
                <span className="meta">
                  {shown.length + shownFoldersVisible.length} of {searchTotal}
                </span>
              )}
            </>
          )}
          {inStudy && folders.length > 0 && (
            <label className="sort-pick">
              <span className="meta">Folder</span>
              <select className="model-picker lib-folder-filter" aria-label="Folder" value={currentId ?? ''} onChange={(event) => props.onOpenSets(event.target.value || null)}>
                <option value="">All</option>
                {folderOptions(folders).map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!phone && totalItems > 1 && (
            <label className="sort-pick">
              <span className="meta">Sort</span>
              {sortSelect}
            </label>
          )}
        </div>
      )}
      {inStudy && presentKinds.length > 1 && (
        <div className="lib-tabs" role="group" aria-label="Filter by type">
          <button type="button" className={`lib-tab${effTab === 'all' ? ' is-on' : ''}`} aria-pressed={effTab === 'all'} onClick={() => setTab('all')}>
            All <span className="lib-tab-count">{scoped.length}</span>
          </button>
          {presentKinds.map((kind) => (
            <button
              key={kind}
              type="button"
              className={`lib-tab${effTab === kind ? ' is-on' : ''}`}
              aria-pressed={effTab === kind}
              onClick={() => setTab(kind)}
            >
              {kind === 'set' ? 'Study sets' : 'Quizzes'}{' '}
              <span className="lib-tab-count">{kindCounts.get(kind) ?? 0}</span>
            </button>
          ))}
        </div>
      )}
      {shareDialog}
      {searching && shown.length === 0 && shownFoldersVisible.length === 0 && (
        <p className="meta lib-no-match">
          Nothing matches “{search.trim()}”.{' '}
          <button type="button" className="btn btn-link" onClick={() => changeSearch('')}>
            Clear search
          </button>
        </p>
      )}
      {shownFoldersVisible.length > 0 && (
        <ul className="lib-folders" aria-label="Folders">
          {renderedFolders.map(folderCard)}
        </ul>
      )}
      {libraryEmpty && !inStudy && !onlyDecks ? (
        <div className="source-invite">
          <h3>Nothing saved yet</h3>
          <p>Drop in all your notes at once: PDFs, slides, photos, Word files, a whole folder, or cards from Quizlet and Anki. They're read right here in your browser.</p>
          <div className="btn-row">
            <button type="button" className="btn btn-primary" onClick={() => props.onAddSources(null)}>
              Add sources
            </button>
            <button type="button" className="btn btn-outline" onClick={() => props.onNewNote(null)}>
              New note
            </button>
            <button type="button" className="btn btn-outline" onClick={props.onTrySample}>
              Try the sample
            </button>
          </div>
        </div>
      ) : !searching && shownFoldersVisible.length === 0 && shown.length === 0 ? (
        <>
          {phone && !inStudy && studyButton && <div className="lib-study">{studyButton}</div>}
          <div className="source-invite">
          <h3>{inStudy ? 'No sets or quizzes here yet' : onlyDecks ? 'No presentations yet' : currentFolder ? 'No notes here yet' : 'No notes yet'}</h3>
          <p>
            {inStudy
              ? 'Sets made from your notes, cards from Quizlet or Anki, and quizzes all go here.'
              : onlyDecks
                ? 'Write one by hand, or ask AI to make one from your notes.'
                : `Drop in everything${currentFolder ? ` for ${currentFolder.name}` : ' for a class'}: PDFs, slides, photos, Word files or a whole folder.`}
          </p>
          <div className="btn-row">
            {inStudy ? (
              <button type="button" className="btn btn-primary" onClick={() => props.onImportOpen(true)}>
                Import cards
              </button>
            ) : (
              !onlyDecks && (
                <button type="button" className="btn btn-primary" onClick={() => props.onAddSources(currentId)}>
                  Add sources
                </button>
              )
            )}
            {inStudy && props.onNewQuiz && (
              <button type="button" className="btn btn-outline" onClick={() => props.onNewQuiz!(currentId)}>
                New quiz
              </button>
            )}
            {onlyDecks && props.onNewDeck && (
              <button type="button" className="btn btn-primary" onClick={() => props.onNewDeck!(null)}>
                New presentation
              </button>
            )}
            {!inStudy && !onlyDecks && (
              <button type="button" className="btn btn-outline" onClick={() => props.onNewNote(currentId)}>
                New note
              </button>
            )}
          </div>
        </div>
        </>
      ) : (
        <>
          {phone && !searching && !inStudy && studyButton && <div className="lib-study">{studyButton}</div>}
          {noteItems.length > 0 && (
            <ul className={`note-cards${picking ? ' is-picking' : ''}`} aria-label="Notes">
              {noteItems.map(noteCard)}
            </ul>
          )}
          {!inStudy && !onlyDecks && rowItems.length > 0 && (
            <div className="lib-section-head">
              <h3 className="lib-section-title">Presentations</h3>
              <span className="meta">{deckTotal}</span>
            </div>
          )}
          {rowItems.length > 0 && <ul className={inStudy ? 'home-grid set-grid' : `item-list${picking ? ' is-picking' : ''}`}>{rowItems.map(itemRow)}</ul>}
        </>
      )}
      {searching && (
        <SearchResultsMore shown={renderedCount} total={matchCount} onMore={() => setSearchLimit((limit) => limit + SEARCH_RESULT_BATCH)} />
      )}
      {picking && (
        <>
          <div className="bulk-bar" role="toolbar" aria-label={inStudy ? 'Selected sets' : 'Selected notes'}>
            <span className="bulk-count" aria-live="polite">
              {picked.length} selected
            </span>
            {picked.length < pickable.length && (
              <button type="button" className="btn btn-link" onClick={() => setSelected(pickable.map((item) => item.id))}>
                {searching && renderedCount < matchCount ? 'Select shown' : 'Select all'}
              </button>
            )}
            <span className="grow" />
            {inStudy && picked.length > 1 && (
              <button type="button" className="btn btn-link" onClick={() => props.onMergeSets(picked.map((item) => item.id))}>
                Merge
              </button>
            )}
            {inStudy && (
              <button type="button" className="btn btn-link" onClick={() => props.onExportSets(picked.map((item) => item.id))}>
                Download notes
              </button>
            )}
            <button
              type="button"
              ref={bulkMoveButtonRef}
              className="btn btn-link"
              aria-expanded={bulkMoveOpen}
              onClick={() => {
                const opening = !bulkMoveOpen;
                setBulkMoveOpen((open) => !open);
                if (opening) requestAnimationFrame(() => document.getElementById('bulk-move-folder')?.focus());
              }}
            >
              Move to…
            </button>
            <button
              type="button"
              className="btn btn-link btn-danger"
              onClick={() => deleteItems(picked)}
            >
              Delete
            </button>
            <button
              type="button"
              className="toast-x"
              aria-label="Clear selection"
              onClick={() => {
                setSelected([]);
                focusHeadingIfStranded();
              }}
            >
              ×
            </button>
          </div>
          {bulkMoveOpen && (
            <div
              className="lib-move-pop lib-bulk-move"
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  setBulkMoveOpen(false);
                  bulkMoveButtonRef.current?.focus();
                }
              }}
              onBlur={(event) => {
                const target = event.relatedTarget as Node | null;
                if (target === bulkMoveButtonRef.current) return; // its click toggles
                if (!event.currentTarget.contains(target)) setBulkMoveOpen(false);
              }}
            >
              <FolderPicker
                id="bulk-move-folder"
                label={inStudy ? 'Move selected sets to folder' : 'Move selected notes to folder'}
                value={null}
                placeholder="Choose a folder…"
                onChange={(folderId) => {
                  setBulkMoveOpen(false);
                  // Clearing the ticks unmounts the bulk bar and this picker.
                  setSelected([]);
                  focusHeadingIfStranded();
                  moveItems(picked, folderId);
                }}
              />
              <button
                type="button"
                className="btn btn-link"
                onClick={() => {
                  setBulkMoveOpen(false);
                  bulkMoveButtonRef.current?.focus();
                }}
              >
                Cancel
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
