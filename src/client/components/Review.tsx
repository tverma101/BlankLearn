import { useCallback, useEffect, useRef, useState } from 'react';
import { isStudyShortcutTarget } from '../studyKeys';
import type { StudyCard } from '../../core/facts';
import { recallsDefinition } from '../../core/card-text';
import { needsChoices } from '../../core/quiz-cards';
import { isDue, scheduleReview, type ReviewItem } from '../../core/review';
import { ApiError, checkLearnAnswer, fetchCards, type StudySource } from '../api';
import { activeReviewItems, dueCount, formatDay, quizzesDueCount, reconcileProgressCards, today } from '../progress';
import { dueQuizQuestions, nextQuizDueDay, quizStore, recordQuizOutcomes, type Quiz, type QuizQuestion } from '../quizzes';
import { permFor } from '../quizShuffle';
import { quizSourcesFor } from '../quizSources';
import { addAttempt, loadProgress, updateStoredProgress } from '../studyStore';
import Md from './Md';
import RichText from './RichText';
import EmptyState from './EmptyState';
import { EXPLAIN_MISSES, missContext, missesContext, WHY_WRONG, type AskContext, type OnAsk } from '../ai/ask';
import '../styles/quiz.css';

export type ReviewSet = { id: string; title: string; sourceMarkdown: string };
type CardItem = { kind: 'card'; setId: string; title: string; source: StudySource; card: StudyCard; review: ReviewItem };
/** A due missed quiz question (#281). `setId` is its interleave group, one per quiz. */
type QuizItem = { kind: 'quiz'; setId: string; quizId: string; title: string; questionIndex: number; question: QuizQuestion; review: ReviewItem };
type Item = CardItem | QuizItem;

const itemKey = (item: Item): string => (item.kind === 'card' ? `card:${item.setId}:${item.card.id}` : `quiz:${item.quizId}:${item.questionIndex}`);

/** Quiz prop snapshots go stale once an answer is scheduled; the store's copy wins when the quiz is stored. */
const freshQuizzes = (quizzes: readonly Quiz[]): Quiz[] => quizzes.map((q) => quizStore.get(q.id) ?? q);
const LETTERS = 'ABCDEF';
type Check = { correct: boolean; close: boolean; expected: string; context: string; response: string; before: ReviewItem; overridden?: boolean; choice?: number };

/** Most cards in one sitting; the rest stay due. */
export const MAX_REVIEW = 30;

/** Due cards from the sets that loaded, and the ids of sets whose cards request failed. */
type Loaded = { items: Item[]; failed: string[] };

/**
 * Load every due card across the given sets, oldest due first. A set whose
 * cards request fails is reported, not dropped: its cards stay due and a retry
 * can load them (#198). Due missed quiz questions (#281) need no request —
 * the learner's own quiz already holds them — and are mixed in here.
 */
