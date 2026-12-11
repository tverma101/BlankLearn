import { useCallback, useEffect, useRef, useState } from 'react';
import type { StudyCard } from '../../core/facts';
import { isDue, scheduleReview, type ReviewItem } from '../../core/review';
import { ApiError, checkLearnAnswer, fetchCards, type StudySource } from '../api';
import { dueCount, formatDay, today } from '../progress';
import { addAttempt, loadProgress, updateStoredProgress } from '../studyStore';
import Md from './Md';
import EmptyState from './EmptyState';
import { EXPLAIN_MISSES, missContext, missesContext, WHY_WRONG, type OnAsk } from '../ai/ask';

export type ReviewSet = { id: string; title: string; sourceMarkdown: string };
type Item = { setId: string; title: string; source: StudySource; card: StudyCard; review: ReviewItem };
type Check = { correct: boolean; close: boolean; expected: string; context: string; response: string; before: ReviewItem; overridden?: boolean };

/** Most cards in one sitting; the rest stay due. */
export const MAX_REVIEW = 30;

/** Due cards from the sets that loaded, and the ids of sets whose cards request failed. */
type Loaded = { items: Item[]; failed: string[] };

/**
 * Load every due card across the given sets, oldest due first. A set whose
 * cards request fails is reported, not dropped: its cards stay due and a retry
 * can load them (#198).
 */
async function loadDue(sets: readonly ReviewSet[], day: number, signal: AbortSignal): Promise<Loaded> {
  const items: Item[] = [];
  const failed: string[] = [];
  for (const set of sets) {
    const progress = loadProgress(set.id);
    if (dueCount(progress, day) === 0) continue;
    const edits = progress.edits;
    const source: StudySource = edits.added?.length || edits.deleted?.length || Object.keys(edits.changed ?? {}).length ? { sourceMarkdown: set.sourceMarkdown, edits } : { sourceMarkdown: set.sourceMarkdown };
    try {
      const { cards } = await fetchCards(source, signal);
      for (const card of cards) {
        const review = progress.review[card.id];
        if (review && isDue(review, day)) items.push({ setId: set.id, title: set.title, source, card, review });
      }
    } catch (err) {
      if (signal.aborted) throw err;
      // A set whose notes no longer make cards is skipped; any other failure can be retried.
      if (!(err instanceof ApiError && err.status === 422)) failed.push(set.id);
    }
  }
  return { items: interleave(items), failed };
}

/**
 * Oldest due first, lowest box next, and among cards due alike the sets take
 * turns, so a sitting mixes topics (interleaving) instead of running one set
 * after another. Deterministic: ties keep each set's card order.
 */
export function interleave<T extends { setId: string; review: Pick<ReviewItem, 'due' | 'box'> }>(items: readonly T[]): T[] {
  const sorted = [...items].sort((a, b) => a.review.due - b.review.due || a.review.box - b.review.box);
  const turn = new Map<string, number>();
  let group = '';
  const ranked = sorted.map((item, i) => {
    const key = `${item.review.due}:${item.review.box}`;
    if (key !== group) {
      group = key;
      turn.clear();
    }
    const n = turn.get(item.setId) ?? 0;
    turn.set(item.setId, n + 1);
    return { item, key, n, i };
  });
  return ranked.sort((a, b) => (a.key === b.key ? a.n - b.n || a.i - b.i : a.i - b.i)).map((r) => r.item);
}

/** Earliest future review across the sets, or null when nothing has been studied. */
function nextDueDay(sets: readonly ReviewSet[]): number | null {
  let next: number | null = null;
  for (const set of sets) {
    const progress = loadProgress(set.id);
    const gone = new Set(progress.edits.deleted ?? []);
    for (const [id, item] of Object.entries(progress.review)) {
      if (!gone.has(id) && (next === null || item.due < next)) next = item.due;
    }
  }
  return next;
}

