import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CardEdits, StudyCard } from '../../core/facts';
import type { ReviewOutcome } from '../../core/review';
import type { TestResult } from '../../core/study';
import { ApiError, fetchCards, type StudySource } from '../api';
import { addCards, buildBackup, editCard, fileStem, toCsv, toTsv, undoDelete } from '../cardIO';
import { downloadTextFile } from '../exportAnki';
import { recordOutcomes, today } from '../progress';
import { recentIdFor } from '../recent';
import { addAttempt, loadProgress, updateStoredProgress, type SetProgress } from '../studyStore';
import Flashcards from './Flashcards';
import Learn from './Learn';
import Match from './Match';
import PracticeTest from './PracticeTest';
import ProgressPanel from './ProgressPanel';
import SetCards from './SetCards';

export type Mode = 'notes' | 'flashcards' | 'learn' | 'test' | 'match';
export const MODES: ReadonlyArray<{ id: Mode; label: string }> = [
  { id: 'notes', label: 'Notes' },
  { id: 'flashcards', label: 'Flashcards' },
  { id: 'learn', label: 'Learn' },
  { id: 'test', label: 'Test' },
  { id: 'match', label: 'Match' }
];

export type StudySetState = {
  setId: string | null;
  /** The notes plus the learner's card edits, sent with every study request. */
  source: StudySource | null;
  cards: StudyCard[] | null;
  cardsError: string | null;
  progress: SetProgress;
  updateProgress: (change: (progress: SetProgress) => SetProgress) => void;
  /** Re-read progress written by another screen (review). */
  reload: () => void;
};

const hasEdits = (edits: CardEdits) => Boolean(edits.added?.length || edits.deleted?.length || Object.keys(edits.changed ?? {}).length);

/** Cards for the open notes (from the server) and this browser's progress on them. */
export function useStudySet(sourceMarkdown: string | null): StudySetState {
  const setId = sourceMarkdown ? recentIdFor(sourceMarkdown) : null;
  const [cards, setCards] = useState<StudyCard[] | null>(null);
  const [cardsError, setCardsError] = useState<string | null>(null);
  const [progress, setProgress] = useState<SetProgress>(() => loadProgress(setId ?? ''));
  const [loadedFor, setLoadedFor] = useState(setId);
  if (loadedFor !== setId) {
    // A different set: its progress replaces the old one before anything renders.
    setLoadedFor(setId);
    setProgress(loadProgress(setId ?? ''));
    setCards(null);
    setCardsError(null);
  }

  const editsKey = JSON.stringify(progress.edits);
  const source = useMemo<StudySource | null>(() => {
    if (!sourceMarkdown) return null;
    const edits = JSON.parse(editsKey) as CardEdits;
    return hasEdits(edits) ? { sourceMarkdown, edits } : { sourceMarkdown };
  }, [sourceMarkdown, editsKey]);

  const updateProgress = useCallback(
    (change: (progress: SetProgress) => SetProgress) => {
      if (setId) setProgress(updateStoredProgress(setId, change));
      else setProgress(change);
    },
    [setId]
  );
  const reload = useCallback(() => {
    if (setId) setProgress(loadProgress(setId));
  }, [setId]);

  useEffect(() => {
    if (!source || !setId) return;
    const controller = new AbortController();
    fetchCards(source, controller.signal)
      .then(({ cards: next }) => {
        if (controller.signal.aborted) return;
        setCards(next);
        setCardsError(null);
        // Forget sorting for cards that no longer exist. Deleted cards keep their
        // history so "undo" brings them back whole.
        const ids = new Set(next.map((c) => c.id));
        updateProgress((p) => {
          const gone = new Set(p.edits.deleted ?? []);
          const keep = (id: string) => ids.has(id) || gone.has(id);
          return {
            ...p,
            cardCount: next.length,
            starred: p.starred.filter(keep),
            known: p.known.filter(keep),
            learning: p.learning.filter(keep),
            mastery: Object.fromEntries(Object.entries(p.mastery).filter(([id]) => keep(id)))
          };
        });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setCards([]);
        setCardsError(
          err instanceof ApiError && err.status === 422
            ? 'No cards could be made from these notes. Cards come from definitions ("X means Y", "X: Y", tables) and bold key terms. You can also add cards yourself or import them.'
            : err instanceof ApiError
              ? err.message
              : 'Could not load cards. Please try again.'
        );
      });
    return () => controller.abort();
  }, [source, setId, updateProgress]);

  return { setId, source, cards, cardsError, progress, updateProgress, reload };
}

