import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { fetchCards } from '../api';
import { folderStore, type Folder } from '../folders';
import { SAMPLE_ID, SAMPLE_SET } from '../appShared';
import { modeCard, modeShortfall, type ModeCard } from '../games';
import { topicShortfall } from '../sort';
import { type StudyModeId } from '../modes';
import { noteMarkdown, noteWords, notePicture, noteStore, noteTitle, type Note } from '../notes';
import { deckStore, type Deck } from '../decks';
import { modeStat, type BlanksStanding, type ModeStat } from '../modeStat';
import { dueCount, today } from '../progress';
import { loadProgress } from '../studyStore';
import type { Quiz } from '../quizzes';
import { quizStore } from '../quizzes';
import { canonicalSetId, type RecentQuiz } from '../recent';
import { SAMPLE_MARKDOWN } from '../sample';
import { bestGameLabel, deckToCards, findSetForCards, isQuizCopy, pickDefaultSetId } from '../studyNav';
import ModeTiles, { MakeSetTile } from './ModeTiles';
import ExamPlan from './ExamPlan';
import ProgressPanel, { MemorizedLine } from './ProgressPanel';
import StudyHead from './StudyHead';
import { isCardOnlyNotes, PROSE_ONLY_MODES } from '../cardNotes';
import RecentlyPlayed from './RecentlyPlayed';
import { useItemCards, type StudyItemChoice } from './StudyStrip';
import StudySourcePicker, { type StudySource } from './StudySourcePicker';
import { chooseStudySource, loadMixes, mixItems, mixKey, mixLeftText, mixMarkdown, mixSize, mixTitle, unreadPhotos, useChosenStudySource, type MixSource, type StudyPick } from '../studyMix';
import { examLabel } from '../exam';
import { useSetExam } from '../useSetExam';
import type { CardEdits, StudyCard } from '../../core/facts';
import '../styles/sources.css';
import type { AskContext } from '../ai/ask';
import type { AiSettings } from '../ai/connections';
import type { ToastValue } from './Toast';

/** The AI request code loads only when there is a photo to read. */
const ReadPhotos = lazy(() => import('./ReadPhotos'));

/** The built-in sample, so every mode can be tried with no cards of your own; null once the learner has their own copy. */
export const sampleFor = (sets: readonly RecentQuiz[]): RecentQuiz | null =>
  sets.some((set) => set.id === SAMPLE_ID || set.sourceMarkdown === SAMPLE_MARKDOWN) ? null : SAMPLE_SET;

/**
 * What the Study page studies: the learner's pick while it still exists
 * (a picked group keeps the items that remain), else the set being studied
 * now, else the most recently studied set, else the first note or presentation.
 * Quizzes are taken on their own page, so neither one nor a flashcard copy an
 * older version saved from it is ever picked here for the learner.
 * With nothing of their own the modes open the built-in sample, which the
 * page says plainly and never saves or scores.
 */
export function useStudySource(
  sets: readonly RecentQuiz[],
  notes: readonly Note[],
  quizzes: readonly Quiz[],
  decks: readonly Deck[],
  folders: readonly Folder[],
  openSetId: string | null,
  day: number
): [StudySource, (source: StudySource) => void] {
  const picked = useChosenStudySource();
  const itemExists = (choice: StudyItemChoice) =>
    choice.kind === 'set'
      ? choice.id === SAMPLE_ID || sets.some((set) => set.id === choice.id)
      : choice.kind === 'note'
        ? notes.some((note) => note.id === choice.id)
        : decks.some((deck) => deck.id === choice.id);
  const fallback = useMemo((): StudySource => {
    const setId = pickDefaultSetId(
      sets.filter((set) => !isQuizCopy(set, quizzes)),
      openSetId,
      (id) => loadProgress(id),
      (id) => dueCount(loadProgress(id), day)
    );
    if (setId) return { kind: 'item', choice: { kind: 'set', id: setId } };
    // A blank or picture-only note has nothing to study, so prefer a written note.
    const written = notes.find((note) => noteWords(note));
    if (written) return { kind: 'item', choice: { kind: 'note', id: written.id } };
    if (decks.length) return { kind: 'item', choice: { kind: 'deck', id: decks[0].id } };
    if (notes.length) return { kind: 'item', choice: { kind: 'note', id: notes[0].id } };
    return { kind: 'item', choice: { kind: 'set', id: SAMPLE_ID } };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sets, notes, quizzes, decks, openSetId, day]);
  const live = ((): StudySource | null => {
    if (!picked) return null;
    if (picked.kind === 'item') return itemExists(picked.choice) ? picked : null;
    if (picked.kind === 'folder') return folders.some((f) => f.id === picked.folderId) ? picked : null;
    const left = picked.picks.filter((p) => itemExists(p));
    if (left.length > 1) return left.length === picked.picks.length ? picked : { kind: 'picks', picks: left };
    return left.length === 1 ? { kind: 'item', choice: left[0] } : null;
  })();
  return [live ?? fallback, chooseStudySource];
}

