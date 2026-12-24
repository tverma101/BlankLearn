import { useEffect, useMemo, useRef, useState } from 'react';
import { MIN_MATCHING_CUES, type AnswerWith, type PublicQuestion, type QuestionType, type TestAnswer, type TestConfig, type TestPaper, type TestResult } from '../../core/study';
import { ApiError, fetchTest, gradeTest, type StudySource, type TestRequest } from '../api';
import GameFrame, { type Pip } from './GameFrame';
import { GameOption } from './GameOptions';
import { useBurst } from '../motion';
import Md from './Md';
import { saysMore } from '../saysMore';
import { missContext, WHY_WRONG, type OnAsk } from '../ai/ask';
import { testOutcomes } from '../testOutcomes';
import { printViaBrowser } from '../print';
import type { ModeCard } from '../games';
import type { TestDraft } from '../studyStore';
import { PracticeTestPrintSheet, PrintArea } from './PrintSheets';
import '../styles/modes.css';

type Props = {
  /** The set's title, for the printed paper's heading. */
  title?: string;
  source: StudySource;
  cardCount: number;
  /** Drawn on the start screen's picture. */
  cards?: readonly ModeCard[];
  /** Cards with distinct answers, which is what a matching question needs; defaults to `cardCount`. */
  matchingCues?: number;
  /** A graded paper; `retake` is true for "retake missed" papers. */
  onGraded: (result: TestResult, retake: boolean) => void;
  /** Ask the learner's AI why an answer was wrong; absent when no AI is connected. */
  onAsk?: OnAsk;
  /** An unfinished test left in this set, restored on open (#208). */
  draft?: TestDraft | null;
  /** Keep the in-progress test with the set as it changes. */
  onDraftChange?: (draft: TestDraft | null) => void;
  /** Best score so far as a percentage, for the start screen. */
  best?: number | null;
  /** Back to the Study page. */
  onExit?: () => void;
};

const TYPE_LABEL: Record<QuestionType, string> = {
  written: 'Written',
  choice: 'Multiple choice',
  'true-false': 'True / false',
  matching: 'Matching'
};
const ANSWER_LABEL: Record<AnswerWith, string> = { term: 'Term', definition: 'Definition', both: 'Both' };
const LETTERS = ['a', 'b', 'c', 'd'];

/** The paper's warnings in plain words: any matching fallback is said out loud. */
function warningText(paper: TestPaper, request: TestRequest | null): string[] {
  const questions = (type: QuestionType) => paper.questions.filter((q) => q.type === type).length;
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  return paper.warnings.map((w) => {
    if (w.code === 'MATCHING_UNAVAILABLE') {
      const matchingOnly = request?.config.types.every((t) => t === 'matching');
      const fallback = [questions('written') ? plural(questions('written'), 'written question') : '', questions('choice') ? plural(questions('choice'), 'multiple-choice question') : ''].filter(Boolean).join(' and ');
      return matchingOnly
        ? `Matching unavailable: ${fallback} used instead.`
        : 'Matching unavailable: not enough different cards, so it was left out.';
    }
    return `Built ${plural(questions('matching'), 'matching group')} instead of ${request?.config.count ?? paper.questions.length}: not enough cards.`;
  });
}

function isAnswered(answer: TestAnswer | undefined): boolean {
  if (answer === undefined || answer === null) return false;
  if (typeof answer === 'string') return answer.trim() !== '';
  if (Array.isArray(answer)) return answer.every((n) => n >= 0);
  return true;
}

