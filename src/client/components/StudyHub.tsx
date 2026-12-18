import { useEffect, useMemo, useState } from 'react';
import { fetchCards } from '../api';
import { folderStore, type Folder } from '../folders';
import { SAMPLE_ID } from '../appShared';
import { modeShortfall, type ModeCard } from '../games';
import { type StudyModeId } from '../modes';
import { noteStore, noteTitle, type Note } from '../notes';
import { dueCount } from '../progress';
import { loadProgress } from '../studyStore';
import type { Quiz } from '../quizzes';
import { quizStore } from '../quizzes';
import type { RecentQuiz } from '../recent';
import { SAMPLE_MARKDOWN } from '../sample';
import { bestGameLabel, pickDefaultSetId } from '../studyNav';
import { DEFAULT_DIFFICULTY } from './BlankLevel';
import ModeTiles from './ModeTiles';
import { isCardOnlyNotes, PROSE_ONLY_MODES } from '../cardIO';
import { useItemCards, type StudyItemChoice } from './StudyStrip';
import StudySourcePicker, { type StudySource } from './StudySourcePicker';
import { mixItems, mixMarkdown, mixSize, mixTitle, type MixSource, type StudyPick } from '../studyMix';
import type { AskContext } from '../ai/ask';

const SAMPLE_SET: RecentQuiz = {
  id: SAMPLE_ID,
  title: 'Cellular respiration (sample)',
  sourceMarkdown: SAMPLE_MARKDOWN,
  difficulty: DEFAULT_DIFFICULTY,
  blankCount: 0,
  updatedAt: 0,
  score: null
};

/** The built-in sample, so every mode can be tried with no cards of your own; null once it is in the library. */
export const sampleFor = (sets: readonly RecentQuiz[]): RecentQuiz | null =>
  sets.some((set) => set.id === SAMPLE_ID || set.sourceMarkdown === SAMPLE_MARKDOWN) ? null : SAMPLE_SET;

/** The last pick on the Study page, kept while the tab is open so coming back finds it. */
let lastSource: StudySource | null = null;

/**
 * What the Study page studies: the learner's pick while it still exists
 * (a picked group keeps the items that remain), else the set being studied
 * now, else the most recently studied set, else the first note or quiz,
 * else the built-in sample.
 */
export function useStudySource(
  sets: readonly RecentQuiz[],
  notes: readonly Note[],
  quizzes: readonly Quiz[],
  folders: readonly Folder[],
  openSetId: string | null,
  day: number
): [StudySource, (source: StudySource) => void] {
  const [picked, setPickedState] = useState<StudySource | null>(lastSource);
  const setPicked = (source: StudySource) => {
    lastSource = source;
    setPickedState(source);
  };
  const itemExists = (choice: StudyItemChoice) =>
    choice.kind === 'set'
      ? choice.id === SAMPLE_ID || sets.some((set) => set.id === choice.id)
      : choice.kind === 'note'
        ? notes.some((note) => note.id === choice.id)
        : quizzes.some((quiz) => quiz.id === choice.id);
  const fallback = useMemo((): StudySource => {
    const setId = pickDefaultSetId(
      sets,
      openSetId,
      (id) => loadProgress(id),
      (id) => dueCount(loadProgress(id), day)
    );
    if (setId) return { kind: 'item', choice: { kind: 'set', id: setId } };
    if (notes.length) return { kind: 'item', choice: { kind: 'note', id: notes[0].id } };
    if (quizzes.length) return { kind: 'item', choice: { kind: 'quiz', id: quizzes[0].id } };
    return { kind: 'item', choice: { kind: 'set', id: SAMPLE_ID } };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sets, notes, quizzes, openSetId, day]);
  const live = ((): StudySource | null => {
    if (!picked) return null;
    if (picked.kind === 'item') return itemExists(picked.choice) ? picked : null;
    if (picked.kind === 'folder') return folders.some((f) => f.id === picked.folderId) ? picked : null;
    const left = picked.picks.filter((p) => itemExists(p));
    if (left.length > 1) return left.length === picked.picks.length ? picked : { kind: 'picks', picks: left };
    return left.length === 1 ? { kind: 'item', choice: left[0] } : null;
  })();
  return [live ?? fallback, setPicked];
}

