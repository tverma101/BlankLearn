import { useCallback, useEffect, useRef, useState } from 'react';
import { isStudyShortcutTarget } from '../studyKeys';
import type { StudyCard } from '../../core/facts';
import type { LearnCheck, LearnQuestion, LearnState } from '../../core/study';
import type { ReviewItem, ReviewOutcome } from '../../core/review';
import { ApiError, checkLearnAnswer, fetchLearnRound, type StudySource } from '../api';
import Md from './Md';
import { missContext, WHY_WRONG, type OnAsk } from '../ai/ask';

type Mastery = LearnState['mastery'];
type Props = {
  source: StudySource;
  cards: readonly StudyCard[];
  mastery: Mastery;
  /** Spaced-review schedules, so an override can replace the first answer's record instead of stacking on it. */
  review?: Record<string, ReviewItem>;
  onMastery: (mastery: Mastery) => void;
  /** Each checked answer, for spaced review. Choice only proves recognition. */
  onAnswered?: (cardId: string, outcome: ReviewOutcome, before?: ReviewItem | null) => void;
  /** A finished round, for progress. */
  onRoundDone?: (round: { correct: number; total: number; missed: string[] }) => void;
  /** Ask the learner's AI why an answer was wrong; absent when no AI is connected. */
  onAsk?: OnAsk;
};

const LEVELS = ['new', 'recognised', 'recalled', 'mastered'] as const;

/** Kept under its old name for Learn's callers. */
export const isLearnShortcutTarget = isStudyShortcutTarget;