type Props = {
  sets: readonly ReviewSet[];
  onExit: () => void;
  /** Names where onExit goes, e.g. "Back to library". */
  exitLabel?: string;
  onOpenSet: (set: ReviewSet) => void;
  /** Ask the learner's AI about a miss; absent when no AI is connected. */
  onAsk?: OnAsk;
};

/** PRD-3: written recall of every due card across all sets. Answers are checked on the server. */
export default function Review({ sets, onExit, exitLabel = 'Back', onOpenSet, onAsk }: Props) {
  // No frozen "today" state: a sitting that crosses midnight schedules
  // each answer against the day it was answered on.
  const [queue, setQueue] = useState<Item[] | null>(null);
  const [index, setIndex] = useState(0);
  const [typed, setTyped] = useState('');
  const [check, setCheck] = useState<Check | null>(null);
  const [results, setResults] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);
  /** Sets whose cards failed to load. */
  const [failed, setFailed] = useState<string[]>([]);
  const [retrying, setRetrying] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const continueRef = useRef<HTMLButtonElement>(null);
  const setsRef = useRef(sets);
  setsRef.current = sets;
  /** How many of the queue's cards have been saved as an attempt. */
  const reported = useRef(0);
  /** The retry in flight, dropped when the sitting reloads. */
  const retryRef = useRef<AbortController | null>(null);
  /** Set when a retry clears the notice, whose button held focus. */
  const refocus = useRef(false);
  const doneActionsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    setQueue(null);
    setIndex(0);
    setResults({});
    setCheck(null);
    setTyped('');
    setFailed([]);
    reported.current = 0;
    loadDue(setsRef.current, today(), controller.signal)
      .then(({ items, failed: missing }) => {
        if (controller.signal.aborted) return;
        setFailed(missing);
        setQueue(items.slice(0, MAX_REVIEW));
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setFailed(setsRef.current.map((s) => s.id));
        setQueue([]);
      });
    return () => {
      controller.abort();
      retryRef.current?.abort();
    };
  }, [round]);

  /** Load the sets that failed again and add their due cards to this sitting. */
  const retryFailed = async () => {
    if (retryRef.current) return;
    const targets = setsRef.current.filter((s) => failed.includes(s.id));
    const controller = new AbortController();
    retryRef.current = controller;
    setRetrying(true);
    try {
      const { items, failed: missing } = await loadDue(targets, today(), controller.signal);
      if (controller.signal.aborted) return;
      setQueue((q) => {
        const have = new Set((q ?? []).map((it) => `${it.setId}:${it.card.id}`));
        const fresh = items.filter((it) => !have.has(`${it.setId}:${it.card.id}`));
        return [...(q ?? []), ...fresh].slice(0, Math.max(q?.length ?? 0, MAX_REVIEW));
      });
      setFailed(missing);
      refocus.current = missing.length === 0;
    } catch {
      // Aborted: the sitting reloaded, which loads every set again.
    } finally {
      if (retryRef.current === controller) retryRef.current = null;
      setRetrying(false);
    }
  };

  const item = queue?.[index];
  useEffect(() => {
    if (check) continueRef.current?.focus();
    else if (item) inputRef.current?.focus();
  }, [check, item]);

  // The Retry button is gone once its sets load: put focus back in the sitting.
  useEffect(() => {
    if (!refocus.current || retrying) return;
    refocus.current = false;
    const target = check ? continueRef.current : item ? inputRef.current : doneActionsRef.current?.querySelector('button');
    target?.focus();
  });

  const answer = async (response: string, override = false) => {
    if (!item || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await checkLearnAnswer({ ...item.source, mastery: {}, cardId: item.card.id, type: 'written', response, override });
      // "I was right" replaces the miss rather than adding to it.
      const before = override && check ? check.before : (loadProgress(item.setId).review[item.card.id] ?? item.review);
      updateStoredProgress(item.setId, (p) => ({
        ...p,
        review: { ...p.review, [item.card.id]: scheduleReview(before, result.correct ? 'correct' : 'missed', today()) }
      }));
      setResults((r) => ({ ...r, [`${item.setId}:${item.card.id}`]: result.correct }));
      setCheck({ correct: result.correct, close: result.close, expected: result.expected, context: result.context, response, before, overridden: override });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not check that answer. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const advance = () => {
    setCheck(null);
    setTyped('');
    setIndex((i) => i + 1);
  };

  const finished = queue !== null && queue.length > 0 && index >= queue.length;
  useEffect(() => {
    if (!finished || !queue || reported.current >= queue.length) return;
    // Cards added by a retry after the sitting ended are reported on their own.
    const unreported = queue.slice(reported.current);
    reported.current = queue.length;
    const bySet = new Map<string, Item[]>();
    for (const it of unreported) bySet.set(it.setId, [...(bySet.get(it.setId) ?? []), it]);
    for (const [setId, items] of bySet) {
      const missed = items.filter((it) => !results[`${it.setId}:${it.card.id}`]).map((it) => it.card.id);
      updateStoredProgress(setId, (p) => addAttempt(p, { at: Date.now(), mode: 'review', correct: items.length - missed.length, total: items.length, missed }));
    }
  }, [finished, queue, results]);

  const stillDue = useCallback(() => sets.reduce((n, s) => n + dueCount(loadProgress(s.id), today()), 0), [sets]);

  if (queue === null) {
    return (
      <section className="card sheet is-loading" aria-busy="true" aria-label="Loading review">
        <div className="skeleton skeleton-title" />
        <div className="skeleton" />
      </section>
    );
  }

  const partial = failed.length > 0 && (
    <p className="notice" role="alert">
      <span>Some sets couldn't load.</span>
      <button type="button" className="btn btn-link" onClick={() => void retryFailed()} aria-disabled={retrying}>
        {retrying ? 'Retrying…' : 'Retry'}
      </button>
    </p>
  );

  if (queue.length === 0 && failed.length > 0) {
    return (
      <section className="review-empty">
        <div role="alert">
          <EmptyState
            icon="review"
            title="Couldn't load your review cards."
            actions={
              <>
                <button type="button" className="btn btn-primary" autoFocus onClick={() => setRound((r) => r + 1)}>
                  Retry
                </button>
                <button type="button" className="btn btn-outline" onClick={onExit}>
                  {exitLabel}
                </button>
              </>
            }
          >
            Your due cards are still saved. Check your connection and try again.
          </EmptyState>
        </div>
      </section>
    );
  }

  if (queue.length === 0) {
    const next = nextDueDay(sets);
    return (
      <section className="review-empty" role="status">
        <EmptyState
          icon="check"
          title="Nothing due today."
          actions={
            <button type="button" className="btn btn-outline" onClick={onExit}>
              {exitLabel}
            </button>
          }
        >
          {next === null
            ? 'Cards you study in flashcards, learn, tests or notes come back here on a schedule: tomorrow after a miss, then 2, 4, 8 and 16 days apart as you keep getting them right.'
            : `Next review ${formatDay(next, today())}.`}
        </EmptyState>
      </section>
    );
  }

  if (finished) {
    const right = queue.filter((it) => results[`${it.setId}:${it.card.id}`]).length;
    const missed = queue.filter((it) => !results[`${it.setId}:${it.card.id}`]);
    const more = stillDue();
    return (
      <section className="card sheet review-done" role="status" aria-label="Review result">
        {partial}
        <h3 className="card-title">
          Review done: {right} of {queue.length} right.
        </h3>
        <p className="meta">Right answers come back later; missed ones come back tomorrow.</p>
        {missed.length > 0 && (
          <ul className="lead-list">
            {missed.map((it) => (
              <li key={`${it.setId}:${it.card.id}`} className="lead card-row is-plain">
                <span className="lead-title">
                  <Md>{it.card.term}</Md>
                </span>
                <span className="card-def">
                  <Md>{it.card.definition}</Md>
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="card-foot">
          <div className="btn-row" ref={doneActionsRef}>
            {more > 0 && (
              <button type="button" className="btn btn-primary" onClick={() => setRound((r) => r + 1)}>
                Review {more} more
              </button>
            )}
            <button type="button" className={`btn ${more > 0 ? 'btn-link' : 'btn-primary'}`} autoFocus={more === 0} onClick={onExit}>
              Done
            </button>
            {onAsk && missed.length > 0 && (
              <button type="button" className="btn btn-link" onClick={() => onAsk(EXPLAIN_MISSES, missesContext(missed.map((it) => it.card)))}>
                Ask AI about these
              </button>
            )}
          </div>
        </div>
      </section>
    );
  }

  const current = item as Item;
  const pct = (index / queue.length) * 100;
  return (
    <section className="learn review" aria-label="Review">
      {partial}
      <div className="meter" role="progressbar" aria-label="Review progress" aria-valuemin={0} aria-valuemax={queue.length} aria-valuenow={index}>
        <div className="meter-fill" style={{ width: `${pct}%` }} />
      </div>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      <div className="learn-q">
        <p className="meta learn-step">
          {index + 1} / {queue.length} · Type the term ·{' '}
          <button type="button" className="btn btn-link review-set" onClick={() => onOpenSet(sets.find((s) => s.id === current.setId) as ReviewSet)}>
            {current.title}
          </button>
        </p>
        <p className="learn-prompt" id="review-prompt">
          <Md>{current.card.definition}</Md>
        </p>
        <form
          className="learn-written"
          onSubmit={(e) => {
            e.preventDefault();
            if (!check) void answer(typed);
          }}
        >
          <input
            ref={inputRef}
            className={`blank-input learn-input${check ? (check.correct ? ' is-correct' : ' is-incorrect') : ''}`}
            aria-labelledby="review-prompt"
            value={typed}
            readOnly={Boolean(check)}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setTyped(e.target.value)}
          />
          {!check && (
            <>
              <button type="submit" className="btn btn-primary" disabled={busy || !typed.trim()}>
                Answer
              </button>
              <button type="button" className="btn btn-link" onClick={() => void answer('')} disabled={busy}>
                Don't know
              </button>
            </>
          )}
        </form>

        {check && (
          <div className={`learn-feedback ${check.correct ? 'is-ok' : 'is-bad'}`} role="status">
            <div>
              {check.correct ? (
                <p>
                  <strong>{check.overridden ? 'Marked right.' : check.close ? 'Right, with a typo.' : 'Right.'}</strong>
                  {check.close && (
                    <>
                      {' '}
                      The answer is{' '}
                      <strong>
                        <Md>{check.expected}</Md>
                      </strong>
                      .
                    </>
                  )}
                </p>
              ) : (
                <p>
                  <strong>
                    <Md>{check.expected}</Md>
                  </strong>{' '}
                  was the answer.
                </p>
              )}
              {!check.correct && check.context && (
                <p className="learn-context">
                  “<Md>{check.context}</Md>”
                </p>
              )}
            </div>
            <span className="learn-actions">
              {!check.correct && check.response.trim() !== '' && (
                <button type="button" className="btn btn-link" onClick={() => void answer(check.response, true)} disabled={busy}>
                  I was right
                </button>
              )}
              {!check.correct && onAsk && (
                <button
                  type="button"
                  className="btn btn-link"
                  onClick={() =>
                    onAsk(WHY_WRONG, missContext({ prompt: current.card.definition, response: check.response, expected: check.expected, context: check.context }))
                  }
                >
                  Why was I wrong?
                </button>
              )}
              <button ref={continueRef} type="button" className="btn btn-primary" onClick={advance}>
                Continue ↵
              </button>
            </span>
          </div>
        )}
      </div>
    </section>
  );
}