/** The cards a folder or picked group would study, for readiness: null while loading, or why it cannot. */
function useMixCards(source: StudySource, sets: readonly RecentQuiz[], notes: readonly Note[], folders: readonly Folder[]): { cards: ModeCard[] | null; error: string | null; size: number } {
  const built = useMemo(() => {
    if (source.kind === 'item') return null;
    const items = mixItems(source, notes, sets, folders);
    return { size: mixSize(items), result: mixMarkdown(mixTitle(source, items, folders), items) };
  }, [source, notes, sets, folders]);
  const markdown = built && 'markdown' in built.result ? built.result.markdown : null;
  const [cards, setCards] = useState<ModeCard[] | null>(null);
  useEffect(() => {
    if (!markdown) {
      setCards([]);
      return;
    }
    let cancelled = false;
    setCards(null);
    fetchCards({ sourceMarkdown: markdown })
      .then((result) => !cancelled && setCards(result.cards.map((card) => ({ id: card.id, term: card.term, definition: card.definition }))))
      .catch(() => !cancelled && setCards([]));
    return () => {
      cancelled = true;
    };
  }, [markdown]);
  return { cards, error: built && 'error' in built.result ? built.result.error : null, size: built?.size ?? 0 };
}

/** The ways to get cards of your own, under the sample. */
export function MakeYourOwn({ onGoHome, onGoAsk }: { onGoHome: () => void; onGoAsk: () => void }) {
  return (
    <div className="study-empty-start">
      <h2 className="study-strip-title">Use your own cards</h2>
      <button type="button" className="btn btn-primary" onClick={onGoHome}>
        Paste notes
      </button>
      <button type="button" className="btn btn-outline" onClick={onGoAsk}>
        Ask AI to make cards
      </button>
    </div>
  );
}

type Props = {
  sets: readonly RecentQuiz[];
  openSetId: string | null;
  day: number;
  totalDue: number;
  onOpenSetMode: (setId: string, mode: StudyModeId) => void;
  onOpenNoteMode: (note: Note, mode: StudyModeId) => void;
  onOpenQuizMode: (quiz: Quiz, mode: StudyModeId) => void;
  /** Study a whole folder or picked notes and sets as one set. */
  onOpenMixMode?: (source: MixSource, mode: StudyModeId) => void;
  onGoReview: () => void;
  onGoAsk: () => void;
  onGoHome: () => void;
  /** Ask AI to make a set from what is picked; absent while no AI model is connected. */
  onAskMake?: (request: AiMakeRequest) => void;
  /** Where to connect a model, shown in place of the AI box while there is none. */
  onSetUpAi?: () => void;
};

/**
 * What the Study page hands Ask AI: a suggested prompt (shown as one
 * removable chip, not pasted into the box), the learner's focus as their own
 * words, and what it is made from. Nothing sends until they press Send.
 */
export type AiMakeRequest = {
  text: string;
  suggestion: { label: string; text: string };
  setId: string | null;
  context?: AskContext;
  noteId?: string;
  quizId?: string;
  folderId?: string;
};

const MAKE_CARDS =
  'Make clean flashcards from the attached material and save them as a new study set with create_set: about 20 cards unless I say otherwise, each a short distinct term and a self-contained definition under 25 words, covering the important terms, facts and formulas once each with no duplicates.';

