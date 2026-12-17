import { useMemo, useState } from 'react';
import { SAMPLE_ID } from '../appShared';
import { modeShortfall } from '../games';
import { GAME_MODE_IDS, STUDY_MODE_IDS, type StudyModeId } from '../modes';
import { noteStore, type Note } from '../notes';
import { dueCount } from '../progress';
import { loadProgress } from '../studyStore';
import type { Quiz } from '../quizzes';
import { quizStore } from '../quizzes';
import type { RecentQuiz } from '../recent';
import { SAMPLE_MARKDOWN } from '../sample';
import { pickDefaultSetId } from '../studyNav';
import { DEFAULT_DIFFICULTY } from './BlankLevel';
import ModeTiles from './ModeTiles';
import { StudyItemChooser, useItemCards, type StudyItemChoice } from './StudyStrip';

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

/**
 * Which item the hubs study: the learner's pick while it still exists, else
 * the set being studied now, else the most recently studied set, else the
 * first note or quiz, else the built-in sample.
 */
export function useStudyChoice(
  sets: readonly RecentQuiz[],
  notes: readonly Note[],
  quizzes: readonly Quiz[],
  openSetId: string | null,
  day: number
): [StudyItemChoice, (choice: StudyItemChoice) => void] {
  const [picked, setPicked] = useState<StudyItemChoice | null>(null);
  const exists = (choice: StudyItemChoice | null): choice is StudyItemChoice =>
    choice !== null &&
    (choice.kind === 'set'
      ? choice.id === SAMPLE_ID || sets.some((set) => set.id === choice.id)
      : choice.kind === 'note'
        ? notes.some((note) => note.id === choice.id)
        : quizzes.some((quiz) => quiz.id === choice.id));
  const fallback = useMemo(() => {
    const setId = pickDefaultSetId(
      sets,
      openSetId,
      (id) => loadProgress(id),
      (id) => dueCount(loadProgress(id), day)
    );
    if (setId) return { kind: 'set', id: setId } as StudyItemChoice;
    if (notes.length) return { kind: 'note', id: notes[0].id } as StudyItemChoice;
    if (quizzes.length) return { kind: 'quiz', id: quizzes[0].id } as StudyItemChoice;
    return { kind: 'set', id: SAMPLE_ID } as StudyItemChoice;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sets, notes, quizzes, openSetId, day]);
  return [exists(picked) ? picked : fallback, setPicked];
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
  onGoReview: () => void;
  onGoGames: () => void;
  onGoAsk: () => void;
  onGoHome: () => void;
};

/** The Study hub (#/study): due first, then the five study modes for one item. */
export default function StudyHub(props: Props) {
  const notes = noteStore.useAll();
  const quizzes = quizStore.useAll();
  const [choice, setChoice] = useStudyChoice(props.sets, notes, quizzes, props.openSetId, props.day);
  const sample = sampleFor(props.sets);
  const cards = useItemCards(choice, sample ? [...props.sets, sample] : props.sets, notes, quizzes);
  const open = (mode: StudyModeId) => {
    if (choice.kind === 'set') props.onOpenSetMode(choice.id, mode);
    else if (choice.kind === 'note') {
      const note = notes.find((n) => n.id === choice.id);
      if (note) props.onOpenNoteMode(note, mode);
    } else {
      const quiz = quizzes.find((q) => q.id === choice.id);
      if (quiz) props.onOpenQuizMode(quiz, mode);
    }
  };
  const statOf = (mode: StudyModeId): string | null => {
    if (mode !== 'flashcards' || choice.kind !== 'set') return null;
    const progress = loadProgress(choice.id);
    // Same count as the set page: a current card the learner marked known (#358).
    if (!progress.cardCount || cards === null) return null;
    const known = progress.known.filter((id) => cards.some((card) => card.id === id)).length;
    return `${known} of ${progress.cardCount} known`;
  };
  const empty = !props.sets.length && !notes.length && !quizzes.length;
  return (
    <section aria-labelledby="study-heading">
      <div className="page-head-row">
        <h1 className="page-title" id="study-heading">
          Study
        </h1>
      </div>
      <p className="hero-sub">How do you want to study? Pick a set, note or quiz, then a way in.</p>

      <div className="study-due">
        <p className="study-due-text">
          {props.totalDue > 0 ? `${props.totalDue} card${props.totalDue === 1 ? '' : 's'} due for review` : 'Nothing due right now'}
          <span className="meta">
            {props.totalDue > 0 ? 'Spaced review across every set, hardest first.' : 'New and mastered cards come back here when they are due.'}
          </span>
        </p>
        <button type="button" className={`btn ${props.totalDue > 0 ? 'btn-primary' : 'btn-outline'}`} onClick={props.onGoReview}>
          Review due cards
        </button>
      </div>

      {empty && <p className="meta study-sample-note">Nothing of your own to study yet, so these open with sample biology cards.</p>}
      <StudyItemChooser sets={props.sets} notes={notes} quizzes={quizzes} sample={sample} value={choice} onChange={setChoice} />
      <ModeTiles kind="study" onOpen={open} stateOf={(mode) => ({ shortfall: cards === null ? 'Loading cards…' : modeShortfall(mode, cards), stat: statOf(mode) })} />
      {empty && <MakeYourOwn onGoHome={props.onGoHome} onGoAsk={props.onGoAsk} />}

      <div className="study-link-row">
        <button type="button" className="btn btn-link" onClick={props.onGoGames}>
          All {GAME_MODE_IDS.length} games, with your best scores
        </button>
      </div>
    </section>
  );
}
