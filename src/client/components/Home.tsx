import { lazy, Suspense, useRef, useState, type ReactNode } from 'react';
import { autoCapitals } from '../autoCapitals';
import { childFolders, folderStore } from '../folders';
import { noteMarkdown, notePicture, notePreview, noteStore, noteTitle, noteWords, type Note } from '../notes';
import { quizStore, type Quiz } from '../quizzes';
import { deckStore, type Deck } from '../decks';
import type { StudyModeId } from '../modes';
import { modeLabel } from '../modeInfo';
import { isCardOnlyNotes } from '../cardNotes';
import { mayHaveGroups, SORT_NEEDS } from '../sort';
import { useSetPeeks } from '../setPeek';
import { wordCount } from '../appShared';
import CountUp from './CountUp';
import Squares from './Squares';
import StarLine from './StarLine';
import StudyMenu from './StudyMenu';
import type { RecentQuiz } from '../recent';
import NavIcon from './NavIcon';
import { growFrom } from '../motion';
import type { FileDrop } from '../sourceFiles';
import { bringsFiles, takeDrop } from '../useFileDrop';
import '../styles/home.css';

// Only needed once there is a draft or a folder, so they stay out of the first load.
const FolderPicker = lazy(() => import('./FolderPicker'));
const NewFolderTile = lazy(() => import('./NewFolderTile'));

/** One row of pictures: the item on the Continue sheet is not repeated in it. */
const TILES = 4;

/** Today's numbers for a learner who has something to study. */
export type Today = { due: number; /** Quiz questions are among what is due. */ questions: boolean; streak: number; answered: number; goal: number; onReview: () => void };

type Props = {
  sets: readonly RecentQuiz[];
  openSetId: string | null;
  /** Ids Clear history hid from Recent. */
  hidden: readonly string[];
  draft: string;
  onDraft: (text: string) => void;
  busy: boolean;
  modKey: string;
  touch: boolean;
  today: Today | null;
  /** Today's day number once the learner has studied enough to be shown the GitHub star line. */
  starDay?: number | null;
  welcome: ReactNode;
  /** Files dropped here, one or many. */
  onFiles: (drop: FileDrop) => void;
  onMakeSet: (folderId: string | null) => Promise<void>;
  onSaveNote: (folderId: string | null) => void;
  onNewNote: () => void;
  onAsk: () => void;
  /** Open Add sources: many files, a folder or pasted text at once. */
  onAddSources: () => void;
  onOpenSet: (id: string) => void;
  /** One-tap modes for the Continue sheet; absent leaves them opening the item itself. */
  onOpenSetMode?: (id: string, mode: StudyModeId) => void;
  onOpenNoteMode?: (note: Note, mode: StudyModeId) => void;
  onOpenDeckMode?: (deck: Deck, mode: StudyModeId) => void;
  onGoStudy?: () => void;
  onOpenNote: (id: string) => void;
  onOpenQuiz: (id: string) => void;
  onOpenDeck: (id: string) => void;
  onOpenFolder: (id: string) => void;
  onNewFolder?: (name: string) => void;
  onNotes: () => void;
  onSets: () => void;
  onClearRecent: (ids: string[]) => void;
  onSample: () => void;
};