/** The Ask AI request for a clean set from the current source, with the learner's focus. */
export function aiMakeRequest(
  source: StudySource,
  focus: string,
  folders: readonly Folder[],
  titleOf: (pick: StudyPick) => string,
  sample?: RecentQuiz | null
): AiMakeRequest {
  const text = focus ? `Focus on: ${focus}` : '';
  const suggestion = { label: 'Make a clean flashcard set', text: MAKE_CARDS };
  if (source.kind === 'item') {
    const { kind, id } = source.choice;
    if (kind === 'note') return { text, suggestion, setId: null, noteId: id };
    if (kind === 'quiz') return { text, suggestion, setId: null, quizId: id };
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
        text: `The learner attached the folder "${name}" (id ${source.folderId}). Read its notes and sets with the library tools (list_library, read_note, list_cards) before making anything.`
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
      text: `The learner picked these to study together. Read each with read_note (notes) or list_cards (sets) before making anything:\n${lines.join('\n')}`
    }
  };
}

/** The Study page (#/study, and the old #/games): due review, what to study, then every study mode and game. */
export default function StudyHub(props: Props) {
  const notes = noteStore.useAll();
  const quizzes = quizStore.useAll();
  const folders = folderStore.useAll();
  const [source, setSource] = useStudySource(props.sets, notes, quizzes, folders, props.openSetId, props.day);
  const [picking, setPicking] = useState(false);
  const sample = sampleFor(props.sets);
  const allSets = sample ? [...props.sets, sample] : props.sets;
  const choice = source.kind === 'item' ? source.choice : null;
  const itemCards = useItemCards(choice, allSets, notes, quizzes);
  const mix = useMixCards(source, props.sets, notes, folders);
  const cards = choice ? itemCards : mix.cards;
  const label = sourceLabel(source, allSets, notes, quizzes, folders, mix.size);
  const open = (mode: StudyModeId) => {
    if (source.kind !== 'item') return props.onOpenMixMode?.(source, mode);
    const { kind, id } = source.choice;
    if (kind === 'set') props.onOpenSetMode(id, mode);
    else if (kind === 'note') {
      const note = notes.find((n) => n.id === id);
      if (note) props.onOpenNoteMode(note, mode);
    } else {
      const quiz = quizzes.find((q) => q.id === id);
      if (quiz) props.onOpenQuizMode(quiz, mode);
    }
  };
  const shortfall = (mode: StudyModeId) => mix.error ?? (cards === null ? 'Loading cards…' : modeShortfall(mode, cards));
  /** A set made only of cards (imported, or from Ask AI) offers the card modes only, as on its own page. */
  const chosenSet = choice?.kind === 'set' ? allSets.find((set) => set.id === choice.id) : undefined;
  const hiddenModes = chosenSet && isCardOnlyNotes(chosenSet.sourceMarkdown) ? PROSE_ONLY_MODES : undefined;
  const statOf = (mode: StudyModeId): string | null => {
    if (mode !== 'flashcards' || choice?.kind !== 'set') return null;
    const progress = loadProgress(choice.id);
    // Same count as the set page: a current card the learner marked known (#358).
    if (!cards?.length) return null;
    const known = progress.known.filter((id) => cards.some((card) => card.id === id)).length;
    return `${known} of ${cards.length} known`;
  };
  const progresses = useMemo(() => props.sets.map((set) => loadProgress(set.id)), [props.sets]);
  const empty = !props.sets.length && !notes.length && !quizzes.length;
  return (
    <section aria-labelledby="study-heading" className="study-hub">
      <div className="page-head-row">
        <h1 className="page-title" id="study-heading">
          Study
        </h1>
      </div>

      {props.totalDue > 0 ? (
        <div className="study-due">
          <p className="study-due-text">
            {props.totalDue} card{props.totalDue === 1 ? '' : 's'} due for review
            <span className="meta">Spaced review across everything you have studied, hardest first.</span>
          </p>
          <button type="button" className="btn btn-primary" onClick={props.onGoReview}>
            Review now
          </button>
        </div>
      ) : null}

      <div className="study-source">
        <div className="study-source-text">
          <span className="meta">Studying</span>
          <strong className="study-source-name">{label.name}</strong>
          {label.detail && <span className="meta">{label.detail}</span>}
        </div>
        <button type="button" className="btn btn-outline" onClick={() => setPicking(true)} aria-haspopup="dialog">
          Change
        </button>
      </div>
      {empty && <p className="meta study-sample-note">Nothing of your own yet, so these open with the sample biology cards.</p>}
      {picking && (
        <StudySourcePicker sets={props.sets} notes={notes} quizzes={quizzes} folders={folders} sample={sample} value={source} onChange={setSource} onClose={() => setPicking(false)} />
      )}

      <h2 className="study-strip-title">Study modes</h2>
      <ModeTiles kind="study" onOpen={open} hidden={hiddenModes} stateOf={(mode) => ({ shortfall: shortfall(mode), stat: statOf(mode) })} />
      <h2 className="study-strip-title">Games</h2>
      <ModeTiles kind="game" onOpen={open} stateOf={(mode) => ({ shortfall: shortfall(mode), stat: bestGameLabel(mode, progresses) })} />

      {!empty && (
        <StudyAiBox
          label={label.name}
          onAskMake={
            props.onAskMake &&
            ((focus) =>
              props.onAskMake?.(
                aiMakeRequest(
                  source,
                  focus,
                  folders,
                  (pick) => {
                    const note = pick.kind === 'note' ? notes.find((n) => n.id === pick.id) : undefined;
                    return note ? noteTitle(note) : (allSets.find((set) => set.id === pick.id)?.title ?? 'Untitled');
                  },
                  sample
                )
              ))
          }
          onSetUpAi={props.onSetUpAi}
        />
      )}
      {empty && <MakeYourOwn onGoHome={props.onGoHome} onGoAsk={props.onGoAsk} />}
    </section>
  );
}