/** The cards a folder or picked group would study, for readiness: null while loading, or why it cannot. */
function useMixCards(source: StudySource, sets: readonly RecentQuiz[], notes: readonly Note[], folders: readonly Folder[]): { cards: ModeCard[] | null; markdown: string | null; error: string | null; size: number; left: number } {
  const built = useMemo(() => {
    if (source.kind === 'item') return null;
    const items = mixItems(source, notes, sets, folders);
    return { size: mixSize(items), result: mixMarkdown(mixTitle(source, items, folders), items) };
  }, [source, notes, sets, folders]);
  const markdown = built && 'markdown' in built.result ? built.result.markdown : null;
  // Opening this pick reuses its saved set (or an identical existing set).
  // Its own edits must also apply to the readiness preview.
  const remembered = source.kind !== 'item' ? canonicalSetId(sets, loadMixes()[mixKey(source)] ?? '') : '';
  const saved = markdown ? sets.find((set) => set.id === remembered) ?? sets.find((set) => set.sourceMarkdown === markdown) : undefined;
  const editsKey = JSON.stringify(saved ? loadProgress(saved.id).edits : {});
  const [cards, setCards] = useState<ModeCard[] | null>(null);
  useEffect(() => {
    if (!markdown) {
      setCards([]);
      return;
    }
    let cancelled = false;
    setCards(null);
    const edits = JSON.parse(editsKey) as CardEdits;
    fetchCards({ sourceMarkdown: markdown, ...(Object.keys(edits).length ? { edits } : {}) })
      .then((result) => !cancelled && setCards(result.cards.map(modeCard)))
      .catch(() => !cancelled && setCards([]));
    return () => {
      cancelled = true;
    };
  }, [markdown, editsKey]);
  return { cards, markdown, error: built && 'error' in built.result ? built.result.error : null, size: built?.size ?? 0, left: built && 'left' in built.result ? built.result.left : 0 };
}

const NO_CARDS: readonly ModeCard[] = [];

/** With nothing to study yet, the page starts with getting the learner's own material in. */
export function MakeYourOwn({ quizzes = 0, onAddSources, onGoHome, onGoAsk }: { quizzes?: number; onAddSources: () => void; onGoHome: () => void; onGoAsk: () => void }) {
  return (
    <section className="source-invite" aria-labelledby="study-own-heading">
      <h2 id="study-own-heading">{quizzes ? 'Add something to study' : 'Nothing of yours to study yet'}</h2>
      <p>
        {quizzes ? `Your ${quizzes === 1 ? 'quiz is' : 'quizzes are'} further down, ready to take. ` : ''}
        Drop in your notes, slides, photos or a whole folder. Every mode and game below then works from them.
      </p>
      <div className="btn-row">
        <button type="button" className="btn btn-primary" onClick={onAddSources}>
          Add sources
        </button>
        <button type="button" className="btn btn-outline" onClick={onGoHome}>
          Paste notes
        </button>
        <button type="button" className="btn btn-outline" onClick={onGoAsk}>
          Ask AI to make cards
        </button>
      </div>
    </section>
  );
}

