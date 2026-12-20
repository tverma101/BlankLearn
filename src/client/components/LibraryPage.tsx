/**
 * The library: folders first, then notes, sets, quizzes and presentations in one list.
 * Search looks everywhere; rows can be ticked for set actions, dragged onto
 * a folder, or moved from the keyboard with "Move to folder".
 */
import { clientStorage, flushClientStorage } from '../clientStorage';
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { CardPair, SetBackup } from '../cardIO';
import { LIBRARY_SORT_KEY, LIBRARY_SORTS, readLibrarySort, sortLibrary, type LibrarySort } from '../librarySort';
import { LIBRARY_FILTER_KEY, readLibraryFilter, type LibraryFilter } from '../libraryFilter';
import {
  canNestFolder,
  childFolders,
  colorFolder,
  createFolder,
  createFolderPath,
  effectiveParentIds,
  effectiveParentOf,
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
import { takeDrop } from '../useFileDrop';
import { quizStore, type Quiz } from '../quizzes';
import { deckStore, deckText, type Deck } from '../decks';
import { activeReviewItems, dueCount, quizDueCount, quizzesDueCount } from '../progress';
import { DEFAULT_EXAM_CAPACITY, MAX_EXAM_CAPACITY, PAST_EXAM_DATE_MESSAGE, activeExamDate, todayInputValue, validExamCapacity } from '../exam';
import { loadRecent, type RecentQuiz } from '../recent';
import { loadProgress } from '../studyStore';
import { mediaAssetsForMarkdown, mediaIdsIn, restoreMediaAssets, sweepOrphanMediaSoon } from '../media';
import { TOP_BOX } from '../../core/review';
import { useMediaQuery } from '../appShared';
import FolderArt, { itemsText } from './FolderArt';
import FolderPicker from './FolderPicker';
import NavIcon from './NavIcon';
import HoverCard, { SetPeek } from './HoverCard';
import SearchResultsMore, { SEARCH_RESULT_BATCH } from './SearchResultsMore';
import ImportPanel from './ImportPanel';
import ItemLead from './ItemRow';
import { MoreMenu } from './PopMenu';
import ProgressRing from './ProgressRing';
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

/** What the folder's exam link says: the plan in short, or an offer to make one. */
const examLabel = (folder: Folder): string => {
  const perDay = folder.examCapacity ? `${folder.examCapacity} reviews a day` : null;
  if (!folder.examDate) return perDay ?? 'Set exam date';
  if (!activeExamDate(folder.examDate)) return 'Exam date passed';
  const day = new Date(`${folder.examDate}T00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return [`Exam ${day}`, perDay].filter(Boolean).join(' · ');
};

/** "Photo", or how long a scan is. */
const photoMeta = (note: Note): string => {
  const pages = mediaIdsIn([note.body]).length;
  return pages > 1 ? `${pages} pages` : 'Photo';
};

export type LibraryPageProps = {
  /** Folder on screen; null is the top of the library. */
  folderId: string | null;
  /** The type an old per-type address (#/notes, #/sets, #/quizzes, #/presentations) asks for; it sets the filter. */
  kindFilter?: Exclude<LibraryFilter, 'all'>;
  sets: readonly RecentQuiz[];
  day: number;
  onOpenFolder: (id: string | null) => void;
  /** The open folder no longer exists: show the library instead, without a step back to it. */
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
type Tab = LibraryFilter;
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
type Payload = { kind: Kind; id: string; ids?: readonly string[] };

const KIND_PLURAL: Record<Kind, string> = { set: 'sets', note: 'notes', quiz: 'quizzes', deck: 'presentations' };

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
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"], [data-menu-stop]')];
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
  const { folderId, sets, day, showToast } = props;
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
  const [tab, setTabState] = useState<Tab>(readLibraryFilter);
  // The filter is a view preference like the sort: remembered on this device,
  // and only ever a word like "note" (see libraryFilter.ts).
  const setTab = (next: Tab) => {
    setTabState(next);
    setSearchLimit(SEARCH_RESULT_BATCH);
    try {
      clientStorage.setItem(LIBRARY_FILTER_KEY, next);
    } catch {
      // A full or blocked store keeps the choice for this visit only.
    }
  };
  // An old per-type address opens the library with that type's filter on.
  useEffect(() => {
    if (props.kindFilter) setTab(props.kindFilter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.kindFilter]);
  const [selected, setSelected] = useState<string[]>([]);
  // Ticks belong to the list on screen: changing folder, search or tab clears
  // them, so the bulk bar and drags never act on sets the learner cannot see.
  useEffect(() => {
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
  const [dropOn, setDropOn] = useState<string | null>(null);
  const newMenuRef = useRef<HTMLDivElement>(null);
  const folderMenuRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<Payload | null>(null);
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
  // The old per-type pages listed items from every folder.
  const acrossFolders = searching || Boolean(props.kindFilter);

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
  const scoped = allItems.filter((item) => (!searching || matches(item)) && (acrossFolders || item.folderId === currentId));
  const shownFolders = searching
    ? folders.filter((f) => fold(f.name).includes(query))
    : childFolders(folders, currentId);

  const presentKinds = (['note', 'set', 'quiz', 'deck'] as Kind[]).filter((k) => scoped.some((i) => i.kind === k));
  // Each chip carries how many of its kind this folder (or search) holds.
  const kindCounts = new Map<Kind, number>();
  for (const item of scoped) kindCounts.set(item.kind, (kindCounts.get(item.kind) ?? 0) + 1);
  // A filter chosen elsewhere (another folder, a search) may name a type that
  // is not here; fall back to everything instead of hiding what there is.
  const effTab: Tab = tab === 'all' || presentKinds.includes(tab) ? tab : 'all';
  // The search count's total is everything the tab searches: every kind (and
  // folders) on All, just that kind on its tab, where folders are not shown.
  const searchTotal =
    effTab === 'all'
      ? allItems.length + folders.length
      : effTab === 'set'
        ? sets.length
        : effTab === 'note'
          ? notes.length
          : effTab === 'quiz'
            ? quizzes.length
            : decks.length;
  const visible = effTab === 'all' ? scoped : scoped.filter((i) => i.kind === effTab);
  const scopedSets = scoped.filter((i) => i.kind === 'set').map((i) => i.set!);
  const orderedSets = sortLibrary(scopedSets, sort, day);
  const shown: Item[] = (() => {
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
  for (const item of allItems) countIn(item.folderId);
  const parentsWithChildren = new Set<string>();
  for (const parentId of effectiveParentIds(folders).values()) {
    if (parentId) parentsWithChildren.add(parentId);
    countIn(parentId);
  }
  // Build destinations only for the open picker. At two levels, a folder
  // with children can only go to the root; a leaf can also go inside a top-level folder.
  const moveOptions = movingFolderId && !parentsWithChildren.has(movingFolderId)
    ? childFolders(folders, null).filter((option) => option.id !== movingFolderId)
    : [];

  const totalDue = sets.reduce((n, s) => n + dueCount(loadProgress(s.id), day), 0) + quizzesDueCount(quizzes, day);
  const setsMemorized = sets.reduce((n, s) => n + activeReviewItems(loadProgress(s.id)).filter(([, r]) => r.box === TOP_BOX).length, 0);
  const libraryEmpty = sets.length === 0 && notes.length === 0 && quizzes.length === 0 && decks.length === 0 && folders.length === 0;
  const totalItems = sets.length + notes.length + quizzes.length + decks.length;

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
        ...(item.set.overrides ? { overrides: item.set.overrides } : {})
      };
    if (item.kind === 'note' && item.note) return { kind: 'note', title: item.note.title, body: item.note.body };
    if (item.kind === 'quiz' && item.quiz) return { kind: 'quiz', title: item.quiz.title, questions: item.quiz.questions };
    if (item.kind === 'deck' && item.deck) return { kind: 'deck', title: item.deck.title, theme: item.deck.theme, slides: item.deck.slides };
    return null;
  };

  const applyMove = (item: Item, folderId: string | null) => {
    if (item.kind === 'set') props.onMoveSets([item.id], folderId);
    else if (item.kind === 'note') noteStore.change(item.id, (n) => ({ ...n, folderId }));
    else if (item.kind === 'deck') deckStore.change(item.id, (d) => ({ ...d, folderId }));
    else quizStore.change(item.id, (q) => ({ ...q, folderId }));
  };
  const moveItem = (item: Item, folderId: string | null) => {
    if (item.folderId === folderId) return;
    const before = item.folderId;
    applyMove(item, folderId);
    showToast({
      text: folderId ? `Moved ${item.title} to ${folderName(folderId)}.` : `Moved ${item.title} to Library.`,
      // Undo only if the item is still where this move put it.
      undo: () => {
        if (freshFolderOf(item.kind, item.id) === folderId) applyMove(item, before);
      }
    });
  };

  /** A delete unmounts the button that had focus; land on the heading instead of <body>. */
  const focusHeadingIfStranded = () => {
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (!active || active === document.body || !active.isConnected) {
        document.getElementById('library-heading')?.focus({ preventScroll: false });
      }
    });
  };

  const deleteNote = (note: Note) => {
    const media = mediaAssetsForMarkdown([note.body]);
    noteStore.remove(note.id);
    sweepOrphanMediaSoon(mediaIdsIn([note.body]));
    const title = noteTitle(note);
    showToast({
      text: `Deleted ${title}.`,
      undo: () => {
        restoreMediaAssets(media);
        noteStore.put(note);
      },
      group: { key: 'delete-notes', count: 1, label: (n) => `Deleted ${n} notes.` }
    });
    focusHeadingIfStranded();
  };
  const deleteQuiz = (quiz: Quiz) => {
    const media = mediaAssetsForMarkdown([JSON.stringify(quiz)]);
    quizStore.remove(quiz.id);
    sweepOrphanMediaSoon(mediaIdsIn([JSON.stringify(quiz)]));
    showToast({
      text: `Deleted ${quiz.title}.`,
      undo: () => {
        restoreMediaAssets(media);
        quizStore.put(quiz);
      },
      group: { key: 'delete-quizzes', count: 1, label: (n) => `Deleted ${n} quizzes.` }
    });
    focusHeadingIfStranded();
  };

  const deleteDeck = (deck: Deck) => {
    const media = mediaAssetsForMarkdown([JSON.stringify(deck)]);
    deckStore.remove(deck.id);
    sweepOrphanMediaSoon(mediaIdsIn([JSON.stringify(deck)]));
    showToast({
      text: `Deleted ${deck.title}.`,
      undo: () => {
        restoreMediaAssets(media);
        deckStore.put(deck);
      },
      group: { key: 'delete-decks', count: 1, label: (n) => `Deleted ${n} presentations.` }
    });
    focusHeadingIfStranded();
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
    const childSets = sets.filter((s) => inFolder(s.folderId) === folder.id);
    const childNotes = notes.filter((n) => inFolder(n.folderId) === folder.id);
    const childQuizzes = quizzes.filter((q) => inFolder(q.folderId) === folder.id);
    const childDecks = decks.filter((d) => inFolder(d.folderId) === folder.id);
    // One write per collection, read fresh so a concurrent edit to a child's
    // text is kept: a per-item loop rewrote the whole list for every child.
    const moveRows = (toFolder: string | null, noteIds: ReadonlySet<string>, quizIds: ReadonlySet<string>, deckIds: ReadonlySet<string>) => {
      const movedNotes = noteStore.all().filter((n) => noteIds.has(n.id)).map((n) => ({ ...n, folderId: toFolder }));
      if (movedNotes.length) noteStore.put(...movedNotes);
      const movedQuizzes = quizStore.all().filter((q) => quizIds.has(q.id)).map((q) => ({ ...q, folderId: toFolder }));
      if (movedQuizzes.length) quizStore.put(...movedQuizzes);
      const movedDecks = deckStore.all().filter((d) => deckIds.has(d.id)).map((d) => ({ ...d, folderId: toFolder }));
      if (movedDecks.length) deckStore.put(...movedDecks);
    };
    const apply = (toFolder: string | null) => {
      subs.forEach((f) => folderStore.change(f.id, (row) => ({ ...row, parentId: toFolder })));
      if (childSets.length) props.onMoveSets(childSets.map((s) => s.id), toFolder);
      moveRows(toFolder, new Set(childNotes.map((n) => n.id)), new Set(childQuizzes.map((q) => q.id)), new Set(childDecks.map((d) => d.id)));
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
        const backSets = childSets.filter((s) => freshFolderOf('set', s.id) === parent).map((s) => s.id);
        subs.forEach((f) => {
          const cur = folderStore.get(f.id);
          if (cur && normFolder(cur.parentId) === parent) {
            folderStore.change(f.id, (row) => ({ ...row, parentId: folder.id }));
          }
        });
        if (backSets.length) props.onMoveSets(backSets, folder.id);
        moveRows(
          folder.id,
          new Set(childNotes.filter((n) => freshFolderOf('note', n.id) === parent).map((n) => n.id)),
          new Set(childQuizzes.filter((q) => freshFolderOf('quiz', q.id) === parent).map((q) => q.id)),
          new Set(childDecks.filter((d) => freshFolderOf('deck', d.id) === parent).map((d) => d.id))
        );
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
      text: parentId ? `Moved folder ${folder.name} to ${folderName(parentId)}.` : `Moved folder ${folder.name} to Library.`,
      undo: () => {
        const cur = folderStore.get(folder.id);
        if (cur && normFolder(cur.parentId) === parentId) folderStore.change(folder.id, (f) => ({ ...f, parentId: before }));
      }
    });
  };

  const payloadOf = (event: DragEvent, payload: Payload) => {
    dragRef.current = payload;
    try {
      event.dataTransfer.setData('text/plain', JSON.stringify(payload));
      event.dataTransfer.effectAllowed = 'move';
    } catch {
      // The in-page payload above still carries the drop.
    }
  };
  const dropPayload = (event: DragEvent): Payload | null => {
    if (dragRef.current) return dragRef.current;
    try {
      const text = event.dataTransfer.getData('text/plain');
      const parsed = JSON.parse(text) as Payload;
      return parsed && typeof parsed.id === 'string' ? parsed : null;
    } catch {
      return null;
    }
  };
  const dropOnFolder = (event: DragEvent, folderId: string | null) => {
    event.preventDefault();
    setDropOn(null);
    // Files from the computer go into the folder they were dropped on.
    if (event.dataTransfer.files?.length) return props.onAddSources(folderId, takeDrop(event.dataTransfer));
    const payload = dropPayload(event);
    dragRef.current = null;
    if (!payload) return;
    const source = allItems.find((i) => i.kind === payload.kind && i.id === payload.id);
    if (!source) return;
    if (payload.kind === 'set' && payload.ids && payload.ids.length > 1) {
      const moving = sets.filter((s) => payload.ids!.includes(s.id) && inFolder(s.folderId) !== folderId);
      if (!moving.length) return;
      const before = moving.map((s) => ({ id: s.id, folderId: inFolder(s.folderId) }));
      props.onMoveSets(moving.map((s) => s.id), folderId);
      showToast({
        text: folderId ? `Moved ${moving.length} sets to ${folderName(folderId)}.` : `Moved ${moving.length} sets to Library.`,
        undo: () =>
          before.forEach((b) => {
            if (freshFolderOf('set', b.id) === folderId) props.onMoveSets([b.id], b.folderId);
          })
      });
      return;
    }
    moveItem(source, folderId);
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

  const newItems: Array<[string, () => void]> = [
    ['Add sources', () => props.onAddSources(currentId)],
    ['Note', () => props.onNewNote(currentId)],
    ...(props.onNewDeck ? [['Presentation', () => props.onNewDeck!(currentId)] as [string, () => void]] : []),
    ...(props.onNewQuiz ? [['Quiz', () => props.onNewQuiz!(currentId)] as [string, () => void]] : []),
    ['Study set', () => props.onNewSet(currentId)],
    [
      'Folder',
      () => {
        setNewFolderOpen(true);
        setNewFolderName('');
      }
    ],
    ['Ask AI', () => props.onAskAi(currentId)],
    ['Import cards', () => props.onImportOpen(true)]
  ];

  const focusMenuFirst = (selector: string) => {
    const run = () => document.querySelector<HTMLElement>(selector)?.focus();
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 0);
  };

  const folderCard = (folder: Folder): ReactNode => {
    const count = countsByFolder.get(folder.id) ?? 0;
    const countText = itemsText(count);
    const parentName = searching && folder.parentId ? folderName(folder.parentId) : '';
    const metaText = parentName ? `${parentName} · ${countText}` : countText;
    const menuOpen = folderMenuId === folder.id;
    return (
      <li key={folder.id} className="lib-folder-li">
        <div
          className={`lib-folder c-${folder.color}${dropOn === folder.id ? ' is-drop' : ''}`}
          onDragOver={(event) => {
            event.preventDefault();
            setDropOn(folder.id);
          }}
          onDragLeave={() => setDropOn((at) => (at === folder.id ? null : at))}
          onDrop={(event) => dropOnFolder(event, folder.id)}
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
                  <span className="lib-menu-label">Colour</span>
                  <span className="lib-swatches" role="group" aria-label="Colour">
                    {FOLDER_COLORS.map((color: FolderColor) => (
                      <button
                        key={color}
                        type="button"
                        tabIndex={-1}
                        data-menu-stop=""
                        className={`lib-swatch c-${color}${folder.color === color ? ' is-on' : ''}`}
                        aria-label={`Colour ${color}`}
                        aria-pressed={folder.color === color}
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
  const setMeta = (item: Item): string => {
    const progress = loadProgress(item.id);
    const mastered = Object.values(progress.mastery).filter((level) => level === 3).length;
    const due = dueCount(progress, day);
    return [
      formatDate(item.updatedAt),
      progress.cardCount === null ? null : `${progress.cardCount} cards`,
      progress.cardCount ? `${mastered} mastered` : null,
      due ? `${due} due` : null,
      progress.testBest === null ? null : `test ${progress.testBest}%`,
      folderMeta(item)
    ]
      .filter(Boolean)
      .join(' · ');
  };
  const noteMetaOf = (item: Item): string =>
    [item.note && isPhotoOnly(item.note) ? photoMeta(item.note) : null, formatDate(item.updatedAt), item.note ? notePreview(item.note) || null : null, folderMeta(item)].filter(Boolean).join(' · ');
  const quizMetaOf = (item: Item): string =>
    [
      `${item.quiz?.questions.length ?? 0} question${item.quiz?.questions.length === 1 ? '' : 's'}`,
      item.quiz?.best ? `best ${item.quiz.best.correct}/${item.quiz.best.total}` : null,
      item.quiz && quizDueCount(item.quiz, day) ? `${quizDueCount(item.quiz, day)} due` : null,
      formatDate(item.updatedAt),
      folderMeta(item)
    ]
      .filter(Boolean)
      .join(' · ');

  const deckMetaOf = (item: Item): string =>
    [`${item.deck?.slides.length ?? 0} slide${item.deck?.slides.length === 1 ? '' : 's'}`, formatDate(item.updatedAt), folderMeta(item)].filter(Boolean).join(' · ');

  /** A folder with notes, photos or sets, in it or in its subfolders, can be studied whole. */
  const studyFolders = currentFolder ? folderAndBelow(folders, currentFolder.id) : null;
  const folderStudyable = Boolean(studyFolders && [...sets, ...notes].some((item) => item.folderId && studyFolders.has(item.folderId)));
  const summaryParts: string[] = [];
  const count = (n: number, one: string, many: string) => n > 0 && summaryParts.push(`${n} ${n === 1 ? one : many}`);
  if (currentFolder) {
    const here = allItems.filter((item) => item.folderId === currentFolder.id);
    count(here.filter((item) => item.kind === 'set').length, 'set', 'sets');
    count(here.filter((item) => item.note && !notePicture(item.note)).length, 'note', 'notes');
    count(here.filter((item) => item.note && notePicture(item.note)).length, 'photo', 'photos');
    count(here.filter((item) => item.kind === 'quiz').length, 'quiz', 'quizzes');
    count(here.filter((item) => item.kind === 'deck').length, 'presentation', 'presentations');
  } else {
    const photos = notes.filter((note) => notePicture(note)).length;
    count(notes.length - photos, 'note', 'notes');
    count(photos, 'photo', 'photos');
    count(sets.length, 'set', 'sets');
    count(quizzes.length, 'quiz', 'quizzes');
    count(decks.length, 'presentation', 'presentations');
    if (sets.length) summaryParts.push(`${totalDue} due today`, `${setsMemorized} memorized`);
  }

  const shownFoldersVisible = effTab === 'all' || !searching ? shownFolders : [];
  const renderedFolders = searching ? shownFoldersVisible.slice(0, searchLimit) : shownFoldersVisible;
  const renderedItems = searching ? shown.slice(0, Math.max(0, searchLimit - renderedFolders.length)) : shown;
  const matchCount = shownFoldersVisible.length + shown.length;
  const renderedCount = renderedFolders.length + renderedItems.length;
  const visibleSets = renderedItems.filter((i) => i.kind === 'set').map((i) => i.set!);
  const visibleSetIds = new Set(visibleSets.map((s) => s.id));
  const selectedSets = sets.filter((s) => selected.includes(s.id) && (!searching || visibleSetIds.has(s.id)));

  const parentFolder = path.at(-2);
  const canSearch = totalItems > 3 || folders.length > 0 || searching;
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
  const sortSelect = (
    <select className="model-picker" aria-label="Sort" value={sort} onChange={(event) => setSort(event.target.value as LibrarySort)}>
      {LIBRARY_SORTS.map(([id, label]) => (
        <option key={id} value={id}>
          {label}
        </option>
      ))}
    </select>
  );

  return (
    <section className="library lib-page" aria-labelledby="library-heading">
      {currentFolder && !phone && (
        <nav
          className={`crumb lib-crumb${dropOn === '__top__' ? ' is-drop' : ''}`}
          aria-label="Breadcrumb"
          onDragOver={(event) => {
            event.preventDefault();
            setDropOn('__top__');
          }}
          onDragLeave={() => setDropOn((at) => (at === '__top__' ? null : at))}
          onDrop={(event) => dropOnFolder(event, null)}
        >
          <ol>
            <li>
              <button type="button" className="crumb-link" onClick={() => props.onOpenFolder(null)}>
                Library
              </button>
            </li>
            {path.map((folder, i) =>
              i === path.length - 1 ? (
                <li key={folder.id}>
                  <span aria-current="page">{folder.name}</span>
                </li>
              ) : (
                <li key={folder.id}>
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
        {phone && currentFolder && (
          <button type="button" className="icon-more lib-back" aria-label={`Back to ${parentFolder?.name ?? 'Library'}`} onClick={() => props.onOpenFolder(parentFolder?.id ?? null)}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M15 5l-7 7 7 7" />
            </svg>
          </button>
        )}
        <h2 id="library-heading" className="page-title" tabIndex={-1}>
          {currentFolder?.name ?? 'Library'}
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
          {!phone && studyButton}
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
              Add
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
      {(summaryParts.length > 0 || currentFolder) && (
        <div className="meta set-meta lib-meta">
          {summaryParts.length > 0 && <span>{summaryParts.join(' · ')}</span>}
          {currentFolder && (
            <button type="button" className="btn btn-link" aria-expanded={examOpen} aria-controls="lib-exam-plan" onClick={() => setExamOpen(!examOpen)}>
              {examLabel(currentFolder)}
            </button>
          )}
        </div>
      )}
      {currentFolder && examOpen && (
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
              .then(() => props.showToast({ text: `Imported ${notes.length} ${notes.length === 1 ? 'note' : 'notes'}.` }));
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
      {(phone ? showSearch : totalItems > 1 || folders.length > 0 || searching) && (
        <div className="library-search lib-search">
          {canSearch && (
            <>
              <label className="sr-only" htmlFor="library-search">
                Search library
              </label>
              <input
                id="library-search"
                className="text-input"
                type="search"
                value={search}
                placeholder="Search titles and notes"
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
          {!phone && totalItems > 1 && (
            <label className="sort-pick">
              <span className="meta">Sort</span>
              {sortSelect}
            </label>
          )}
        </div>
      )}
      {presentKinds.length > 1 && (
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
              {kind === 'note' ? 'Notes' : kind === 'set' ? 'Study sets' : kind === 'quiz' ? 'Quizzes' : 'Presentations'}{' '}
              <span className="lib-tab-count">{kindCounts.get(kind) ?? 0}</span>
            </button>
          ))}
        </div>
      )}
      {shareItem && shareableOf(shareItem) && (
        <Suspense fallback={null}>
          <ShareLinkDialog key={`${shareItem.kind}-${shareItem.id}`} item={shareableOf(shareItem)!} onClose={() => setShareItem(null)} />
        </Suspense>
      )}
      {searching && shown.length === 0 && shownFoldersVisible.length === 0 && (
        <p className="meta lib-no-match">
          {sets.length > 0 && notes.length === 0 && quizzes.length === 0 && decks.length === 0 && folders.length === 0 ? (
            <>No set matches “{search.trim()}”.</>
          ) : (
            <>Nothing matches “{search.trim()}”.</>
          )}{' '}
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
      {libraryEmpty ? (
        <div className="source-invite">
          <h3>Nothing saved yet</h3>
          <p>Drop in all your notes at once: PDFs, slides, photos, Word files, a whole folder, or cards from Quizlet and Anki. It all stays in this browser.</p>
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
      ) : currentId && !searching && shownFoldersVisible.length === 0 && shown.length === 0 ? (
        <div className="source-invite">
          <h3>Nothing here yet</h3>
          <p>Drop in everything for {currentFolder?.name}: PDFs, slides, photos, Word files or a whole folder.</p>
          <div className="btn-row">
            <button type="button" className="btn btn-primary" onClick={() => props.onAddSources(currentId)}>
              Add sources
            </button>
            <button type="button" className="btn btn-outline" onClick={() => props.onNewNote(currentId)}>
              New note
            </button>
          </div>
        </div>
      ) : (
        <>
          {phone && !searching && studyButton && <div className="lib-study">{studyButton}</div>}
          {renderedItems.length > 0 && (
            <ul className="item-list">
              {renderedItems.map((item) => {
                const isSet = item.kind === 'set';
                const progress = isSet ? loadProgress(item.id) : null;
                const mastered = progress ? Object.values(progress.mastery).filter((level) => level === 3).length : 0;
                const due = progress ? dueCount(progress, day) : 0;
                const ticked = isSet && selected.includes(item.id);
                const key = `${item.kind}-${item.id}`;
                const meta = item.kind === 'set' ? setMeta(item) : item.kind === 'note' ? noteMetaOf(item) : item.kind === 'deck' ? deckMetaOf(item) : quizMetaOf(item);
                const ring = isSet && progress?.cardCount ? <ProgressRing value={mastered} max={progress.cardCount} /> : null;
                const lead = (
                  <ItemLead
                    kind={item.kind}
                    title={item.title}
                    meta={meta}
                    photo={item.note && notePicture(item.note)}
                    extra={ring}
                    go={item.kind === 'quiz' ? 'Take quiz' : item.kind === 'deck' ? 'Present' : 'Open'}
                    onOpen={() =>
                      item.kind === 'set'
                        ? props.onOpenSet(item.id)
                        : item.kind === 'note'
                          ? props.onOpenNote(item.id)
                          : item.kind === 'deck'
                            ? props.onOpenDeck(item.id)
                            : props.onOpenQuiz(item.id)
                    }
                  />
                );
                return (
                  <li
                    key={key}
                    className={`library-row item-row${ticked ? ' is-selected' : ''}`}
                    draggable
                    onDragStart={(event) => payloadOf(event, { kind: item.kind, id: item.id, ids: isSet && ticked ? selectedSets.map((s) => s.id) : [item.id] })}
                    onDragEnd={() => {
                      dragRef.current = null;
                      setDropOn(null);
                    }}
                  >
                    {isSet ? (
                      <input
                        type="checkbox"
                        className="row-check"
                        aria-label={`Select ${item.title}`}
                        checked={ticked}
                        onChange={(event) =>
                          setSelected((list) => (event.target.checked ? [...list, item.id] : list.filter((id) => id !== item.id)))
                        }
                      />
                    ) : (
                      visibleSets.length > 0 && <span className="item-row-gap" aria-hidden="true" />
                    )}
                    {isSet && progress ? (
                      <HoverCard
                        card={
                          <SetPeek
                            title={item.title}
                            cards={progress.cardCount}
                            mastered={mastered}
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
                    <MoreMenu
                      title={item.title}
                      className="row-more"
                      groups={() => [
                        {
                          id: 'keep',
                          items: [
                            { id: 'share', label: 'Share link', name: `Share link for ${item.title}`, icon: 'link', run: () => setShareItem(item) },
                            {
                              id: 'move',
                              label: 'Move to folder',
                              name: `Move ${item.title} to folder`,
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
                              run: () => {
                                if (item.kind === 'set') {
                                  props.onDeleteSets([item.id]);
                                  setSelected((list) => list.filter((id) => id !== item.id));
                                  focusHeadingIfStranded();
                                } else if (item.kind === 'note' && item.note) deleteNote(item.note);
                                else if (item.kind === 'quiz' && item.quiz) deleteQuiz(item.quiz);
                                else if (item.kind === 'deck' && item.deck) deleteDeck(item.deck);
                              }
                            }
                          ]
                        }
                      ]}
                    />
                    {moveFor === key && (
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
                            moveItem(item, folderId);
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
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {effTab !== 'all' && shown.length === 0 && scoped.length > 0 && (
            <p className="meta">
              No {KIND_PLURAL[effTab]} here.
            </p>
          )}
          {effTab === 'all' && shown.length === 0 && shownFoldersVisible.length > 0 && !searching && (
            <p className="meta">No notes, sets or quizzes here yet.</p>
          )}
        </>
      )}
      {searching && (
        <SearchResultsMore shown={renderedCount} total={matchCount} onMore={() => setSearchLimit((limit) => limit + SEARCH_RESULT_BATCH)} />
      )}
      {selectedSets.length > 0 && (
        <>
          <div className="bulk-bar" role="toolbar" aria-label="Selected sets">
            <span className="bulk-count" aria-live="polite">
              {selectedSets.length} selected
            </span>
            {selectedSets.length < visibleSets.length && (
              <button type="button" className="btn btn-link" onClick={() => setSelected(visibleSets.map((s) => s.id))}>
                {searching && renderedCount < matchCount ? 'Select shown' : 'Select all'}
              </button>
            )}
            <span className="grow" />
            {selectedSets.length > 1 && (
              <button type="button" className="btn btn-link" onClick={() => props.onMergeSets(selectedSets.map((s) => s.id))}>
                Merge
              </button>
            )}
            <button type="button" className="btn btn-link" onClick={() => props.onExportSets(selectedSets.map((s) => s.id))}>
              Download notes
            </button>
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
              onClick={() => {
                props.onDeleteSets(selectedSets.map((s) => s.id));
                setSelected([]);
                focusHeadingIfStranded();
              }}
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
                label="Move selected sets to folder"
                value={null}
                placeholder="Choose a folder…"
                onChange={(folderId) => {
                  const moving = selectedSets.filter((s) => inFolder(s.folderId) !== folderId);
                  setBulkMoveOpen(false);
                  // Clearing the ticks unmounts the bulk bar and this picker.
                  setSelected([]);
                  focusHeadingIfStranded();
                  if (!moving.length) return;
                  const ids = moving.map((s) => s.id);
                  const before = moving.map((s) => ({ id: s.id, folderId: inFolder(s.folderId) }));
                  props.onMoveSets(ids, folderId);
                  showToast({
                    text: folderId ? `Moved ${ids.length} sets to ${folderName(folderId)}.` : `Moved ${ids.length} sets to Library.`,
                    undo: () =>
                      before.forEach((b) => {
                        if (freshFolderOf('set', b.id) === folderId) props.onMoveSets([b.id], b.folderId);
                      })
                  });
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