/** "Today"/"Yesterday" by calendar day: a fixed 24h step mislabels the hour after a DST change. */
export function when(at: number, now = Date.now()): string {
  const startOfDay = (time: number) => {
    const date = new Date(time);
    date.setHours(0, 0, 0, 0);
    return date.getTime();
  };
  const today = startOfDay(now);
  if (startOfDay(at) === today) return 'Today';
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  if (startOfDay(at) === yesterday.getTime()) return 'Yesterday';
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const percent = ({ correct, total }: { correct: number; total: number }) => `${Math.round((correct / total) * 100)}%`;
const titleSize = (title: string) => (title.length > 44 ? ' is-long' : title.length > 22 ? ' is-mid' : '');

type Item = {
  id: string;
  title: string;
  at: number;
  kind: { set: RecentQuiz } | { note: Note } | { quiz: Quiz } | { deck: Deck };
  open: () => void;
};

/** The first screen: carry on where you were, what is due today, a line to add anything, and what you used last. */
export default function Home(props: Props) {
  const { sets, draft, hidden, today } = props;
  const folders = folderStore.useAll();
  const notes = noteStore.useAll();
  const quizzes = quizStore.useAll();
  const decks = deckStore.useAll();
  const [folderId, setFolderId] = useState<string | null>(null);
  /** A second Create set click while the first create is still generating is ignored, not queued. */
  const makingRef = useRef(false);
  const makeSet = async () => {
    if (makingRef.current || props.busy) return;
    makingRef.current = true;
    try {
      await props.onMakeSet(folderId);
    } finally {
      makingRef.current = false;
    }
  };
  const [dragging, setDragging] = useState(false);
  const started = sets.length + notes.length + quizzes.length + decks.length + folders.length > 0;
  const n = wordCount(draft);
  const hasDraft = n > 0;
  const itemsIn = (id: string) => [...sets, ...notes, ...quizzes, ...decks].filter((item) => item.folderId === id).length + childFolders(folders, id).length;

  const all: Item[] = [
    ...sets.map((set) => ({ id: set.id, title: set.title, at: set.updatedAt, kind: { set }, open: () => props.onOpenSet(set.id) })),
    ...notes.map((note) => ({ id: note.id, title: noteTitle(note), at: note.updatedAt, kind: { note }, open: () => props.onOpenNote(note.id) })),
    ...quizzes.map((quiz) => ({ id: quiz.id, title: quiz.title, at: quiz.updatedAt, kind: { quiz }, open: () => props.onOpenQuiz(quiz.id) })),
    ...decks.map((deck) => ({ id: deck.id, title: deck.title, at: deck.updatedAt, kind: { deck }, open: () => props.onOpenDeck(deck.id) }))
  ].sort((a, b) => b.at - a.at);
  const recent = all.filter((item) => !hidden.includes(item.id));
  const top = recent[0];
  const tiles = recent.slice(1, 1 + TILES);
  const peeks = useSetPeeks(recent.slice(0, 1 + TILES).flatMap(({ kind }) => ('set' in kind ? [kind.set] : [])));

  /** A tile's colour, picture and small line; the Continue sheet shows the same facts in its own words. */
  const look = ({ kind, at }: Item): { color: string; art: ReactNode; meta: string } => {
    if ('set' in kind) {
      const peek = peeks.get(kind.set.id);
      // No plain term to print (none read yet, or all math): the set's own first words.
      const text = peek?.term ? '' : notePreview({ body: kind.set.sourceMarkdown.replace(/^\s*# .*/, '') }, 160);
      return {
        color: 'c-cobalt',
        art: <span className={`home-paper ${text ? 'is-text' : 'is-term'}`}>{text || peek?.term}</span>,
        meta: peek?.known
          ? `Set · ${peek.known} of ${peek.total} known`
          : kind.set.score?.total
            ? `Set · ${percent(kind.set.score)}`
            : peek?.total
              ? `Set · ${count(peek.total, 'card')}`
              : 'Study set'
      };
    }
    if ('note' in kind) {
      const text = notePreview(kind.note, 160);
      const photo = Boolean(notePicture(kind.note));
      return {
        color: 'c-coral',
        art: <span className={`home-paper ${text ? 'is-text' : 'is-term'}`}>{text || (photo ? 'Photo' : '')}</span>,
        meta: `${photo ? 'Photo' : 'Note'} · ${when(at)}`
      };
    }
    if ('quiz' in kind) {
      const { last, questions } = kind.quiz;
      return {
        color: 'c-mint',
        art: ['A', 'B', 'C'].map((letter) => (
          <span key={letter} className="home-paper is-letter">
            {letter}
          </span>
        )),
        meta: `Quiz · ${last?.total ? percent(last) : count(questions.length, 'question')}`
      };
    }
    return {
      color: 'c-amber',
      art: <span className="home-paper is-slide">{kind.deck.slides[0]?.title || kind.deck.title}</span>,
      meta: `Presentation · ${count(kind.deck.slides.length, 'slide')}`
    };
  };

  const openMode = (item: Item, mode: StudyModeId) => {
    const { kind } = item;
    if ('set' in kind && props.onOpenSetMode) props.onOpenSetMode(kind.set.id, mode);
    else if ('note' in kind && props.onOpenNoteMode) props.onOpenNoteMode(kind.note, mode);
    else if ('deck' in kind && props.onOpenDeckMode) props.onOpenDeckMode(kind.deck, mode);
    else item.open();
  };

  const continueSheet = (item: Item) => {
    const { kind } = item;
    const peek = 'set' in kind ? peeks.get(kind.set.id) : undefined;
    // The last quiz sitting, or a set's last check of its blanks when no card is marked known.
    const last = 'quiz' in kind ? kind.quiz.last : 'set' in kind && !peek?.known ? kind.set.score : null;
    // A note, quiz or presentation is opened first; a set goes straight to its cards.
    const first = 'set' in kind ? null : 'note' in kind ? 'Open note' : 'quiz' in kind ? 'Take quiz' : 'Open slides';
    // A quiz is only ever taken as a quiz.
    const isQuiz = 'quiz' in kind;
    const modes: StudyModeId[] = isQuiz ? [] : ['flashcards', 'learn', 'test'];
    if ('note' in kind || ('set' in kind && !isCardOnlyNotes(kind.set.sourceMarkdown))) modes.push('blanks');
    if ('set' in kind && !isCardOnlyNotes(kind.set.sourceMarkdown)) modes.push('recall');
    const cells = modes.length + (first ? 1 : 0) + 1;
    const paper =
      'set' in kind ? peek?.term : 'note' in kind ? notePreview(kind.note, 150) : 'quiz' in kind ? null : kind.deck.slides[0]?.title;
    return (
      <section className="home-go" aria-labelledby="home-continue-heading">
        <div className="home-go-text">
          <h2 id="home-continue-heading" className="home-go-heading" aria-label={`Continue: ${item.title}`}>
            <span className="home-small">Continue</span>
            <button type="button" className={`home-go-title${titleSize(item.title)}`} onClick={item.open}>
              {item.title}
            </button>
          </h2>
          <p className="home-go-meta">
            {last?.total
              ? `${last.correct} of ${last.total} right last time`
              : peek?.known
                ? `${peek.known} of ${count(peek.total, 'card')} known`
                : peek?.total
                  ? `${count(peek.total, 'card')} to learn`
                  : 'set' in kind
                    ? `Study set · ${when(item.at)}`
                    : look(item).meta}
          </p>
          {last?.total ? <Squares done={last.correct} total={last.total} /> : peek?.total ? <Squares done={peek.known} total={peek.total} /> : null}
        </div>
        {paper && (
          <span className={`home-go-card${'note' in kind ? ' is-text' : paper.length > 14 ? ' is-long' : ''}`} aria-hidden="true">
            <span>{paper}</span>
          </span>
        )}
        <div className={`home-acts${cells > 5 ? ' is-many' : ''}`} role="group" aria-label={`Study ${item.title}`}>
          {first && (
            <button type="button" className="is-main" onClick={(event) => ('quiz' in kind ? growFrom(event.currentTarget, item.open) : item.open())}>
              {first}
            </button>
          )}
          {modes.map((mode, i) => (
            <button key={mode} type="button" className={!first && i === 0 ? 'is-main' : undefined} onClick={(event) => growFrom(event.currentTarget, () => openMode(item, mode))}>
              {modeLabel(mode)}
            </button>
          ))}
          {!isQuiz && <StudyMenu gamesOnly label={`Games for ${item.title}`} shortfallOf={(mode) => (mode === 'sort' && !mayHaveGroups('set' in kind ? kind.set.sourceMarkdown : 'note' in kind ? noteMarkdown(kind.note) : '') ? SORT_NEEDS : null)} onOpen={(mode) => openMode(item, mode)} className="home-games" />}
        </div>
      </section>
    );
  };

  const todayPanel = ({ due, questions, streak, answered, goal, onReview }: Today) => (
    <section className="home-today" aria-labelledby="home-today-heading">
      <div>
        <h2 id="home-today-heading" className="home-small">
          Today
        </h2>
        <p>
          <b>
            <CountUp value={due || answered} />
          </b>
          {due ? `${questions ? 'due to review' : due === 1 ? 'card due' : 'cards due'}` : `${goal > 0 ? `of ${count(goal, 'answer')}` : answered === 1 ? 'answer' : 'answers'} today`}
          {due ? (streak ? ` · ${streak}-day streak` : '') : <span className="home-calm"> Nothing due</span>}
        </p>
      </div>
      {due > 0 ? (
        <button type="button" onClick={(event) => growFrom(event.currentTarget, onReview)}>
          Review
        </button>
      ) : top && (!('note' in top.kind) || noteWords(top.kind.note)) ? (
        <button type="button" onClick={(event) => growFrom(event.currentTarget, () => openMode(top, 'learn'))}>
          Keep learning
        </button>
      ) : top && props.onGoStudy ? (
        <button type="button" onClick={props.onGoStudy}>
          Keep learning
        </button>
      ) : null}
    </section>
  );

  const starts = [
    { icon: 'upload' as const, color: 'c-lime', label: 'Add sources', short: 'Add', run: props.onAddSources },
    { icon: 'note' as const, color: 'c-cobalt', label: 'New note', short: 'Note', run: props.onNewNote },
    { icon: 'ask' as const, color: 'c-sky', label: 'Ask AI', short: 'Ask AI', run: props.onAsk }
  ];
  /** The box for typing, pasting and dropping: one line that grows once there is something in it. */
  const composer = (
    <section
      className={`home-add${started ? '' : ' is-first'}${draft ? ' has-draft' : ''}${dragging ? ' is-dragging' : ''}`}
      aria-label="Add notes"
      onDragOver={(event) => {
        if (!bringsFiles(event)) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        if (!bringsFiles(event)) return;
        event.preventDefault();
        setDragging(false);
        props.onFiles(takeDrop(event.dataTransfer));
      }}
    >
      <label className="sr-only" htmlFor="feedback-input">
        Your notes
      </label>
      <textarea
        id="feedback-input"
        className="home-input"
        {...autoCapitals}
        dir="auto"
        value={draft}
        onChange={(event) => props.onDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || !hasDraft) return;
          event.preventDefault();
          void makeSet();
        }}
        placeholder={props.touch ? 'Write or paste notes' : 'Write or paste notes, or drop files'}
        rows={1}
        aria-describedby="feedback-hint"
        spellCheck={false}
      />
      {hasDraft ? (
        <div className={`home-foot${started ? '' : ' on-paper'}`}>
          <button type="button" className="btn btn-primary" onClick={() => void makeSet()} disabled={props.busy}>
            Create set
          </button>
          <button type="button" className="btn btn-outline" onClick={() => props.onSaveNote(folderId)}>
            Save as note
          </button>
          <Suspense fallback={null}>
            <FolderPicker value={folderId} onChange={setFolderId} label="Folder" />
          </Suspense>
          <button type="button" className="btn btn-link" onClick={() => props.onDraft('')}>
            Clear
          </button>
          <span id="feedback-hint" className="meta home-count">
            {n} {n === 1 ? 'word' : 'words'}
            <span className="kbd-hint">
              {' '}
              · <kbd>{props.modKey}</kbd>
              <kbd>Enter</kbd> makes a set
            </span>
          </span>
        </div>
      ) : (
        <div className="home-starts">
          <span id="feedback-hint" className="sr-only">
            PDFs, slides, photos, Word files or a whole folder
          </span>
          {starts.map((start) => (
            <button key={start.label} type="button" aria-label={start.label} onClick={start.run}>
              {started && (
                <span className={`home-square ${start.color}`}>
                  <NavIcon name={start.icon} />
                </span>
              )}
              <span className="home-wide">{start.label}</span>
              <span className="home-narrow">{start.short}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );

  if (!started)
    return (
      <div className="home">
        <div className="home-first">
          <h2 id="empty-heading" className="home-first-title">
            What are you studying?
          </h2>
          {composer}
        </div>
        <div className="home-sample">
          <p>
            <b>Just looking?</b> Cellular respiration, 12 cards. Nothing is saved.
          </p>
          <button type="button" onClick={props.onSample}>
            Try the sample
          </button>
        </div>
        {props.welcome}
      </div>
    );

  const topFolders = childFolders(folders, null);
  const more = all.length > 1 + tiles.length;
  return (
    <div className="home">
      <h2 id="empty-heading" className="page-title">
        Home
      </h2>
      <div className={`home-top${today ? '' : ' is-alone'}`}>
        {top
          ? continueSheet(top)
          : props.onGoStudy && (
              // History cleared: still one way from here to studying.
              <section className="home-go" aria-labelledby="home-continue-heading">
                <div className="home-go-text">
                  <h2 id="home-continue-heading" className="home-go-heading">
                    <span className="home-go-title">Ready to study?</span>
                  </h2>
                </div>
                <div className="home-acts">
                  <button type="button" className="is-main" onClick={props.onGoStudy}>
                    Choose something to study
                  </button>
                </div>
              </section>
            )}
        {today && todayPanel(today)}
      </div>
      {composer}

      {topFolders.length > 0 && (
        <section aria-labelledby="home-folders">
          <h2 id="home-folders" className="home-heading">
            Folders
          </h2>
          <ul className="home-grid">
            {topFolders.map((folder) => {
              const inside = itemsIn(folder.id);
              return (
                <li key={folder.id}>
                  <button type="button" className={`home-folder c-${folder.color}`} onClick={() => props.onOpenFolder(folder.id)}>
                    <NavIcon name="folder" />
                    <span className="home-folder-name">{folder.name}</span>
                    <span className="home-folder-count">
                      <span aria-hidden="true">{inside}</span>
                      <span className="sr-only">, {count(inside, 'item')}</span>
                    </span>
                  </button>
                </li>
              );
            })}
            {props.onNewFolder && (
              <li>
                <Suspense fallback={null}>
                  <NewFolderTile onCreate={props.onNewFolder} />
                </Suspense>
              </li>
            )}
          </ul>
        </section>
      )}

      {all.length > 0 && (
        <section aria-labelledby={tiles.length ? 'home-recent' : undefined}>
          <div className="home-heading">
            {tiles.length > 0 && <h2 id="home-recent">Recent</h2>}
            <span className="home-links">
              {more && notes.length + decks.length > 0 && (
                <button type="button" className="btn btn-link" onClick={props.onNotes}>
                  All notes
                </button>
              )}
              {more && sets.length + quizzes.length > 0 && (
                <button type="button" className="btn btn-link" aria-label="All sets and quizzes" onClick={props.onSets}>
                  All sets
                </button>
              )}
              {top && (
                <button type="button" className="btn btn-link" onClick={() => props.onClearRecent(all.map((item) => item.id))}>
                  Clear history
                </button>
              )}
            </span>
          </div>
          {tiles.length > 0 && (
            <ul className="home-grid">
              {tiles.map((item) => {
                const { color, art, meta } = look(item);
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      className={`home-tile ${color}`}
                      onClick={(event) => ('quiz' in item.kind ? growFrom(event.currentTarget.querySelector('.home-art'), item.open) : item.open())}
                    >
                      <span className="home-art" aria-hidden="true">
                        {art}
                      </span>
                      <span className="home-tile-title">{item.title}</span>
                      <span className="home-tile-meta">{meta}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
      {props.welcome}
      {props.starDay != null && <StarLine day={props.starDay} />}
    </div>
  );
}