type Props = {
  sets: readonly RecentQuiz[];
  openSetId: string | null;
  day: number;
  totalDue: number;
  onOpenSetMode: (setId: string, mode: StudyModeId) => void;
  onOpenNoteMode: (note: Note, mode: StudyModeId) => void;
  onOpenDeckMode?: (deck: Deck, mode: StudyModeId) => void;
  /** The set already open: its cards and blanks are at hand, so nothing waits on them again. */
  open?: { setId: string; cards: readonly StudyCard[] | null; blanks: BlanksStanding };
  /** Changes the exam date and pace of the set being studied. */
  updateRecent?: (change: (list: RecentQuiz[]) => RecentQuiz[]) => void;
  /** Open what is being studied on its own page, to read or edit it. */
  onOpenItem?: (kind: StudyItemChoice['kind'] | 'folder', id: string) => void;
  /** Study a whole folder or picked notes and sets as one set. */
  onOpenMixMode?: (source: MixSource, mode: StudyModeId) => void;
  onGoReview: () => void;
  onGoAsk: () => void;
  onGoHome: () => void;
  onAddSources: () => void;
  /** Ask AI to make a set from what is picked; absent while no AI model is connected. */
  onAskMake?: (request: AiMakeRequest) => void;
  /** Where to connect a model, where the Make a custom set tile leads while there is none. */
  onSetUpAi?: () => void;
  /** The learner's models, to read the text out of photos. */
  ai?: AiSettings;
  showToast?: (toast: ToastValue) => void;
  onOpenQuiz?: (quizId: string) => void;
  /** The learner's sets and quizzes, listed under the games. */
  list?: ReactNode;
};

/**
 * What the Study page hands Ask AI: a suggested prompt (shown as one
 * removable chip, not pasted into the box) and what it is made from. Nothing sends until they press Send.
 */
export type AiMakeRequest = {
  text: string;
  suggestion: { label: string; text: string };
  setId: string | null;
  context?: AskContext;
  noteId?: string;
  deckId?: string;
  folderId?: string;
};

const MAKE_CARDS =
  'Make clean flashcards from the attached material and save them as a new study set with create_set: about 20 cards unless I say otherwise, each a short distinct term, a self-contained definition under 25 words and 3 to 5 decoys, covering the important terms, facts and formulas once each with no duplicates.';

/** The Ask AI request for a clean set from the current source. What it should focus on, the learner types there. */
export function aiMakeRequest(
  source: StudySource,
  folders: readonly Folder[],
  titleOf: (pick: StudyPick) => string,
  sample?: RecentQuiz | null
): AiMakeRequest {
  // Empty: what the set should focus on is for the learner to type.
  const text = '';
  const suggestion = { label: 'Make a clean flashcard set', text: MAKE_CARDS };
  if (source.kind === 'item') {
    const { kind, id } = source.choice;
    if (kind === 'note') return { text, suggestion, setId: null, noteId: id };
    if (kind === 'deck') return { text, suggestion, setId: null, deckId: id };
    if (id === sample?.id) return { text, suggestion, setId: null, context: { label: sample.title, text: sample.sourceMarkdown } };
    return { text, suggestion, setId: id };
  }
  if (source.kind === 'folder') {
    const folder = folders.find((f) => f.id === source.folderId);
    const name = folder?.name ?? 'Folder';
    return {
      text,
      suggestion: { ...suggestion, text: `${MAKE_CARDS} Save it in that folder.` },
      setId: null,
      folderId: source.folderId,
      context: {
        label: `Folder: ${name}`,
        text: `The learner attached the folder "${name}" (id ${source.folderId}). Read its notes, photos and sets with the library tools (list_library with that folderId, read_note, list_cards) before making anything.`
      }
    };
  }
  const lines = source.picks.map((pick) => `- ${pick.kind === 'note' ? 'note' : 'set'} "${titleOf(pick)}" (id ${pick.id})`);
  return {
    text,
    suggestion,
    setId: null,
    context: {
      label: `${source.picks.length} picked items`,
      text: `The learner picked these to study together. Read each with read_note (notes and photos) or list_cards (sets) before making anything:\n${lines.join('\n')}`
    }
  };
}

/**
 * The saved set behind what is being studied, whose scores and progress the page shows:
 * the set itself, or the one a note or mix was made into before. The built-in sample has none.
 */
function savedSetId(
  source: StudySource,
  sets: readonly RecentQuiz[],
  notes: readonly Note[],
  decks: readonly Deck[]
): string | null {
  if (source.kind !== 'item') return canonicalSetId(sets, loadMixes()[mixKey(source)] ?? '');
  const { kind, id } = source.choice;
  if (kind === 'set') return id;
  if (kind === 'note') return canonicalSetId(sets, notes.find((note) => note.id === id)?.setId ?? '');
  const deck = decks.find((d) => d.id === id);
  return deck ? findSetForCards(sets, deck.title, deckToCards(deck)) : null;
}

