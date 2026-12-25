import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CardEdits, StudyCard } from '../core/facts';
import { ApiError, fetchCards, type StudySource } from './api';
import { reconcileProgressCards } from './progress';
import { quizSourcesFor } from './quizSources';
import { quizStore } from './quizzes';
import { readRecent } from './recent';
import { loadProgress, updateStoredProgress, type SetProgress } from './studyStore';

export type StudySetState = {
  setId: string | null;
  /** The notes plus the learner's card edits, sent with every study request. */
  source: StudySource | null;
  cards: StudyCard[] | null;
  cardsError: string | null;
  /** How many cards the notes produce when the 200-card cap trimmed them; absent or null when they fit. */
  totalCards?: number | null;
  progress: SetProgress;
  updateProgress: (change: (progress: SetProgress) => SetProgress) => void;
  /** Resolve this set's cards, waiting for the in-flight request if needed. */
  waitForCards: () => Promise<StudyCard[] | null>;
  /** Re-read progress written by another screen (review). */
  reload: () => void;
  /** Request the cards again; set only after a load that failed and may work on retry (#199). */
  retryCards?: () => void;
  /** A new cards request is in flight after a failed one. */
  cardsRetrying?: boolean;
};

/**
 * After a rejected cards request: record that the set's notes make no cards,
 * so nothing in it is due. Stars and review history stay, for notes that make
 * those cards again. Only for the notes and edits stored now, since another tab
 * may have changed the set after the request went out. False when nothing was
 * settled.
 */
export function settleCardless(setId: string, err: unknown, sent: { sourceMarkdown: string; edits: CardEdits }): boolean {
  if (!(err instanceof ApiError && err.status === 422 && err.code === 'NO_ELIGIBLE_CANDIDATES')) return false;
  if (readRecent()?.find((row) => row.id === setId)?.sourceMarkdown !== sent.sourceMarkdown) return false;
  if (JSON.stringify(loadProgress(setId).edits) !== JSON.stringify(sent.edits)) return false;
  updateStoredProgress(setId, (p) => (p.cardCount === 0 ? p : { ...p, cardCount: 0 }));
  return true;
}

/** A failure another try may fix: no answer, a server error, a timeout or rate limit. Not bad or oversize notes. */
const isTransient = (err: unknown) =>
  !(err instanceof ApiError) || err.status === undefined || err.status >= 500 || err.status === 408 || err.status === 429;

const hasEdits = (edits: CardEdits) => Boolean(edits.added?.length || edits.decoys?.length || edits.deleted?.length || Object.keys(edits.changed ?? {}).length);

/** The notice shown when saved card edits could not be applied; a clean load clears it (and only it). */
export const DROPPED_EDITS_NOTICE =
  "Some of your saved card edits couldn't be applied. The cards kept their original text, or a card you added is missing.";

/** The one line shown when the notes hold more cards than the cap kept; null when they fit. */
export function cardsTruncationNotice(shown: number, total: number | null | undefined): string | null {
  if (total === null || total === undefined || total <= shown) return null;
  return `Showing the first ${shown} of ${total} cards. Split the notes into smaller sets to study the rest.`;
}