async function loadDue(sets: readonly ReviewSet[], quizzes: readonly Quiz[], day: number, signal: AbortSignal): Promise<Loaded> {
  const items: Item[] = [];
  const failed: string[] = [];
  for (const set of sets) {
    const progress = loadProgress(set.id);
    if (dueCount(progress, day) === 0) continue;
    const edits = progress.edits;
    const quiz = quizSourcesFor(quizzes, set.sourceMarkdown, edits);
    const source: StudySource = {
      sourceMarkdown: set.sourceMarkdown,
      ...(edits.added?.length || edits.deleted?.length || Object.keys(edits.changed ?? {}).length ? { edits } : {}),
      ...(quiz ? { quiz } : {})
    };
    try {
      const { cards } = await fetchCards(source, signal);
      // Migrate pre-fix stale added-card rows once the real card list is known.
      // The reconciled copy is what this load uses, so a phantom row cannot
      // survive into the next due count after Review shows nothing.
      const reconciled = signal.aborted ? progress : updateStoredProgress(set.id, (p) => reconcileProgressCards(p, cards));
      for (const card of cards) {
        const review = reconciled.review[card.id];
        if (review && isDue(review, day)) items.push({ kind: 'card', setId: set.id, title: set.title, source, card, review });
      }
    } catch (err) {
      if (signal.aborted) throw err;
      // A set whose notes no longer make cards is skipped; any other failure can be retried.
      if (err instanceof ApiError && err.status === 422) {
        // The notes no longer make any cards, so their review rows are orphans: retire them, as a successful load does.
        if (!signal?.aborted) updateStoredProgress(set.id, (p) => reconcileProgressCards(p, []));
      } else failed.push(set.id);
    }
  }
  for (const due of dueQuizQuestions(freshQuizzes(quizzes), day)) {
    items.push({
      kind: 'quiz',
      setId: `quiz:${due.quiz.id}`,
      quizId: due.quiz.id,
      title: due.quiz.title,
      questionIndex: due.questionIndex,
      question: due.question,
      review: due.review
    });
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

/** Earliest future review across the sets and quizzes, or null when nothing has been studied. */
function nextDueDay(sets: readonly ReviewSet[], quizzes: readonly Quiz[], day: number): number | null {
  let next: number | null = null;
  for (const set of sets) {
    const progress = loadProgress(set.id);
    for (const [, item] of activeReviewItems(progress)) {
      if (item.due > day && (next === null || item.due < next)) next = item.due;
    }
  }
  const quizNext = nextQuizDueDay(quizzes);
  if (quizNext !== null && quizNext > day && (next === null || quizNext < next)) next = quizNext;
  return next;
}

/** Ask-AI context for a sitting's misses: cards as before, quiz questions with their right answers (#281). */
function reviewMissesContext(missed: readonly Item[]): AskContext {
  const cards = missed.filter((it): it is CardItem => it.kind === 'card');
  const quizMisses = missed.filter((it): it is QuizItem => it.kind === 'quiz');
  if (!quizMisses.length) return missesContext(cards.map((it) => it.card));
  const lines = cards.length ? missesContext(cards.map((it) => it.card)).text.split('\n') : [];
  for (const it of quizMisses) lines.push(`- ${it.question.prompt} — right answer: ${it.question.choices[it.question.answer]}`);
  return { label: `${missed.length} missed ${missed.length === 1 ? 'item' : 'items'}`, text: lines.join('\n') };
}

type Props = {
  sets: readonly ReviewSet[];
  /** Saved quizzes whose missed questions are due (#281); mixed into the same queue. */
  quizzes?: readonly Quiz[];
  onExit: () => void;
  /** Names where onExit goes, e.g. "Back to library". */
  exitLabel?: string;
  /** With nothing due: study the cards anyway, on the Study page. */
  onPractice?: () => void;
  onOpenSet: (set: ReviewSet) => void;
  /** Open the quiz a due question came from; without it the quiz title is plain text. */
  onOpenQuiz?: (quizId: string) => void;
  /** Ask the learner's AI about a miss; absent when no AI is connected. */
  onAsk?: OnAsk;
};

/**
 * PRD-3: written recall of every due card across all sets, with due missed
 * quiz questions (#281) mixed in. Card answers are checked on the server;
 * a quiz question is checked here, because the learner's own quiz already
 * holds its choices and answer in this browser.
 */
export default function Review({ sets, quizzes = [], onExit, exitLabel = 'Back', onPractice, onOpenSet, onOpenQuiz, onAsk }: Props) {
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
  const quizPromptRef = useRef<HTMLParagraphElement>(null);
  const regionRef = useRef<HTMLElement>(null);
  /** One shuffle seed per sitting, so quiz choices are re-dealt each round but stable within it. */
  const quizSeed = useRef(0);
  const setsRef = useRef(sets);
  setsRef.current = sets;
  const quizzesRef = useRef(quizzes);
  quizzesRef.current = quizzes;
  /** How many of the queue's cards have been saved as an attempt. */
  const reported = useRef(0);
  /** The retry in flight, dropped when the sitting reloads. */
  const retryRef = useRef<AbortController | null>(null);
  /** A pending answer belongs only to this sitting and must not write after exit. */
  const answerRef = useRef<AbortController | null>(null);
  /** Set when a retry clears the notice, whose button held focus. */
  const refocus = useRef(false);
  const doneActionsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    quizSeed.current = Math.floor(Math.random() * 1_000_000_000);
    setQueue(null);
    setIndex(0);
    setResults({});
    setCheck(null);
    setTyped('');
    setBusy(false);
    setError(null);
    setFailed([]);
    reported.current = 0;
    loadDue(setsRef.current, quizzesRef.current, today(), controller.signal)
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
      answerRef.current?.abort();
      answerRef.current = null;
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
      const { items, failed: missing } = await loadDue(targets, quizzesRef.current, today(), controller.signal);
      if (controller.signal.aborted) return;
      setQueue((q) => {
        const have = new Set((q ?? []).map((it) => itemKey(it)));
        const fresh = items.filter((it) => !have.has(itemKey(it)));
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
    else if (picking) quizPromptRef.current?.focus();
    else if (item) inputRef.current?.focus();
  }, [check, item]);

  // The Retry button is gone once its sets load: put focus back in the sitting.
  useEffect(() => {
    if (!refocus.current || retrying) return;
    refocus.current = false;
    const target = check ? continueRef.current : picking ? quizPromptRef.current : item ? inputRef.current : doneActionsRef.current?.querySelector('button');
    target?.focus();
  });

  const answer = async (response: string, override = false) => {
    if (!item || item.kind !== 'card' || busy || answerRef.current) return;
    const controller = new AbortController();
    answerRef.current = controller;
    setBusy(true);
    setError(null);
    try {
      const result = await checkLearnAnswer({ ...item.source, mastery: {}, cardId: item.card.id, type: picking ? 'choice' : 'written', response, override }, controller.signal);
      // A transport may still resolve after abort; never reschedule from the old sitting.
      if (controller.signal.aborted || answerRef.current !== controller) return;
      // "I was right" replaces the miss rather than adding to it.
      const before = override && check ? check.before : (loadProgress(item.setId).review[item.card.id] ?? item.review);
      updateStoredProgress(item.setId, (p) => ({
        ...p,
        review: { ...p.review, [item.card.id]: scheduleReview(before, result.correct ? 'correct' : 'missed', today()) }
      }));
      setResults((r) => ({ ...r, [itemKey(item)]: result.correct }));
      setCheck({ correct: result.correct, close: result.close, expected: result.expected, context: result.context, response, before, overridden: override });
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof ApiError ? err.message : 'Could not check that answer. Please try again.');
    } finally {
      if (answerRef.current === controller) {
        answerRef.current = null;
        setBusy(false);
      }
    }
  };

  /** What is picked from, not typed: a due quiz question, or a card made from one that means nothing without its choices. */
  const picking = item?.kind === 'quiz' ? item.question : item && needsChoices(item.card) ? item.card.quiz : undefined;
  /** Displayed position -> original choice index for the current question in this sitting. */
  const quizPerm = picking ? permFor(quizSeed.current, item?.kind === 'quiz' ? item.questionIndex : index, picking) : [];
  const pick = (displayPos: number) => {
    if (item?.kind === 'quiz') return answerQuiz(displayPos);
    const choice = picking?.choices[quizPerm[displayPos] ?? -1];
    if (choice !== undefined && !check) void answer(choice);
  };

  /** A due quiz question (#281): checked locally against the quiz's own answer, then scheduled like a card. */
  const answerQuiz = (displayPos: number) => {
    if (!item || item.kind !== 'quiz' || check) return;
    const choice = quizPerm[displayPos];
    if (choice === undefined) return;
    const right = choice === item.question.answer;
    recordQuizOutcomes(item.quizId, [{ question: item.questionIndex, correct: right }], today());
    setResults((r) => ({ ...r, [itemKey(item)]: right }));
    setCheck({
      correct: right,
      close: false,
      expected: item.question.choices[item.question.answer] as string,
      context: '',
      response: item.question.choices[choice] ?? '',
      before: item.review,
      choice
    });
  };

  /** "I was right" replaces the miss rather than adding to it, exactly as for typed card answers. */
  const overrideQuiz = () => {
    if (!item || item.kind !== 'quiz' || !check || check.correct) return;
    const before = check.before;
    quizStore.change(item.quizId, (quiz) => {
      if (!quiz.questions[item.questionIndex]) return quiz;
      return {
        ...quiz,
        review: { ...(quiz.review ?? {}), [String(item.questionIndex)]: scheduleReview(before, 'correct', today()) },
        updatedAt: Date.now()
      };
    });
    setResults((r) => ({ ...r, [itemKey(item)]: true }));
    setCheck({ ...check, correct: true, overridden: true });
  };

  const advance = () => {
    if (answerRef.current) return;
    setCheck(null);
    setTyped('');
    setIndex((i) => i + 1);
  };

  // Quiz choices answer with 1-6 or A-F, Enter continues — the same keys as QuizPage.
  useEffect(() => {
    if (!item || !picking) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (!isStudyShortcutTarget(event.target, regionRef.current)) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
      if (event.key === 'Enter') {
        if (tag === 'BUTTON' || !check) return;
        event.preventDefault();
        advance();
        return;
      }
      if (check) return;
      const key = event.key.toLowerCase();
      let at = -1;
      if (/^[1-6]$/.test(key)) at = Number(key) - 1;
      else if (/^[a-f]$/.test(key)) at = key.charCodeAt(0) - 97;
      if (at >= 0 && at < picking.choices.length) {
        event.preventDefault();
        pick(at);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const finished = queue !== null && queue.length > 0 && index >= queue.length;
  useEffect(() => {
    if (!finished || !queue || reported.current >= queue.length) return;
    // Cards added by a retry after the sitting ended are reported on their own.
    const unreported = queue.slice(reported.current);
    reported.current = queue.length;
    // Attempts hold card ids only; quiz questions were already scheduled on their answer.
    const bySet = new Map<string, CardItem[]>();
    for (const it of unreported) if (it.kind === 'card') bySet.set(it.setId, [...(bySet.get(it.setId) ?? []), it]);
    for (const [setId, items] of bySet) {
      const missed = items.filter((it) => !results[itemKey(it)]).map((it) => it.card.id);
      updateStoredProgress(setId, (p) => addAttempt(p, { at: Date.now(), mode: 'review', correct: items.length - missed.length, total: items.length, missed }));
    }
  }, [finished, queue, results]);

  const stillDue = useCallback(
    () => sets.reduce((n, s) => n + dueCount(loadProgress(s.id), today()), 0) + quizzesDueCount(freshQuizzes(quizzesRef.current), today()),
    [sets]
  );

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
    const next = nextDueDay(sets, freshQuizzes(quizzes), today());
    return (
      <section className="review-empty" role="status">
        <EmptyState
          icon="check"
          title={next === null ? 'Nothing to review yet.' : 'All caught up.'}
          actions={
            <>
              {onPractice && (
                <button type="button" className="btn btn-primary" onClick={onPractice}>
                  {next === null ? 'Start studying' : 'Practise anyway'}
                </button>
              )}
              <button type="button" className="btn btn-outline" onClick={onExit}>
                {exitLabel}
              </button>
            </>
          }
        >
          {next === null
            ? 'Review brings back cards you have studied, on a schedule: tomorrow after a miss, then 2, 4, 8 and 16 days apart as you keep getting them right. Study a set first and its cards show up here.'
            : `Nothing is due today. Your next review is ${formatDay(next, today())}.`}
        </EmptyState>
      </section>
    );
  }

  if (finished) {
    const right = queue.filter((it) => results[itemKey(it)]).length;
    const missed = queue.filter((it) => !results[itemKey(it)]);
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
            {missed.map((it) =>
              it.kind === 'card' ? (
                <li key={itemKey(it)} className="lead card-row is-plain">
                  <span className="lead-title">
                    <Md>{it.card.term}</Md>
                  </span>
                  <span className="card-def">
                    <Md>{it.card.definition}</Md>
                  </span>
                </li>
              ) : (
                <li key={itemKey(it)} className="lead card-row is-plain">
                  <span className="lead-title">
                    <RichText inline>{it.question.prompt}</RichText>
                  </span>
                  <span className="card-def">
                    Right answer: <RichText inline>{it.question.choices[it.question.answer] as string}</RichText>
                  </span>
                </li>
              )
            )}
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
              <button type="button" className="btn btn-link" onClick={() => onAsk(EXPLAIN_MISSES, reviewMissesContext(missed))}>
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
  const choices = picking && (
    <>
      <ol className="quiz-choices">
        {quizPerm.map((choiceIndex, displayPos) => {
          const choice = picking.choices[choiceIndex] as string;
          const isRight = choiceIndex === picking.answer;
          const isPicked = check !== null && (check.choice ?? picking.choices.indexOf(check.response)) === choiceIndex;
          return (
            <li key={choiceIndex}>
              <button
                type="button"
                className={`quiz-choice${check && isRight ? ' is-right' : ''}${check && isPicked && !isRight ? ' is-wrong' : ''}`}
                disabled={check !== null || busy}
                onClick={() => pick(displayPos)}
              >
                <span className="quiz-choice-key" aria-hidden="true">
                  {LETTERS[displayPos]}
                </span>
                <span className="quiz-choice-text">
                  <RichText inline>{choice}</RichText>
                </span>
                {check && isRight && (
                  <span className="quiz-choice-mark" aria-hidden="true">
                    ✓
                  </span>
                )}
                {check && isPicked && !isRight && (
                  <span className="quiz-choice-mark" aria-hidden="true">
                    ×
                  </span>
                )}
                <span className="sr-only">
                  {check && isRight ? 'Right answer. ' : ''}
                  {check && isPicked && !isRight ? 'Your answer, not right. ' : ''}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      <p className="meta quiz-keys">
        <kbd>1</kbd>–<kbd>6</kbd> or <kbd>A</kbd>–<kbd>F</kbd> to answer · <kbd>Enter</kbd> next
      </p>
    </>
  );
  return (
    <section className="learn review" aria-label="Review" ref={regionRef}>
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
        {current.kind === 'quiz' ? (
          <>
            <p className="meta learn-step">
              {index + 1} / {queue.length} · Choose the right answer ·{' '}
              {onOpenQuiz ? (
                <button type="button" className="btn btn-link review-set" onClick={() => onOpenQuiz(current.quizId)}>
                  {current.title}
                </button>
              ) : (
                current.title
              )}
            </p>
            <p className="learn-prompt" id="review-prompt" tabIndex={-1} ref={quizPromptRef}>
              <RichText inline>{current.question.prompt}</RichText>
            </p>
            {choices}
            {check && (
              <div className={`learn-feedback ${check.correct ? 'is-ok' : 'is-bad'}`} role="status">
                <div>
                  {check.correct ? (
                    <p>
                      <strong>{check.overridden ? 'Marked right.' : 'Right.'}</strong>
                      {current.question.why ? (
                        <>
                          {' '}
                          <RichText inline>{current.question.why}</RichText>
                        </>
                      ) : null}
                    </p>
                  ) : (
                    <p>
                      <strong>
                        <RichText inline>{check.expected}</RichText>
                      </strong>{' '}
                      was the right answer.
                      {current.question.why ? (
                        <>
                          {' '}
                          <RichText inline>{current.question.why}</RichText>
                        </>
                      ) : null}
                    </p>
                  )}
                </div>
                <span className="learn-actions">
                  {!check.correct && (
                    <button type="button" className="btn btn-link" onClick={overrideQuiz}>
                      I was right
                    </button>
                  )}
                  {!check.correct && onAsk && (
                    <button
                      type="button"
                      className="btn btn-link"
                      onClick={() => onAsk(WHY_WRONG, missContext({ prompt: current.question.prompt, response: check.response, expected: check.expected }))}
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
          </>
        ) : (
          <>
        <p className="meta learn-step">
          {index + 1} / {queue.length} · {picking ? 'Choose the right answer' : recallsDefinition(current.card) ? 'Type the answer' : 'Type the term'} ·{' '}
          <button type="button" className="btn btn-link review-set" onClick={() => onOpenSet(sets.find((s) => s.id === current.setId) as ReviewSet)}>
            {current.title}
          </button>
        </p>
        <p className="learn-prompt" id="review-prompt" tabIndex={picking ? -1 : undefined} ref={quizPromptRef}>
          <Md>{recallsDefinition(current.card) ? current.card.term : current.card.definition}</Md>
        </p>
        {choices || (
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
        )}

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
              {current.card.quiz?.why && (
                <p className="learn-context">
                  <Md>{current.card.quiz.why}</Md>
                </p>
              )}
              {!current.card.quiz && !check.correct && check.context && (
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
                    onAsk(WHY_WRONG, missContext({ prompt: recallsDefinition(current.card) ? current.card.term : current.card.definition, response: check.response, expected: check.expected, context: check.context }))
                  }
                >
                  Why was I wrong?
                </button>
              )}
              <button ref={continueRef} type="button" className="btn btn-primary" onClick={advance} disabled={busy}>
                Continue ↵
              </button>
            </span>
          </div>
        )}
          </>
        )}
      </div>
    </section>
  );
}