/**
 * The Study page (#/study, and the old #/games), the one place every mode and game starts:
 * due review, what to study and when its exam is, the modes and games with the learner's
 * standing in each, what was played before, the learner's sets and quizzes, then progress.
 */
export default function StudyHub(props: Props) {
  const notes = noteStore.useAll();
  const quizzes = quizStore.useAll();
  const decks = deckStore.useAll();
  const folders = folderStore.useAll();
  const [source, setSource] = useStudySource(props.sets, notes, quizzes, decks, folders, props.openSetId, props.day);
  const [picking, setPicking] = useState(false);
  const [examOpen, setExamOpen] = useState(false);
  const examId = useId();
  const examLink = useRef<HTMLButtonElement>(null);
  /** Put the exam form away; the link that opened it takes the focus. */
  const closeExam = () => {
    setExamOpen(false);
    examLink.current?.focus();
  };
  const sample = sampleFor(props.sets);
  const allSets = sample ? [...props.sets, sample] : props.sets;
  const choice = source.kind === 'item' ? source.choice : null;
  const { openSaved: studied, openExam, changeOpenExam } = useSetExam(props.sets, savedSetId(source, props.sets, notes, decks), folders, (change) => props.updateRecent?.(change));
  /** "Exam Jan 3", then what a phone has no room for: the days left and the pace. */
  const [examName, ...examRest] = examLabel(openExam ?? {}).split(' · ');
  const atHand = choice && (studied?.id ?? (choice.kind === 'set' ? choice.id : null)) === props.open?.setId ? props.open : undefined;
  // A presentation already saved as a set uses that set's cards, which carry their ids for progress and the exam plan.
  const cardsChoice = choice && studied && choice.kind === 'deck' ? { kind: 'set' as const, id: studied.id } : choice;
  const fetched = useItemCards(atHand?.cards ? null : cardsChoice, allSets, notes, decks);
  const itemCards = atHand?.cards ?? fetched;
  const mix = useMixCards(source, props.sets, notes, folders);
  const cards = choice ? itemCards : mix.cards;
  const photos = useMemo(() => unreadPhotos(source, notes, folders), [source, notes, folders]);
  const label = sourceLabel(source, allSets, notes, decks, folders, mix.size, photos.length, sample);
  const open = (mode: StudyModeId) => {
    if (source.kind !== 'item') return props.onOpenMixMode?.(source, mode);
    const { kind, id } = source.choice;
    if (kind === 'set') props.onOpenSetMode(id, mode);
    else if (kind === 'note') {
      const note = notes.find((n) => n.id === id);
      if (note) props.onOpenNoteMode(note, mode);
    } else {
      const deck = decks.find((d) => d.id === id);
      if (deck) props.onOpenDeckMode?.(deck, mode);
    }
  };
  const chosenSet = choice?.kind === 'set' ? allSets.find((set) => set.id === choice.id) : studied && choice?.kind === 'deck' ? studied : undefined;
  const chosenNote = choice?.kind === 'note' ? notes.find((note) => note.id === choice.id) : undefined;
  /** The notes the cards were made from, whose headings are Sort's groups. */
  const cardsFrom = choice ? (chosenSet ?? studied)?.sourceMarkdown ?? (chosenNote ? noteMarkdown(chosenNote) : null) : mix.markdown;
  // A saved set's modes open while its cards load: each shows its own wait, and blanks need no cards at all.
  // A saved set without groups opens Sort all the same: that is where its cards get topics.
  const needsTopics = Boolean(chosenSet && cards && modeShortfall('sort', cards, cardsFrom));
  const shortfall = (mode: StudyModeId) =>
    mix.error ?? (cards ? (mode === 'sort' && needsTopics ? topicShortfall(cards) : modeShortfall(mode, cards, cardsFrom)) : chosenSet ? null : 'Loading cards…');
  /** A set made only of cards (imported, or from Ask AI) offers the card modes only. */
  const hiddenModes = chosenSet && isCardOnlyNotes(chosenSet.sourceMarkdown) ? PROSE_ONLY_MODES : undefined;
  const progress = studied ? loadProgress(studied.id) : null;
  const lastCheck = studied?.score ?? null;
  const blanks = atHand ? { ...atHand.blanks, score: atHand.blanks.score ?? lastCheck } : lastCheck ? { answered: 0, total: 0, score: lastCheck } : null;
  const statOf = (mode: StudyModeId): ModeStat | null => (progress && cards ? modeStat(mode, cards, progress, blanks) : null);
  const progresses = useMemo(() => props.sets.map((set) => loadProgress(set.id)), [props.sets]);
  /** Nothing of the learner's to study, whatever quizzes they have to take. An old copy of a quiz counts only once opened. */
  const empty = !notes.length && !decks.length && props.sets.every((set) => isQuizCopy(set, quizzes) && choice !== null && choice.id !== set.id);
  // Asking for the sample (or playing it) makes it what is being studied; until then the page invites the learner's own material.
  const chosen = useChosenStudySource();
  const choseSample = chosen?.kind === 'item' && chosen.choice.id === SAMPLE_ID;
  /** Cards the server made have ids; a presentation's get theirs with the set. */
  const ownCards = studied && cards?.length && cards.every((card) => card.id) ? (cards as readonly StudyCard[]) : null;
  const planned = progress && ownCards && props.updateRecent ? { progress, cards: ownCards } : null;
  /** An empty page's tiles show the sample, not an empty note's lack of cards. */
  const tileCards = empty && !choseSample ? NO_CARDS : cards;
  const openable = source.kind === 'folder' ? (['folder', source.folderId] as const) : choice ? ([choice.kind, choice.id] as const) : null;
  /** A set's cards are the other tab of this page; anything else opens on a page of its own. */
  const { onOpenItem } = props;
  const onCards = choice?.kind === 'set' && onOpenItem ? () => onOpenItem('set', choice.id) : undefined;
  // The make tile fills the short row, beside the three study modes a card-only set has. Two full rows put it on a line of its own.
  const columns = hiddenModes ? 4 : 5;
  const titleOf = (pick: StudyPick) => {
    const note = pick.kind === 'note' ? notes.find((n) => n.id === pick.id) : undefined;
    return note ? noteTitle(note) : (allSets.find((set) => set.id === pick.id)?.title ?? 'Untitled');
  };
  const makeSet =
    empty && !choseSample ? (
      <MakeSetTile wide={columns === 5} blurb="Ask AI for cards on any topic." onClick={props.onGoAsk} />
    ) : props.onAskMake ? (
      <MakeSetTile wide={columns === 5} blurb="AI writes cards from this, on what you choose." onClick={() => props.onAskMake?.(aiMakeRequest(source, folders, titleOf, sample))} />
    ) : (
      <MakeSetTile wide={columns === 5} blurb="Connect an AI model and it writes the cards." onClick={() => props.onSetUpAi?.()} />
    );
  return (
    <section aria-labelledby="study-heading" className="study-hub">
      <StudyHead
        name={empty && !choseSample ? null : label.name}
        due={props.totalDue}
        onReview={props.onGoReview}
        tab={onCards && !(empty && !choseSample) ? 'modes' : undefined}
        cards={cards?.length}
        onCards={onCards}
      >
        {!(empty && !choseSample) && (
          <div className="study-source-meta">
            {label.detail && <span className="meta">{mixLeftText(mix.size, mix.left) ?? label.detail}</span>}
            {planned && (
              <button ref={examLink} type="button" className="btn btn-link study-exam" title={examLabel(openExam ?? {})} aria-expanded={examOpen} aria-controls={examOpen ? examId : undefined} onClick={() => setExamOpen(!examOpen)}>
                {examName}
                {examRest.length > 0 && <span className="study-exam-rest"> · {examRest.join(' · ')}</span>}
              </button>
            )}
            {openable && !onCards && props.onOpenItem && (
              <button type="button" className="btn btn-link" aria-label={`Open ${label.name}`} onClick={() => props.onOpenItem?.(openable[0], openable[1])}>
                Open
              </button>
            )}
            {empty ? (
              <button type="button" className="btn btn-link" onClick={props.onAddSources}>
                Add sources
              </button>
            ) : (
              <button type="button" className="btn btn-link" onClick={() => setPicking(true)} aria-haspopup="dialog">
                Change
              </button>
            )}
          </div>
        )}
      </StudyHead>
      {empty && !choseSample && <MakeYourOwn quizzes={quizzes.length} onAddSources={props.onAddSources} onGoHome={props.onGoHome} onGoAsk={props.onGoAsk} />}
      {progress && ownCards && <MemorizedLine progress={progress} cards={ownCards} day={today()} />}
      {planned && <ExamPlan key={studied?.id} id={examId} progress={planned.progress} cards={planned.cards} day={today()} open={examOpen} exam={openExam} onExamChange={changeOpenExam} onDone={closeExam} />}
      {photos.length > 0 && props.ai && props.onSetUpAi && props.showToast && (
        <Suspense fallback={<div className="read-photos" />}>
          <ReadPhotos notes={photos} ai={props.ai} onSetUpAi={props.onSetUpAi} showToast={props.showToast} />
        </Suspense>
      )}
      {picking && (
        <StudySourcePicker sets={props.sets} notes={notes} decks={decks} folders={folders} sample={sample} value={source} onChange={setSource} onClose={() => setPicking(false)} />
      )}

      {empty && !choseSample && <p className="meta study-sample-note">Just looking? Open any of these to try it on a built-in biology sample. The sample is never saved with your own sets.</p>}
      <h2 className="study-strip-title">Study modes</h2>
      <ModeTiles kind="study" onOpen={open} cards={tileCards} hidden={hiddenModes} columns={columns} stateOf={(mode) => ({ shortfall: shortfall(mode), stat: statOf(mode) })}>
        {columns === 4 && makeSet}
      </ModeTiles>
      <h2 className="study-strip-title">Games</h2>
      <ModeTiles kind="game" onOpen={open} cards={tileCards} stateOf={(mode) => ({ shortfall: shortfall(mode), blurb: mode === 'sort' && needsTopics ? 'Give your cards topics, then sort them.' : undefined, stat: progress ? statOf(mode) : bestGameLabel(mode, progresses) })}>
        {columns === 5 && makeSet}
      </ModeTiles>

      <RecentlyPlayed sets={props.sets} quizzes={quizzes} onPlay={props.onOpenSetMode} onOpenQuiz={props.onOpenQuiz} />

      {(!empty || quizzes.length > 0) && <Suspense fallback={null}>{props.list}</Suspense>}

      {progress && ownCards && <ProgressPanel progress={progress} cards={ownCards} day={today()} />}
    </section>
  );
}

