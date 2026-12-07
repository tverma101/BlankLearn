import { useCallback, useEffect, useState } from 'react';
import type { StudyCard } from '../../core/facts';
import { ApiError, fetchCards } from '../api';
import { recentIdFor } from '../recent';
import { loadProgress, saveProgress, type SetProgress } from '../studyStore';
import Flashcards from './Flashcards';
import Learn from './Learn';
import Match from './Match';
import PracticeTest from './PracticeTest';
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
  cards: StudyCard[] | null;
  cardsError: string | null;
  progress: SetProgress;
  updateProgress: (change: (progress: SetProgress) => SetProgress) => void;
};

/** Cards for the open notes (from the server) and this browser's progress on them. */
export function useStudySet(sourceMarkdown: string | null): StudySetState {
  const setId = sourceMarkdown ? recentIdFor(sourceMarkdown) : null;
  const [cards, setCards] = useState<StudyCard[] | null>(null);
  const [cardsError, setCardsError] = useState<string | null>(null);
  const [progress, setProgress] = useState<SetProgress>(() => loadProgress(setId ?? ''));

  const updateProgress = useCallback(
    (change: (progress: SetProgress) => SetProgress) => {
      setProgress((prev) => {
        const next = change(prev);
        if (setId) saveProgress(setId, next);
        return next;
      });
    },
    [setId]
  );

  useEffect(() => {
    setCards(null);
    setCardsError(null);
    if (!sourceMarkdown || !setId) return;
    setProgress(loadProgress(setId));
    const controller = new AbortController();
    fetchCards(sourceMarkdown, controller.signal)
      .then(({ cards: next }) => {
        if (controller.signal.aborted) return;
        setCards(next);
        // Forget sorting and mastery for cards that no longer exist in these notes.
        const ids = new Set(next.map((c) => c.id));
        const keep = (list: string[]) => list.filter((id) => ids.has(id));
        updateProgressFor(setId, (p) => ({
          ...p,
          cardCount: next.length,
          starred: keep(p.starred),
          known: keep(p.known),
          learning: keep(p.learning),
          mastery: Object.fromEntries(Object.entries(p.mastery).filter(([id]) => ids.has(id)))
        }));
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setCards([]);
        setCardsError(
          err instanceof ApiError && err.status === 422
            ? 'No cards could be made from these notes. Cards come from definitions ("X means Y", "X: Y", tables) and bold key terms.'
            : err instanceof ApiError
              ? err.message
              : 'Could not load cards. Please try again.'
        );
      });
    return () => controller.abort();

    function updateProgressFor(id: string, change: (p: SetProgress) => SetProgress) {
      setProgress((prev) => {
        const next = change(prev);
        saveProgress(id, next);
        return next;
      });
    }
  }, [sourceMarkdown, setId]);

  return { setId, cards, cardsError, progress, updateProgress };
}

const toggle = (list: readonly string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

type ModeProps = { mode: Exclude<Mode, 'notes'>; sourceMarkdown: string; study: StudySetState };

/** The study screen for one non-notes mode. */
export function StudyMode({ mode, sourceMarkdown, study }: ModeProps) {
  const { cards, cardsError, progress, updateProgress } = study;
  const toggleStar = useCallback((id: string) => updateProgress((p) => ({ ...p, starred: toggle(p.starred, id) })), [updateProgress]);

  if (cards === null) {
    return (
      <section className="card sheet is-loading" aria-busy="true" aria-label="Loading cards">
        <div className="skeleton skeleton-title" />
        <div className="skeleton" />
        <div className="skeleton short" />
      </section>
    );
  }
  if (cardsError || cards.length === 0) {
    return (
      <section className="card sheet no-blanks" role="status">
        <h3 className="card-title">No cards yet</h3>
        <p>{cardsError ?? 'No cards could be made from these notes.'}</p>
      </section>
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
            updateProgress((p) => ({
              ...p,
              known: pile === 'known' ? [...p.known.filter((x) => x !== id), id] : p.known.filter((x) => x !== id),
              learning: pile === 'learning' ? [...p.learning.filter((x) => x !== id), id] : p.learning.filter((x) => x !== id)
            }))
          }
          onRestart={(keepKnown) => updateProgress((p) => ({ ...p, known: keepKnown, learning: [] }))}
        />
        <SetCards cards={cards} starred={progress.starred} onToggleStar={toggleStar} />
      </>
    );
  }
  if (mode === 'learn') {
    return (
      <Learn
        sourceMarkdown={sourceMarkdown}
        cards={cards}
        mastery={progress.mastery}
        onMastery={(mastery) => updateProgress((p) => ({ ...p, mastery }))}
      />
    );
  }
  if (mode === 'test') {
    return (
      <PracticeTest
        sourceMarkdown={sourceMarkdown}
        cardCount={cards.length}
        onScore={(percent) => updateProgress((p) => ({ ...p, testBest: Math.max(p.testBest ?? 0, percent) }))}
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
