import { useMemo, useState } from 'react';
import { deckStore, type Deck } from '../decks';
import type { StudyModeId } from '../modes';
import { notePreview, noteStore, noteTitle, type Note } from '../notes';
import { dueCount, quizDueCount } from '../progress';
import { loadProgress } from '../studyStore';
import type { Quiz } from '../quizzes';
import { quizStore } from '../quizzes';
import { deckToCards, quizToCards } from '../studyNav';
import type { RecentQuiz } from '../recent';
import { LIBRARY_SORT_KEY, LIBRARY_SORTS, readLibrarySort, sortLibrary, type LibrarySort } from '../librarySort';
import { clientStorage } from '../clientStorage';
import EmptyState from './EmptyState';
import ItemLead, { KIND_ICON } from './ItemRow';
import StudyMenu from './StudyMenu';
import SearchResultsMore, { SEARCH_RESULT_BATCH } from './SearchResultsMore';
import { shortfallFrom } from './StudyStrip';
import '../styles/study.css';

/**
 * A proper home for one kind of thing (#/notes, #/sets, #/quizzes,
 * #/presentations): the same shape everywhere — title and count, the one
 * New action for the kind, search and sort, then every item with its meta
 * and its quick actions. Library stays the everything-and-folders view.
 */

export type ContentKind = 'note' | 'set' | 'quiz' | 'deck';

const KIND_META: Record<
  ContentKind,
  { title: string; singular: string; plural: string; about: string }
> = {
  note: {
    title: 'Notes',
    singular: 'note', plural: 'notes',
    about: 'Notes are what you write or paste in. Turn any note into a study set whenever you want to learn from it.'
  },
  set: {
    title: 'Flashcards',
    singular: 'set', plural: 'sets',
    about: 'A flashcard set is one topic as term-and-definition cards. Study it five ways, or drill it as a game.'
  },
  quiz: {
    title: 'Quizzes',
    singular: 'quiz', plural: 'quizzes',
    about: 'A quiz is multiple-choice questions graded at the end. Any quiz can also become flashcards to study from.'
  },
  deck: {
    title: 'Presentations',
    singular: 'presentation', plural: 'presentations',
    about: 'A presentation is slides you present or edit. Study the slides as flashcards when you want them to stick.'
  }
};