/** Practice test: a start screen with the options in its settings, a numbered paper, one submit, then results with the missed ones explained. */
export default function PracticeTest({ title, source, cardCount, cards = [], matchingCues = cardCount, onGraded, onAsk, draft, onDraftChange, best = null, onExit }: Props) {
  const canMatch = matchingCues >= MIN_MATCHING_CUES;
  const [config, setConfig] = useState<TestConfig>(
    () =>
      draft?.request.config ?? {
        count: Math.min(20, cardCount),
        types: canMatch ? ['written', 'choice', 'true-false', 'matching'] : ['written', 'choice', 'true-false'],
        answerWith: 'term'
      }
  );
  // Matching stays off while the set cannot build one, even if it was picked before.
  const types = canMatch ? config.types : config.types.filter((t) => t !== 'matching');
  const [request, setRequest] = useState<TestRequest | null>(draft?.request ?? null);
  const [paper, setPaper] = useState<TestPaper | null>(draft?.paper ?? null);
  const [answers, setAnswers] = useState<Record<string, TestAnswer>>(draft?.answers ?? {});
  const [result, setResult] = useState<TestResult | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const requestRef = useRef<AbortController | null>(null);
  // The pending request belongs to this visit, not to a reopened draft.
  useEffect(() => () => { requestRef.current?.abort(); }, []);
  const [error, setError] = useState<string | null>(null);
  /** Submit was pressed with questions left blank: ask before grading. */
  const [confirming, setConfirming] = useState(false);
  const [printing, setPrinting] = useState(false);
  /** Latest answers, so successive answers before a re-render persist every one. */
  const answersRef = useRef(draft?.answers ?? {});
  const [discarding, setDiscarding] = useState(false);
  const keepWorkingRef = useRef<HTMLButtonElement>(null);
  const resultRef = useRef<HTMLElement>(null);
  const paperRef = useRef<HTMLElement>(null);
  const settings = useState(false);
  const setSettingsOpen = settings[1];
  const sourceChanged = useMemo(() => request !== null && (
    request.sourceMarkdown !== source.sourceMarkdown ||
    JSON.stringify(request.edits ?? {}) !== JSON.stringify(source.edits ?? {})
  ), [request, source]);

  const run = async (work: (signal: AbortSignal) => Promise<void>) => {
    if (busyRef.current) return;
    const controller = new AbortController();
    requestRef.current = controller;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await work(controller.signal);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      if (requestRef.current === controller) {
        requestRef.current = null;
        busyRef.current = false;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  };

  const start = (cardIds?: string[]) =>
    run(async (signal) => {
      const next: TestRequest = {
        ...source,
        config: { ...config, types: types.length ? types : ['written'], ...(cardIds ? { count: cardIds.length } : {}) },
        seed: String(Date.now()),
        ...(cardIds ? { cardIds } : {})
      };
      const built = await fetchTest(next, signal);
      if (signal.aborted) return;
      setRequest(next);
      setPaper(built);
      answersRef.current = {};
      setAnswers({});
      onDraftChange?.({ request: next, paper: built, answers: {} });
      setResult(null);
      setConfirming(false);
      window.scrollTo?.({ top: 0 });
    });

  const grade = () =>
    run(async (signal) => {
      setConfirming(false);
      if (!request || !paper) return;
      // Send a half-done match as-is: -1 marks an empty slot, and the server
      // credits each correctly answered pair on its own, so only the pairs
      // actually wrong or blank are scheduled as missed. (The confirm dialog
      // above still warns that the group is unfinished.)
      const sent = answersRef.current;
      const graded = await gradeTest({ ...request, testId: paper.testId, answers: sent }, signal);
      if (signal.aborted) return;
      setResult(graded);
      if (!sourceChanged) onGraded(graded, Boolean(request.cardIds));
      // Graded sittings are done: leaving and reopening Test must not resurrect
      // this paper as unfinished and record a second attempt.
      onDraftChange?.(null);
      window.scrollTo?.({ top: 0 });
    });

  const toggleType = (type: QuestionType) =>
    setConfig((c) => {
      const types = c.types.includes(type) ? c.types.filter((t) => t !== type) : [...c.types, type];
      return { ...c, types: types.length ? types : c.types };
    });

  const counts = [...new Set([5, 10, 20, cardCount].filter((n) => n <= cardCount))];
  const answered = paper ? paper.questions.filter((q) => isAnswered(answers[q.id])).length : 0;
  const byId = new Map(result?.results.map((r) => [r.id, r]));
  // The draft is persisted from the same value state shows.
  const set = (id: string, value: TestAnswer) => {
    if (result || busyRef.current) return;
    const next = { ...answersRef.current, [id]: value };
    answersRef.current = next;
    setAnswers(next);
    if (request && paper) onDraftChange?.({ request, paper, answers: next });
  };

  const submit = () => {
    if (paper && answered < paper.questions.length) setConfirming(true);
    else void grade();
  };

  /**
   * Print this paper as a worksheet. The answer sheet joins the printout
   * only once the paper has been graded on screen; before that the answers
   * exist only on the server, so they are not printed.
   */
  const printPaper = () => {
    setPrinting(true);
    requestAnimationFrame(() => printViaBrowser(title || 'Practice test', () => setPrinting(false)));
  };

  /** Abandon this paper and its saved draft, back to the test setup. */
  const discard = () => {
    // New test also supersedes a pending retake on the results screen.
    requestRef.current?.abort();
    requestRef.current = null;
    busyRef.current = false;
    setBusy(false);
    setDiscarding(false);
    setSettingsOpen(false);
    setPaper(null);
    setRequest(null);
    setResult(null);
    setConfirming(false);
    answersRef.current = {};
    setAnswers({});
    onDraftChange?.(null);
  };

  /** Back to the paper, at the first question still blank. */
  const keepWorking = () => {
    setConfirming(false);
    const first = paper?.questions.find((q) => !isAnswered(answers[q.id]));
    const box = [...(paperRef.current?.querySelectorAll<HTMLElement>('[data-qid]') ?? [])].find((el) => el.dataset.qid === first?.id);
    if (!box) return;
    const blankSelect = [...box.querySelectorAll('select')].find((s) => s.value === '');
    (blankSelect ?? box.querySelector<HTMLElement>('input, select, [role="radio"]'))?.focus();
  };

  useEffect(() => {
    if (confirming) keepWorkingRef.current?.focus();
  }, [confirming]);

  // Grading replaces the Submit button, which would drop keyboard focus on
  // the page body; land on the result instead.
  useEffect(() => {
    if (result) resultRef.current?.focus();
  }, [result]);
  useBurst(result !== null && result.correct * 2 >= result.total, resultRef, '.play-title', 18);

  // Starting replaces the Ready button, which would drop keyboard focus on the
  // page body; land on the paper. Only when focus was actually stranded.
  // (Discarding goes back to the start screen, where Ready takes focus.)
  useEffect(() => {
    const stranded = !document.activeElement || document.activeElement === document.body || !document.activeElement.isConnected;
    if (paper && !result && stranded) paperRef.current?.focus({ preventScroll: true });
  }, [paper, result]);

  // Once every question is answered the question is settled; clearing one later must not re-raise it.
  const allAnswered = paper !== null && answered === paper.questions.length;
  useEffect(() => {
    if (allAnswered) setConfirming(false);
  }, [allAnswered]);

  if (!paper) {
    const count = Math.min(config.count, cardCount);
    return (
      <GameFrame
        game="test"
        onBack={onExit}
        panel={settings}
        ready={{
          how: 'Answer everything, then see your mark.',
          numbers: [[count, count === 1 ? 'question' : 'questions'], best === null ? null : [`${best}%`, 'best so far']],
          busy: busy ? 'Building…' : null,
          error,
          cards,
          onStart: () => void start()
        }}
        options={
          <>
            <GameOption label="Questions" value={config.count} options={counts} format={(n) => (n === cardCount && n > 20 ? `All ${n}` : String(n))} onPick={(n) => setConfig((c) => ({ ...c, count: n }))} />
            <div className="play-option" role="group" aria-label="Question types">
              <span className="play-option-label" aria-hidden="true">
                Types
              </span>
              <span className="play-option-values">
                {(Object.keys(TYPE_LABEL) as QuestionType[]).map((type) => {
                  const off = type === 'matching' && !canMatch;
                  return (
                    <button
                      key={type}
                      type="button"
                      className={types.includes(type) ? 'is-on' : undefined}
                      aria-pressed={types.includes(type)}
                      disabled={off}
                      aria-describedby={off ? 'test-matching-note' : undefined}
                      onClick={() => toggleType(type)}
                    >
                      {TYPE_LABEL[type]}
                    </button>
                  );
                })}
              </span>
            </div>
            {!canMatch && (
              <p className="meta" id="test-matching-note">
                Matching needs at least {MIN_MATCHING_CUES} cards. This set has {matchingCues}
                {matchingCues < cardCount ? (matchingCues === 1 ? ' different one' : ' different ones') : ''}.
              </p>
            )}
            <GameOption label="Answer with" value={config.answerWith} options={Object.keys(ANSWER_LABEL) as AnswerWith[]} format={(side) => ANSWER_LABEL[side]} onPick={(answerWith) => setConfig((c) => ({ ...c, answerWith }))} />
          </>
        }
      />
    );
  }

  const missed = result ? testOutcomes(result).missed : [];
  const unanswered = paper.questions.length - answered;
  const asking = !result && confirming && unanswered > 0;
  const pips = paper.questions.map((q): Pip => {
    const marked = byId.get(q.id);
    if (marked) return marked.correct ? 'done' : 'missed';
    return isAnswered(answers[q.id]) ? 'done' : 'todo';
  });

  return (
    <GameFrame
      game="test"
      onBack={onExit}
      panel={settings}
      pips={pips}
      count={result ? `${result.correct} of ${result.total} correct` : `${answered} of ${paper.questions.length} answered`}
      options={
        result ? null : (
          // Typed answers take a second press to throw away.
          <button type="button" className="btn play-quiet" disabled={busy} onClick={() => (answered > 0 && !discarding ? setDiscarding(true) : discard())} onBlur={() => setDiscarding(false)}>
            {discarding ? `Discard ${answered} ${answered === 1 ? 'answer' : 'answers'}?` : 'Discard test'}
          </button>
        )
      }
    >
      {result && (
        <section className="quiz-hello test-result" role="status" aria-label="Test result" ref={resultRef} tabIndex={-1}>
          <p className="play-title">{Math.round((result.correct / Math.max(1, result.total)) * 100)}%</p>
          <p className="play-done-title">
            {result.correct} of {result.total} correct{request?.cardIds ? ' (retake)' : ''}
          </p>
          <div className="quiz-hello-actions">
            {!sourceChanged && missed.length > 0 && (
              <button type="button" className="btn quiz-ready" disabled={busy} onClick={() => void start(missed)}>
                Retake missed
              </button>
            )}
            <button type="button" className={`btn ${!sourceChanged && missed.length > 0 ? 'quiz-settings-button' : 'quiz-ready'}`} onClick={discard}>
              New test
            </button>
            <button type="button" className="btn quiz-settings-button" onClick={printPaper}>
              Print
            </button>
          </div>
        </section>
      )}
      <section className="play-paper test-paper" aria-label="Practice test" ref={paperRef} tabIndex={-1}>
        {paper.warnings.length > 0 && (
          <div className="warnings" role="status" aria-label="Test warnings">
            {warningText(paper, request).map((text) => (
              <p key={text}>{text}</p>
            ))}
          </div>
        )}
        {sourceChanged && (
          <p className="warnings" role="status">
            Your set changed after you started this test. Scores for this version appear here only. Start a new test to update your study progress.
          </p>
        )}
        {paper.questions.map((q, index) => (
          <Question key={q.id} q={q} number={index + 1} answer={answers[q.id]} result={byId.get(q.id)} checking={busy} onAnswer={(v) => set(q.id, v)} onAsk={onAsk} />
        ))}
      </section>
      {error && (
        <p className="play-error" role="alert">
          {error}
        </p>
      )}
      {!result && (
        <div className="play-foot">
          {asking ? (
            <>
              <span className="play-foot-text" role="alert">
                {unanswered} unanswered
              </span>
              <button type="button" className="btn play-quiet" ref={keepWorkingRef} onClick={keepWorking}>
                Keep working
              </button>
              <button type="button" className="btn play-main" onClick={() => void grade()} disabled={busy}>
                {busy ? 'Checking…' : 'Hand in anyway'}
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn play-quiet" onClick={printPaper}>
                Print
              </button>
              <button type="button" className="btn play-main" onClick={submit} disabled={busy}>
                {busy ? 'Checking…' : 'Hand in'}
              </button>
            </>
          )}
        </div>
      )}
      {printing && (
        <PrintArea>
          <PracticeTestPrintSheet title={title} paper={paper} result={result} />
        </PrintArea>
      )}
    </GameFrame>
  );
}

type QuestionProps = {
  q: PublicQuestion;
  number: number;
  answer: TestAnswer | undefined;
  result: TestResult['results'][number] | undefined;
  checking: boolean;
  onAnswer: (value: TestAnswer) => void;
  onAsk?: OnAsk;
};

/** What the learner gave for a question, in words. */
function responseText(q: PublicQuestion, answer: TestAnswer | undefined): string {
  if (q.type === 'choice') return typeof answer === 'number' ? (q.options[answer] ?? '') : '';
  if (q.type === 'true-false') return typeof answer === 'boolean' ? (answer ? 'True' : 'False') : '';
  return typeof answer === 'string' ? answer : '';
}

function Question({ q, number, answer, result, checking, onAnswer, onAsk }: QuestionProps) {
  const locked = Boolean(result) || checking;
  const headId = `${q.id}-text`;
  const ask = q.answerSide === 'term' ? 'term' : 'definition';
  // Radiogroup arrows, as on a native radio group: move focus and pick.
  // The picked option (or the first) is the group's one tab stop.
  const radioValues: TestAnswer[] =
    q.type === 'true-false' ? [true, false] : q.type === 'choice' ? q.options.map((_, i) => i) : [];
  const moveRadio = (event: React.KeyboardEvent<HTMLElement>) => {
    if (locked) return;
    const radios = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')];
    const at = radios.indexOf(document.activeElement as HTMLElement);
    const step: Record<string, number> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };
    let next: number | null = null;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = radios.length - 1;
    else if (at >= 0 && step[event.key]) next = (at + step[event.key] + radios.length) % radios.length;
    if (next === null || radioValues[next] === undefined) return;
    event.preventDefault();
    radios[next]?.focus();
    onAnswer(radioValues[next]);
  };
  return (
    <div className={`q${result ? (result.correct ? ' is-correct' : ' is-incorrect') : ''}`} data-qid={q.id}>
      <div className="q-head">
        <span className="sr-only">{TYPE_LABEL[q.type]}</span>
        <span className="q-num">{number}</span>
        <span className="q-text" id={headId}>
          {q.type === 'matching' ? `Match each with its ${ask}` : <Md>{q.prompt}</Md>}
        </span>
      </div>

      {q.type === 'written' && (
        <div className="q-body">
          <input
            className={`q-input${result ? (result.correct ? ' is-correct' : ' is-incorrect') : ''}`}
            aria-labelledby={headId}
            value={typeof answer === 'string' ? answer : ''}
            readOnly={locked}
            autoComplete="off"
            spellCheck={false}
            placeholder={`Type the ${ask}`}
            onChange={(e) => onAnswer(e.target.value)}
          />
        </div>
      )}

      {(q.type === 'choice' || q.type === 'true-false') && (
        <div className={`q-body ${q.type === 'choice' && q.options.some((o) => o.length > 60) ? 'is-long ' : ''}q-opts`} role="radiogroup" aria-labelledby={headId} onKeyDown={moveRadio}>
          {q.type === 'true-false' && (
            <p className="q-shown">
              <span className="meta">{ask}:</span> <Md>{q.shown}</Md>
            </p>
          )}
          {(q.type === 'choice' ? q.options : ['True', 'False']).map((option, i) => {
            const value: TestAnswer = q.type === 'choice' ? i : i === 0;
            const picked = answer === value;
            return (
              <button key={i} type="button" role="radio" aria-checked={picked} disabled={locked} tabIndex={picked || (answer === undefined && i === 0) ? 0 : -1} className={`q-opt${picked ? ' is-picked' : ''}${result && picked ? (result.correct ? ' is-right' : ' is-wrong') : ''}`} onClick={() => onAnswer(value)}>
                <Md>{option}</Md>
              </button>
            );
          })}
        </div>
      )}

      {q.type === 'matching' && (
        <div className="q-body match">
          <ol className="match-prompts">
            {q.prompts.map((prompt, i) => {
              const picks = Array.isArray(answer) ? answer : [];
              return (
                <li key={i}>
                  <select
                    aria-label={`Answer for item ${i + 1}`}
                    value={(picks[i] ?? -1) >= 0 ? picks[i] : ''}
                    disabled={locked}
                    onChange={(e) => {
                      const value = e.target.value === '' ? -1 : Number(e.target.value);
                      onAnswer(q.prompts.map((_p, j) => (j === i ? value : picks[j] ?? -1)));
                    }}
                  >
                    <option value="">–</option>
                    {q.options.map((_o, j) => (
                      <option key={j} value={j} disabled={picks.some((p, k) => k !== i && p === j)}>
                        {LETTERS[j]}
                      </option>
                    ))}
                  </select>
                  <Md>{prompt}</Md>
                </li>
              );
            })}
          </ol>
          <ul className="match-options">
            {q.options.map((option, j) => (
              <li key={j}>
                <b>{LETTERS[j]}</b> <Md>{option}</Md>
              </li>
            ))}
          </ul>
        </div>
      )}

      {result && !result.correct && (
        <div className="q-feedback">
          <p>
            Answer: <strong>{result.expected.map((e, i) => <span key={i}>{i > 0 && ' · '}{q.type === 'matching' ? `${i + 1}→` : ''}<Md>{e}</Md></span>)}</strong>
          </p>
          {q.type !== 'matching' && result.context[0] && saysMore(result.context[0], q.prompt, result.expected[0] ?? '') && (
            <p className="q-context">
              “<Md>{result.context[0]}</Md>”
            </p>
          )}
          {q.type !== 'matching' && onAsk && (
            <button
              type="button"
              className="btn btn-link"
              onClick={() =>
                onAsk(
                  WHY_WRONG,
                  missContext({
                    prompt: q.type === 'true-false' ? `${q.prompt} — ${q.shown}` : q.prompt,
                    response: responseText(q, answer),
                    expected: result.expected[0] ?? '',
                    context: result.context[0]
                  })
                )
              }
            >
              Why was I wrong?
            </button>
          )}
        </div>
      )}
      {result?.correct && result.close && (
        <p className="q-close meta">
          Accepted. Exact answer: <Md>{result.expected[0] ?? ''}</Md>
        </p>
      )}
    </div>
  );
}