const toggle = (list: readonly string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

/** Per card: missed if any question about it was wrong. */
function testOutcomes(result: TestResult): { outcomes: Array<[string, ReviewOutcome]>; missed: string[] } {
  const state = new Map<string, boolean>();
  for (const r of result.results) for (const id of r.cardIds) state.set(id, (state.get(id) ?? true) && r.correct);
  const outcomes = [...state.entries()].map(([id, ok]) => [id, ok ? 'correct' : 'missed'] as [string, ReviewOutcome]);
  return { outcomes, missed: outcomes.filter(([, o]) => o === 'missed').map(([id]) => id) };
}

type ModeProps = {
  mode: Exclude<Mode, 'notes'>;
  title: string;
  difficulty: number;
  study: StudySetState;
  onReview?: () => void;
  /** Ask the learner's AI about a card; absent when no AI is connected. */
  onAsk?: (question: string) => void;
};

/** The study screen for one non-notes mode. */
export function StudyMode({ mode, title, difficulty, study, onReview, onAsk }: ModeProps) {
  const { cards, cardsError, progress, updateProgress, source } = study;
  const [undo, setUndo] = useState<{ card: StudyCard; before: CardEdits } | null>(null);
  const toggleStar = useCallback((id: string) => updateProgress((p) => ({ ...p, starred: toggle(p.starred, id) })), [updateProgress]);
  const answered = useCallback(
    (id: string, outcome: ReviewOutcome) => updateProgress((p) => recordOutcomes(p, [[id, outcome]], today())),
    [updateProgress]
  );

  if (cards === null || !source) {
    return (
      <section className="card sheet is-loading" aria-busy="true" aria-label="Loading cards">
        <div className="skeleton skeleton-title" />
        <div className="skeleton" />
        <div className="skeleton short" />
      </section>
    );
  }

  const cardList = (
    <SetCards
      cards={cards}
      starred={progress.starred}
      onToggleStar={toggleStar}
      onEdit={(card, next) => {
        if (!next) setUndo({ card, before: progress.edits });
        updateProgress((p) => ({ ...p, edits: editCard(p.edits, card, next) }));
      }}
      onAdd={(pairs) => updateProgress((p) => ({ ...p, edits: addCards(p.edits, pairs) }))}
      onUndoDelete={
        undo
          ? () => {
              updateProgress((p) => ({ ...p, edits: undoDelete(p.edits, undo.card, undo.before) }));
              setUndo(null);
            }
          : null
      }
      onExport={(format) => {
        const stem = fileStem(title);
        if (format === 'csv') downloadTextFile(`${stem}.csv`, toCsv(cards));
        else if (format === 'tsv') downloadTextFile(`${stem}.txt`, toTsv(cards));
        else downloadTextFile(`${stem}.blanklearn.json`, buildBackup({ title, sourceMarkdown: source.sourceMarkdown, difficulty, edits: progress.edits, cards }));
      }}
    />
  );

  if (cardsError || cards.length === 0) {
    return (
      <>
        <section className="card sheet no-blanks" role="status">
          <h3 className="card-title">No cards yet</h3>
          <p>{cardsError ?? 'No cards could be made from these notes.'}</p>
        </section>
        {cardList}
      </>
    );
  }

  if (mode === 'flashcards') {
    return (
      <>
        <Flashcards
          cards={cards}
          starred={progress.starred}
          known={progress.known}
          learning={progress.learning}
          onToggleStar={toggleStar}
          onSort={(id, pile) =>
            updateProgress((p) => {
              const sorted = {
                ...p,
                known: pile === 'known' ? [...p.known.filter((x) => x !== id), id] : p.known.filter((x) => x !== id),
                learning: pile === 'learning' ? [...p.learning.filter((x) => x !== id), id] : p.learning.filter((x) => x !== id)
              };
              return pile ? recordOutcomes(sorted, [[id, pile === 'known' ? 'self-known' : 'self-learning']], today()) : sorted;
            })
          }
          onRestart={(keepKnown) => updateProgress((p) => ({ ...p, known: keepKnown, learning: [] }))}
          onAsk={onAsk}
        />
        <ProgressPanel progress={progress} cards={cards} day={today()} onReview={onReview} />
        {cardList}
      </>
    );
  }
  if (mode === 'learn') {
    return (
      <Learn
        source={source}
        cards={cards}
        mastery={progress.mastery}
        onMastery={(mastery) => updateProgress((p) => ({ ...p, mastery }))}
        onAnswered={answered}
        onRoundDone={(round) => updateProgress((p) => addAttempt(p, { at: Date.now(), mode: 'learn', ...round }))}
      />
    );
  }
  if (mode === 'test') {
    return (
      <PracticeTest
        source={source}
        cardCount={cards.length}
        onGraded={(result, retake) => {
          const { outcomes, missed } = testOutcomes(result);
          updateProgress((p) => {
            const percent = result.total ? Math.round((result.correct / result.total) * 100) : 0;
            const best = retake ? p.testBest : Math.max(p.testBest ?? 0, percent);
            const withAttempt = addAttempt({ ...p, testBest: best }, { at: Date.now(), mode: 'test', correct: result.correct, total: result.total, missed });
            return recordOutcomes(withAttempt, outcomes, today());
          });
        }}
      />
    );
  }
  return (
    <Match
      cards={cards}
      best={progress.matchBest}
      onFinish={(tenths) => updateProgress((p) => ({ ...p, matchBest: p.matchBest === null ? tenths : Math.min(p.matchBest, tenths) }))}
    />
  );
}