/** The name of what is being studied, and a line saying what it holds. */
function sourceLabel(
  source: StudySource,
  sets: readonly RecentQuiz[],
  notes: readonly Note[],
  quizzes: readonly Quiz[],
  folders: readonly Folder[],
  size: number
): { name: string; detail: string | null } {
  const things = `${size} item${size === 1 ? '' : 's'}`;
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
    return { name: note ? noteTitle(note) : 'Note', detail: 'Note' };
  }
  if (kind === 'quiz') return { name: quizzes.find((q) => q.id === id)?.title ?? 'Quiz', detail: 'Quiz' };
  const set = sets.find((s) => s.id === id);
  return { name: set?.title ?? 'Set', detail: id === SAMPLE_ID ? 'Sample set' : 'Flashcard set' };
}

/**
 * Cards made from notes by rule can come out rough. This asks the
 * learner's own AI model for a clean set from the same material instead;
 * without a model it says where to connect one, and nothing else needs it.
 */
function StudyAiBox({ label, onAskMake, onSetUpAi }: { label: string; onAskMake?: (focus: string) => void; onSetUpAi?: () => void }) {
  const [focus, setFocus] = useState('');
  return (
    <form
      className="study-ai"
      aria-labelledby="study-ai-title"
      onSubmit={(event) => {
        event.preventDefault();
        onAskMake?.(focus.trim());
        setFocus('');
      }}
    >
      <h2 className="study-strip-title" id="study-ai-title">
        Make a custom set with AI
      </h2>
      <p className="meta">Cards made automatically from notes can come out rough. AI can write a clean set from {label}, aimed at what you want to practise.</p>
      {onAskMake ? (
        <div className="study-ai-row">
          <input
            className="text-input"
            aria-label="What should the set focus on? (optional)"
            placeholder="Optional: e.g. only the Krebs cycle, 15 cards, include the numbers"
            value={focus}
            maxLength={500}
            onChange={(event) => setFocus(event.target.value)}
          />
          <button type="submit" className="btn btn-primary">
            Make it with AI
          </button>
        </div>
      ) : (
        <p className="study-ai-row">
          <button type="button" className="btn btn-outline" onClick={onSetUpAi}>
            Connect an AI model in Settings
          </button>
        </p>
      )}
    </form>
  );
}