/** Cards for the open notes (from the server) and this browser's progress on them. */
export function useStudySet(setId: string | null, sourceMarkdown: string | null, onCardsNotice?: (message: string | null) => void): StudySetState {
  const [cards, setCards] = useState<StudyCard[] | null>(null);
  const [cardsError, setCardsError] = useState<string | null>(null);
  const [totalCards, setTotalCards] = useState<number | null>(null);
  /** The last cards request failed in a way a retry may fix (#199). */
  const [cardsRetryable, setCardsRetryable] = useState(false);
  const [cardsAttempt, setCardsAttempt] = useState(0);
  const [cardsPending, setCardsPending] = useState(false);
  const cardsPendingRef = useRef(false);
  const [progress, setProgress] = useState<SetProgress>(() => loadProgress(setId ?? ''));
  const loadKey = `${setId ?? ''}\n${sourceMarkdown ?? ''}`;
  const [loadedFor, setLoadedFor] = useState(loadKey);
  if (loadedFor !== loadKey) {
    // A different set or edited notes: its progress and cards replace the old ones before anything renders.
    setLoadedFor(loadKey);
    setProgress(loadProgress(setId ?? ''));
    setCards(null);
    setCardsError(null);
    setTotalCards(null);
    setCardsRetryable(false);
    setCardsPending(false);
  }

  const cardsRef = useRef(cards);
  cardsRef.current = cards;
  const cardsErrorRef = useRef(cardsError);
  cardsErrorRef.current = cardsError;
  const cardsRequest = useRef<{ loadKey: string; promise: Promise<StudyCard[] | null> } | null>(null);

  const waitForCards = useCallback((): Promise<StudyCard[] | null> => {
    const request = cardsRequest.current;
    // After a failure, a retry in flight is the answer, not the empty list.
    if (cardsErrorRef.current !== null && cardsPendingRef.current && request?.loadKey === loadKey) return request.promise;
    if (cardsRef.current !== null || cardsErrorRef.current !== null) {
      return Promise.resolve(cardsRef.current);
    }
    return request?.loadKey === loadKey ? request.promise : Promise.resolve(null);
  }, [loadKey]);

  const editsKey = JSON.stringify(progress.edits);
  const quizzes = quizStore.useAll();
  // As text, so a quiz that only got a new score does not load the cards again.
  const quizKey = useMemo(
    () => (sourceMarkdown ? JSON.stringify(quizSourcesFor(quizzes, sourceMarkdown, JSON.parse(editsKey) as CardEdits)) : undefined),
    [quizzes, sourceMarkdown, editsKey]
  );
  const source = useMemo<StudySource | null>(() => {
    if (!sourceMarkdown) return null;
    const edits = JSON.parse(editsKey) as CardEdits;
    return {
      sourceMarkdown,
      ...(hasEdits(edits) ? { edits } : {}),
      ...(quizKey ? { quiz: JSON.parse(quizKey) as StudySource['quiz'] } : {})
    };
  }, [sourceMarkdown, editsKey, quizKey]);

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
    cardsPendingRef.current = true;
    setCardsPending(true);
    const request = fetchCards(source, controller.signal)
      .then(({ cards: next, droppedEdits, totalCards: fetchedTotal }) => {
        if (droppedEdits && (droppedEdits.changed > 0 || droppedEdits.added > 0)) {
          onCardsNotice?.(DROPPED_EDITS_NOTICE);
        } else {
          // A clean load clears the warning, so fixing the edit does not leave
          // a false alert on screen with no way to dismiss it.
          onCardsNotice?.(null);
        }
        if (controller.signal.aborted) return null;
        cardsPendingRef.current = false;
        setCardsPending(false);
        setCards(next);
        setTotalCards(fetchedTotal ?? null);
        setCardsError(null);
        setCardsRetryable(false);
        updateProgress((p) => reconcileProgressCards(p, next));
        return next;
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return null;
        cardsPendingRef.current = false;
        setCardsPending(false);
        setCards([]);
        setTotalCards(null);
        // Any other rejection is not a card list, so durable progress stays.
        if (settleCardless(setId, err, { sourceMarkdown: source.sourceMarkdown, edits: JSON.parse(editsKey) as CardEdits })) reload();
        setCardsRetryable(isTransient(err));
        setCardsError(
          err instanceof ApiError && err.status === 422 && err.code === 'NO_ELIGIBLE_CANDIDATES'
            ? 'No cards could be made from these notes. Cards come from definitions ("X means Y", "X: Y", tables) and bold key terms. You can also add cards yourself or import them.'
            : err instanceof ApiError
              ? err.message
              : 'Could not load cards. Please try again.'
        );
        return null;
      });
    cardsRequest.current = { loadKey, promise: request };
    return () => {
      controller.abort();
      if (cardsRequest.current?.promise === request) cardsRequest.current = null;
    };
  }, [source, setId, loadKey, editsKey, updateProgress, reload, cardsAttempt]);

  const retry = useCallback(() => setCardsAttempt((n) => n + 1), []);
  const retryCards = cardsError !== null && cardsRetryable ? retry : undefined;
  const cardsRetrying = cardsError !== null && cardsPending;

  return { setId, source, cards, cardsError, totalCards, progress, updateProgress, waitForCards, reload, retryCards, cardsRetrying };
}
