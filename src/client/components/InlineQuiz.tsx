import { useEffect, useRef, useState } from 'react';
import type { QuizPlay } from '../ai/chat';
import type { ParsedQuiz } from '../ai/quizBlock';
import { matchTypedAnswer } from '../../core/study';
import { permFor } from '../quizShuffle';
import RichText from './RichText';
import '../styles/quiz.css';

/** Typed answers use the same tolerant helper as every other written answer: accents, a leading article and small typos count. */
const typedMatches = (choice: string, typed: string) => matchTypedAnswer(choice, typed, 'term').correct;

/**
 * A quiz from an AI reply, played right in the chat: one question at a
 * time, pick a choice (or type the answer), Check, see right or wrong with
 * the explanation, then a score at the end. Grading happens here in the
 * browser from the block the learner's own AI wrote (docs/SECURITY_MODEL.md
 * governs the server's generate responses, not this). Prompts and
 * explanations are RichText, so visual fences inside them render as today.
 * `onSave` is absent when a tool already saved this quiz, so it is never
 * offered twice. `play` is where the learner left off and `onPlay` reports
 * each step, so the quiz picks up there after a reload or scroll-back
 * instead of restarting, and "Saved ✓" stays saved.
 */
export default function InlineQuiz({
  quiz,
  onSave,
  play,
  onPlay
}: {
  quiz: ParsedQuiz;
  onSave?: () => void;
  play?: QuizPlay;
  onPlay?: (play: QuizPlay) => void;
}) {
  const start = play && play.index < quiz.questions.length ? play : undefined;
  const [index, setIndex] = useState(start?.index ?? 0);
  const [picked, setPicked] = useState<number | null>(start?.picked ?? null);
  const [typed, setTyped] = useState(start?.typed ?? '');
  const [checked, setChecked] = useState(start?.checked ?? false);
  const [results, setResults] = useState<boolean[]>(start?.results.slice(0, quiz.questions.length) ?? []);
  const [done, setDone] = useState(start?.done ?? false);
  const [saved, setSaved] = useState(play?.saved ?? false);

  // Report each step after the first render; the parent stores it on the
  // message. Typing alone is not a step (that would save the whole chat per
  // key press); the typed answer goes along with the next Check.
  const onPlayRef = useRef(onPlay);
  onPlayRef.current = onPlay;
  const typedRef = useRef(typed);
  typedRef.current = typed;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    onPlayRef.current?.({ index, results, picked, typed: typedRef.current, checked, done, saved });
  }, [index, results, picked, checked, done, saved]);

  const question = quiz.questions[index];
  if (!question) return null;
  const right = results.filter(Boolean).length;
  // An AI tends to write the right choice first. The same question always shows the same order.
  const order = permFor([...question.prompt].reduce((sum, ch) => sum + (ch.codePointAt(0) ?? 0), 0), index, question);

  const canCheck = !checked && (picked !== null || typed.trim() !== '');
  const check = () => {
    if (!canCheck) return;
    const correct = typed.trim() ? typedMatches(question.choices[question.answer] ?? '', typed) : picked === question.answer;
    setResults((r) => [...r.slice(0, index), correct, ...r.slice(index + 1)]);
    setChecked(true);
  };
  const next = () => {
    if (index + 1 >= quiz.questions.length) {
      setDone(true);
      return;
    }
    setIndex(index + 1);
    setPicked(null);
    setTyped('');
    setChecked(false);
  };
  const reset = () => {
    setIndex(0);
    setPicked(null);
    setTyped('');
    setChecked(false);
    setResults([]);
    setDone(false);
  };

  return (
    <section className="quiz-inline" aria-label={`Quiz: ${quiz.title}`}>
      <div className="quiz-inline-head">
        <p className="quiz-inline-title">{quiz.title}</p>
        <p className="quiz-inline-progress meta">
          {done ? `${right} of ${quiz.questions.length} right` : `Question ${index + 1} of ${quiz.questions.length}`}
        </p>
      </div>
      {done ? (
        <div className="quiz-inline-done">
          <p className="quiz-score" role="status">
            You got {right} of {quiz.questions.length} right.
          </p>
          <div className="quiz-inline-actions">
            <button type="button" className="btn" onClick={reset}>
              Try again
            </button>
            {onSave &&
              (saved ? (
                <span className="meta" role="status">
                  Saved ✓
                </span>
              ) : (
                <button
                  type="button"
                  className="btn is-strong"
                  onClick={() => {
                    onSave();
                    setSaved(true);
                  }}
                >
                  Save quiz
                </button>
              ))}
          </div>
        </div>
      ) : (
        <>
          <div className="quiz-inline-prompt">
            <RichText>{question.prompt}</RichText>
          </div>
          <div className="quiz-inline-choices" role="radiogroup" aria-label="Choices">
            {order.map((i) => {
              const choice = question.choices[i] as string;
              const isRight = checked && i === question.answer;
              const isWrong = checked && picked === i && i !== question.answer;
              const isPicked = picked === i || (checked && typed.trim() !== '' && typedMatches(choice, typed));
              return (
                <button
                  key={i}
                  type="button"
                  role="radio"
                  aria-checked={picked === i}
                  disabled={checked}
                  className={`quiz-inline-choice${isRight ? ' is-right' : ''}${isWrong ? ' is-wrong' : ''}${isPicked && !checked ? ' is-picked' : ''}`}
                  onClick={() => {
                    setPicked(i);
                    setTyped('');
                  }}
                >
                  <RichText inline>{choice}</RichText>
                </button>
              );
            })}
          </div>
          {!checked && (
            <div className="quiz-inline-type">
              <label className="meta" htmlFor={`quiz-type-${index}`}>
                or type your answer
              </label>
              <input
                id={`quiz-type-${index}`}
                className="text-input"
                type="text"
                value={typed}
                onChange={(e) => {
                  setTyped(e.target.value);
                  if (e.target.value) setPicked(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    check();
                  }
                }}
              />
            </div>
          )}
          {checked && (
            <div className="quiz-inline-feedback" role="status">
              <p className={results[index] ? 'quiz-feedback is-right' : 'quiz-feedback is-wrong'}>
                {results[index] ? 'Right.' : `Not quite — the right answer is “${question.choices[question.answer]}”.`}
              </p>
              {question.why && (
                <div className="quiz-inline-why">
                  <RichText>{question.why}</RichText>
                </div>
              )}
            </div>
          )}
          <div className="quiz-inline-actions">
            {!checked && (
              <button type="button" className="btn is-strong" disabled={!canCheck} onClick={check}>
                Check
              </button>
            )}
            {checked && (
              <button type="button" className="btn is-strong" onClick={next}>
                {index + 1 >= quiz.questions.length ? 'See score' : 'Next question'}
              </button>
            )}
            {onSave &&
              (saved ? (
                <span className="meta" role="status">
                  Saved ✓
                </span>
              ) : (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    onSave();
                    setSaved(true);
                  }}
                >
                  Save quiz
                </button>
              ))}
          </div>
        </>
      )}
    </section>
  );
}