/** The name of what is being studied, and a line saying what it holds. */
function sourceLabel(
  source: StudySource,
  sets: readonly RecentQuiz[],
  notes: readonly Note[],
  decks: readonly Deck[],
  folders: readonly Folder[],
  size: number,
  unread: number,
  sample: RecentQuiz | null
): { name: string; detail: string | null } {
  const things = [size || !unread ? `${size} item${size === 1 ? '' : 's'}` : '', unread ? `${unread} photo${unread === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
  if (source.kind === 'folder') return { name: folders.find((f) => f.id === source.folderId)?.name ?? 'Folder', detail: `Whole folder · ${things}` };
  if (source.kind === 'picks') {
    const titles = source.picks.map((pick) => {
      const note = pick.kind === 'note' ? notes.find((n) => n.id === pick.id) : undefined;
      return note ? noteTitle(note) : (sets.find((set) => set.id === pick.id)?.title ?? 'Untitled');
    });
    const name = titles.length <= 2 ? titles.join(' + ') : `${titles.slice(0, 2).join(', ')} + ${titles.length - 2} more`;
    return { name, detail: `Studied together as one set · ${things}` };
  }
  const { kind, id } = source.choice;
  if (kind === 'note') {
    const note = notes.find((n) => n.id === id);
    return { name: note ? noteTitle(note) : 'Note', detail: note && notePicture(note) ? 'Photo' : 'Note' };
  }
  if (kind === 'deck') return { name: decks.find((d) => d.id === id)?.title ?? 'Presentation', detail: 'Presentation' };
  const set = sets.find((s) => s.id === id);
  return { name: set?.title ?? 'Set', detail: sample?.id === id ? 'Built-in sample' : null };
}