/** Learn: rounds of up to seven, choice until recognised, then written until mastered. */
export default function Learn({ source, cards, mastery, review, onMastery, onAnswered, onRoundDone, onAsk }: Props) {
  const [round, setRound] = useState<LearnQuestion[] | null>(null);
  const [index, setIndex] = useState(0);
  const [done, setDone] = useState(false);
  const [typed, setTyped] = useState('');
  const [check, setCheck] = useState<(LearnCheck & { before: Mastery; reviewBefore?: ReviewItem | null; response: string; overridden?: boolean }) | null>(null);
  const [missed, setMissed] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const roundRequest = useRef<AbortController | null>(null);
  const answerRequest = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const continueRef = useRef<HTMLButtonElement>(null);
  const promptRef = useRef<HTMLParagraphElement>(null);
  const regionRef = useRef<HTMLElement>(null);
  // Radiogroup roving tabindex: one option is the tab stop; arrows move
  // focus between options without answering (picking here grades at once).
  const [rove, setRove] = useState(0);
  const moveRadio = (event: React.KeyboardEvent<HTMLElement>) => {
    if (check || busy) return;
    const nextByKey: Record<string, number> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };
    const radios = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')];
    if (radios.length === 0) return;
    const at = radios.indexOf(document.activeElement as HTMLElement);
    let next: number | null = null;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = radios.length - 1;
    else if (at >= 0 && nextByKey[event.key]) next = (at + nextByKey[event.key] + radios.length) % radios.length;
    if (next === null) return;
    event.preventDefault();
    setRove(next);
    radios[next]?.focus();
  };
  const masteryRef = useRef(mastery);
  masteryRef.current = mastery;
  const reviewRef = useRef(review);
  reviewRef.current = review;

  const fail = (err: unknown) => setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');

  const nextRound = useCallback(async () => {
    roundRequest.current?.abort();
    const controller = new AbortController();
    roundRequest.current = controller;
    setBusy(true);
    setError(null);
    try {
      const next = await fetchLearnRound({ ...source, mastery: masteryRef.current, seed: String(Date.now()) }, controller.signal);
      if (controller.signal.aborted) return;
      setRound(next.questions);
      setDone(next.done);
      setIndex(0);
      setMissed([]);
      setCheck(null);
      setTyped('');
    } catch (err) {
      if (!controller.signal.aborted) fail(err);
    } finally {
      if (!controller.signal.aborted) {
        roundRequest.current = null;
        setBusy(false);
      }
    }
  }, [source]);

  useEffect(() => {
    void nextRound();
    return () => {
      roundRequest.current?.abort();
      answerRequest.current?.abort();
      answerRequest.current = null;
    };
  }, [nextRound]);

  const [retrying, setRetrying] = useState(false);
  const retried = useRef(false);
  const retry = async () => {
    if (busy) return;
    setRetrying(true);
    await nextRound();
    retried.current = true;
    setRetrying(false);
  };
  // The Retry button is gone once a round loads: keep focus in Learn so 1–4 still work.
  useEffect(() => {
    if (!retried.current || retrying) return;
    retried.current = false;
    if (round !== null) regionRef.current?.focus();
  }, [retrying, round]);

  const question = round?.[index];
  const prevCheckRef = useRef<typeof check>(null);
  useEffect(() => {
    const wasChecked = prevCheckRef.current !== null;
    prevCheckRef.current = check;
    if (check) continueRef.current?.focus();
    else if (question?.type === 'written') inputRef.current?.focus();
    // A choice question has no input to land on; without this, pressing
    // Continue (which then unmounts) strands focus on the page body. Only on
    // the answered-to-next transition: first load and Retry land on the panel
    // (App effect / the retry effect above), where 1-4 shortcuts work from.
    else if (question && wasChecked) promptRef.current?.focus({ preventScroll: false });
  }, [check, question]);

  // 1–4 pick a choice, unless the learner is typing elsewhere.
  useEffect(() => {
    if (question?.type !== 'choice' || check) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (!isLearnShortcutTarget(event.target, regionRef.current)) return;
      const option = question.options[Number(event.key) - 1];
      if (option) void answerRef.current(option);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [question, check]);

  const answer = async (response: string, override = false) => {
    if (!question || busy || answerRequest.current) return;
    const controller = new AbortController();
    answerRequest.current = controller;
    const before = override && check ? check.before : masteryRef.current;
    setBusy(true);
    setError(null);
    try {
      const result = await checkLearnAnswer({ ...source, mastery: before, cardId: question.cardId, type: question.type, response, override }, controller.signal);
      // Even if a transport ignores abort, a departed visit must not overwrite newer mastery or review.
      if (controller.signal.aborted || answerRequest.current !== controller) return;
      // Without a `review` prop there is no snapshot to replace from, so
      // `before` stays undefined and the caller records on top as before.
      const reviewBefore = !review ? undefined : override && check ? check.reviewBefore : (reviewRef.current?.[question.cardId] ?? null);
      onMastery(result.state.mastery);
      onAnswered?.(question.cardId, !result.correct ? 'missed' : question.type === 'choice' ? 'self-known' : 'correct', reviewBefore);
      setCheck({ ...result, before, reviewBefore, response, overridden: override });
      setMissed((m) => (result.correct ? m.filter((id) => id !== question.cardId) : [...m, question.cardId]));
    } catch (err) {
      if (!controller.signal.aborted) fail(err);
    } finally {
      if (answerRequest.current === controller) {
        answerRequest.current = null;
        setBusy(false);
      }
    }
  };

  const answerRef = useRef(answer);
  answerRef.current = answer;

  const advance = () => {
    if (busy) return;
    setCheck(null);
    setTyped('');
    setIndex((i) => i + 1);
  };

  const finished = round !== null && !done && round.length > 0 && index >= round.length;
  const reported = useRef<LearnQuestion[] | null>(null);
  useEffect(() => {
    if (!finished || !round || reported.current === round) return;
    reported.current = round;
    onRoundDone?.({ correct: round.length - missed.length, total: round.length, missed });
  }, [finished, round, missed, onRoundDone]);

  const counts = LEVELS.map((_l, level) => cards.filter((c) => (mastery[c.id] ?? 0) === level).length);
  const total = round?.length ?? 0;
  const finishedRound = round !== null && !done && index >= total;

  return (
    <section className="learn" aria-label="Learn" ref={regionRef} tabIndex={-1}>
      <div className="levels" aria-hidden="true">
        {counts.map((n, level) => (
          <div key={level} className={`level l${level}`} style={{ flexGrow: Math.max(n, 0.0001) }} />
        ))}
      </div>
      <p className="level-labels">
        {LEVELS.map((label, level) => (
          <span key={label} className={`l${level}`}>
            {label} {counts[level]}
          </span>
        ))}
      </p>

      {round === null && (error || retrying) ? (
        // The first round failed: offer another try in place (#199).
        <div className="learn-load-error" role="alert">
          {error && <p className="field-error">{error}</p>}
          <button type="button" className="btn btn-outline" onClick={() => void retry()} aria-disabled={busy}>
            {busy ? 'Retrying…' : 'Retry'}
          </button>
        </div>
      ) : (
        error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )
      )}

      {done && (
        <div className="card sheet" role="status">
          <h3 className="card-title">All {cards.length} cards mastered.</h3>
          <div className="btn-row">
            <button type="button" className="btn btn-link" onClick={() => { onMastery({}); masteryRef.current = {}; void nextRound(); }}>
              Start over
            </button>
          </div>
        </div>
      )}

      {finishedRound && (
        <div className="card sheet" role="status">
          <h3 className="card-title">Round done.</h3>
          {missed.length > 0 ? (
            <>
              <p className="meta">Missed this round:</p>
              <ul className="learn-missed">
                {cards
                  .filter((c) => missed.includes(c.id))
                  .map((c) => (
                    <li key={c.id}>
                      <strong><Md>{c.term}</Md></strong> · <Md>{c.definition}</Md>
                    </li>
                  ))}
              </ul>
            </>
          ) : (
            <p className="meta">No misses.</p>
          )}
          <div className="card-foot">
            <button type="button" className="btn btn-primary" autoFocus onClick={() => void nextRound()} disabled={busy}>
              Next round
            </button>
          </div>
        </div>
      )}

      {question && (
        <div className="learn-q">
          <p className="meta learn-step">
            {index + 1} / {total} · {question.type === 'choice' ? 'Pick the term' : 'Type the term'}
          </p>
          <p className="learn-prompt" id="learn-prompt" ref={promptRef} tabIndex={-1}>
            <Md>{question.prompt}</Md>
          </p>

          {question.type === 'choice' ? (
            <div className="opts" role="radiogroup" aria-labelledby="learn-prompt" onKeyDown={moveRadio}>
              {question.options.map((option, i) => {
                const picked = check?.response === option;
                const right = check && option === check.expected;
                return (
                  <button
                    key={option}
                    type="button"
                    role="radio"
                    aria-checked={picked}
                    disabled={Boolean(check) || busy}
                    tabIndex={i === Math.min(rove, question.options.length - 1) ? 0 : -1}
                    onFocus={() => setRove(i)}
                    className={`opt${right ? ' is-right' : picked ? ' is-wrong' : ''}`}
                    onClick={() => void answer(option)}
                  >
                    <b>{i + 1}</b>
                    <Md>{option}</Md>
                  </button>
                );
              })}
            </div>
          ) : (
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
                aria-labelledby="learn-prompt"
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
                    {check.close && <> The answer is <strong><Md>{check.expected}</Md></strong>.</>}
                  </p>
                ) : (
                  <p>
                    <strong><Md>{check.expected}</Md></strong> was the answer.
                  </p>
                )}
                {!check.correct && check.context && (
                  <p className="learn-context">
                    “<Md>{check.context}</Md>”
                  </p>
                )}
              </div>
              <span className="learn-actions">
                {!check.correct && question.type === 'written' && check.response.trim() !== '' && (
                  <button type="button" className="btn btn-link" onClick={() => void answer(check.response, true)} disabled={busy}>
                    I was right
                  </button>
                )}
                {!check.correct && onAsk && (
                  <button
                    type="button"
                    className="btn btn-link"
                    onClick={() =>
                      onAsk(WHY_WRONG, missContext({ prompt: question.prompt, response: check.response, expected: check.expected, context: check.context }))
                    }
                  >
                    Why was I wrong?
                  </button>
                )}
                <button
                  ref={continueRef}
                  type="button"
                  className="btn btn-primary"
                  onClick={advance}
                  disabled={busy}
                >
                  Continue ↵
                </button>
              </span>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