function formatDate(updatedAt: number): string {
  const day = 24 * 60 * 60 * 1000;
  const startOfToday = new Date().setHours(0, 0, 0, 0);
  if (updatedAt >= startOfToday) return 'Today';
  if (updatedAt >= startOfToday - day) return 'Yesterday';
  return new Date(updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

type Props = {
  kind: ContentKind;
  sets: readonly RecentQuiz[];
  day: number;
  onOpenNote: (id: string) => void;
  onOpenSet: (id: string) => void;
  onOpenQuiz: (id: string) => void;
  onOpenDeck: (id: string) => void;
  onOpenDeckMode: (deck: Deck, mode: StudyModeId) => void;
  onOpenSetMode: (setId: string, mode: StudyModeId) => void;
  onOpenNoteMode: (note: Note, mode: StudyModeId) => void;
  onOpenQuizMode: (quiz: Quiz, mode: StudyModeId) => void;
  onNewNote: () => void;
  onNewSet: () => void;
  onImport: () => void;
  onNewDeck: () => void;
  onNewQuiz: () => void;
  onGoAsk: () => void;
  onTrySample: () => void;
};

export default function ContentHome(props: Props) {
  const { kind } = props;
  const meta = KIND_META[kind];
  const notes = noteStore.useAll();
  const quizzes = quizStore.useAll();
  const decks = deckStore.useAll();
  const [search, setSearch] = useState('');
  const [searchLimit, setSearchLimit] = useState(SEARCH_RESULT_BATCH);
  const changeSearch = (value: string) => {
    setSearch(value);
    setSearchLimit(SEARCH_RESULT_BATCH);
  };
  const [sort, setSortState] = useState<LibrarySort>(() => readLibrarySort());
  const setSort = (next: LibrarySort) => {
    setSortState(next);
    try {
      clientStorage.setItem(LIBRARY_SORT_KEY, next);
    } catch {
      // Private window refusing storage: the order still applies this visit.
    }
  };
  // Only the orders this kind can honour are offered; the rest would leave the
  // list unchanged (#363).
  const sorts = LIBRARY_SORTS.filter(
    ([id]) =>
      id === 'recent' || id === 'az' || (id === 'due' && (kind === 'quiz' || kind === 'set')) || (id === 'mastery' && kind === 'set')
  );
  const activeSort: LibrarySort = sorts.some(([id]) => id === sort) ? sort : 'recent';

  const setMeta = (set: RecentQuiz): string => {
    const progress = loadProgress(set.id);
    const mastered = Object.values(progress.mastery).filter((level) => level === 3).length;
    const due = dueCount(progress, props.day);
    return [
      formatDate(set.updatedAt),
      progress.cardCount === null ? null : `${progress.cardCount} cards`,
      progress.cardCount ? `${mastered} mastered` : null,
      due ? `${due} due` : null,
      progress.testBest === null ? null : `test ${progress.testBest}%`
    ]
      .filter(Boolean)
      .join(' · ');
  };
  const noteMeta = (note: Note): string =>
    [formatDate(note.updatedAt), notePreview(note) || null, note.setId ? 'has a study set' : null].filter(Boolean).join(' · ');
  const quizMeta = (quiz: Quiz): string =>
    [
      `${quiz.questions.length} question${quiz.questions.length === 1 ? '' : 's'}`,
      quiz.best ? `best ${quiz.best.correct}/${quiz.best.total}` : null,
      quizDueCount(quiz, props.day) ? `${quizDueCount(quiz, props.day)} due` : null,
      formatDate(quiz.updatedAt)
    ]
      .filter(Boolean)
      .join(' · ');
  const deckMeta = (deck: Deck): string =>
    [`${deck.slides.length} slide${deck.slides.length === 1 ? '' : 's'}`, formatDate(deck.updatedAt)].filter(Boolean).join(' · ');

  const needle = search.trim().toLowerCase();
  const matches = (text: string) => !needle || text.toLowerCase().includes(needle);
  const bySort = <T extends { title: string; updatedAt: number }>(items: T[], dueOf?: (item: T) => number): T[] => {
    if (activeSort === 'az') return [...items].sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true }));
    if (activeSort === 'due' && dueOf) return [...items].sort((a, b) => dueOf(b) - dueOf(a) || b.updatedAt - a.updatedAt);
    return [...items].sort((a, b) => b.updatedAt - a.updatedAt);
  };

  const shownSets = useMemo(
    () => sortLibrary(props.sets.filter((set) => matches(set.title)), activeSort, props.day),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [props.sets, needle, activeSort, props.day]
  );
  const shownNotes = useMemo(
    // Search reads the note body too, not just its title (#362).
    () => bySort(notes.filter((note) => matches(noteTitle(note)) || matches(note.body))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [notes, needle, activeSort]
  );
  const shownQuizzes = useMemo(
    () => bySort(quizzes.filter((quiz) => matches(quiz.title)), (quiz) => quizDueCount(quiz, props.day)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [quizzes, needle, activeSort, props.day]
  );
  const shownDecks = useMemo(
    () => bySort(decks.filter((deck) => matches(deck.title))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [decks, needle, activeSort]
  );

  const matchCount =
    kind === 'note' ? shownNotes.length : kind === 'set' ? shownSets.length : kind === 'quiz' ? shownQuizzes.length : shownDecks.length;
  const rendered = <T,>(items: T[]): T[] => needle ? items.slice(0, searchLimit) : items;
  const count =
    kind === 'note' ? notes.length : kind === 'set' ? props.sets.length : kind === 'quiz' ? quizzes.length : decks.length;
  const newAction =
    kind === 'note' ? (
      <button type="button" className="btn btn-primary" onClick={props.onNewNote}>
        New note
      </button>
    ) : kind === 'set' ? (
      <>
        <button type="button" className="btn btn-primary" onClick={props.onNewSet}>
          New set
        </button>
        <button type="button" className="btn btn-outline" onClick={props.onImport}>
          Import cards
        </button>
      </>
    ) : kind === 'quiz' ? (
      <>
        <button type="button" className="btn btn-primary" onClick={props.onNewQuiz}>
          New quiz
        </button>
        <button type="button" className="btn btn-outline" onClick={props.onGoAsk}>
          Ask AI to make a quiz
        </button>
      </>
    ) : (
      <button type="button" className="btn btn-primary" onClick={props.onNewDeck}>
        New presentation
      </button>
    );

  const headingId = `content-home-${kind}-heading`;
  return (
    <section className="content-home" aria-labelledby={headingId}>
      <div className="content-home-head">
        <h1 className="page-title" id={headingId}>
          {meta.title}
        </h1>
        <span className="meta">
          {count} {count === 1 ? meta.singular : meta.plural}
        </span>
      </div>
      <p className="hero-sub">{meta.about}</p>
      <div className="content-home-tools">
        {newAction}
        {(count > 0 || needle) && (
          <>
            <label className="sr-only" htmlFor={`content-home-${kind}-search`}>
              Search {meta.plural}
            </label>
            <input
              id={`content-home-${kind}-search`}
              className="text-input"
              type="search"
              value={search}
              placeholder={`Search ${meta.plural}`}
              onChange={(event) => changeSearch(event.target.value)}
            />
          </>
        )}
        {count > 1 && (
          <label className="sort-pick">
            <span className="meta">Sort</span>
            <select className="model-picker" value={activeSort} onChange={(event) => setSort(event.target.value as LibrarySort)}>
              {sorts.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {count === 0 ? (
        <EmptyState
          icon={KIND_ICON[kind]}
          title={`No ${meta.plural} yet`}
          actions={
            <>
              {newAction}
              {kind === 'set' && (
                <button type="button" className="btn btn-outline" onClick={props.onTrySample}>
                  Try the sample
                </button>
              )}
              {kind !== 'quiz' && (
                <button type="button" className="btn btn-outline" onClick={props.onGoAsk}>
                  Ask AI to make one
                </button>
              )}
            </>
          }
        >
          {meta.about} Ask AI can make one for you too, from a topic you give it.
        </EmptyState>
      ) : needle && matchCount === 0 ? (
        <p className="meta">
          Nothing matches “{search.trim()}”.{' '}
          <button type="button" className="btn btn-link" onClick={() => changeSearch('')}>
            Clear search
          </button>
        </p>
      ) : (
        <ul className="item-list" aria-label={meta.title}>
          {kind === 'set' &&
            rendered(shownSets).map((set) => (
              <li key={set.id} className="item-row">
                <ItemLead kind="set" title={set.title} meta={setMeta(set)} go="Open" onOpen={() => props.onOpenSet(set.id)} />
                <StudyMenu label={`Study ${set.title}`} onOpen={(mode) => props.onOpenSetMode(set.id, mode)} />
              </li>
            ))}
          {kind === 'note' &&
            rendered(shownNotes).map((note) => (
              <li key={note.id} className="item-row">
                <ItemLead kind="note" title={noteTitle(note)} meta={noteMeta(note)} go="Open" onOpen={() => props.onOpenNote(note.id)} />
                <StudyMenu label={`Study ${noteTitle(note)}`} onOpen={(mode) => props.onOpenNoteMode(note, mode)} />
              </li>
            ))}
          {kind === 'quiz' &&
            rendered(shownQuizzes).map((quiz) => (
              <li key={quiz.id} className="item-row">
                <ItemLead kind="quiz" title={quiz.title} meta={quizMeta(quiz)} go="Take quiz" onOpen={() => props.onOpenQuiz(quiz.id)} />
                <StudyMenu label={`Study ${quiz.title}`} shortfallOf={shortfallFrom(() => quizToCards(quiz))} onOpen={(mode) => props.onOpenQuizMode(quiz, mode)} />
              </li>
            ))}
          {kind === 'deck' &&
            rendered(shownDecks).map((deck) => (
              <li key={deck.id} className="item-row">
                <ItemLead kind="deck" title={deck.title} meta={deckMeta(deck)} go="Present" onOpen={() => props.onOpenDeck(deck.id)} />
                <StudyMenu label={`Study ${deck.title}`} shortfallOf={shortfallFrom(() => deckToCards(deck))} onOpen={(mode) => props.onOpenDeckMode(deck, mode)} />
              </li>
            ))}
        </ul>
      )}
      {needle && (
        <SearchResultsMore shown={Math.min(searchLimit, matchCount)} total={matchCount} onMore={() => setSearchLimit((limit) => limit + SEARCH_RESULT_BATCH)} />
      )}
    </section>
  );
}
