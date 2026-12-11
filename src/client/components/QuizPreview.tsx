import { useState } from 'react';
import type { QuizQuestion } from '../quizzes';
import RichText, { hasBlocks } from './RichText';
import '../styles/quiz.css';

type Props = {
  quiz: { title: string; questions: readonly QuizQuestion[] } | null;
  streaming?: boolean;
  onSave?: () => void;
  /** Shows a Remove button on each question (the Make result page). */
  onRemoveQuestion?: (index: number) => void;
};

const FIRST = 3;
const LETTERS = 'ABCDEF';

/** What the question asks, without the code or picture that follows. */
const firstLine = (prompt: string) => prompt.split('\n').find((l) => l.trim() && !/^\s*(?:```|~~~|\$\$)/.test(l)) ?? prompt;

/** A quiz before it is saved: how many questions, the first few, and a way to look closer or save it. */
export default function QuizPreview({ quiz, streaming = false, onSave, onRemoveQuestion }: Props) {
  const [showAll, setShowAll] = useState(false);
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const questions = quiz?.questions ?? [];

  if (!questions.length) {
    return streaming ? <p className="meta quiz-preview-wait">Writing the quiz…</p> : null;
  }
  const shown = showAll ? questions : questions.slice(0, FIRST);
  const toggle = (i: number) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });

  return (
    <div className="quiz-preview">
      <p className="quiz-preview-head">
        <strong>
          {questions.length} {questions.length === 1 ? 'question' : 'questions'}
        </strong>
        {quiz?.title && quiz.title !== 'Quiz' && <span className="meta"> · {quiz.title}</span>}
        {streaming && <span className="meta"> · writing…</span>}
      </p>
      <ol className="quiz-preview-list">
        {shown.map((q, i) => (
          <li key={i} className="quiz-q-row">
            <span className="quiz-q-prompt">
              <RichText inline>{firstLine(q.prompt)}</RichText>
            </span>
            <button
              type="button"
              className="btn btn-link btn-sm"
              aria-expanded={open.has(i)}
              aria-label={`${open.has(i) ? 'Hide' : 'Show'} question ${i + 1}`}
              onClick={() => toggle(i)}
            >
              {open.has(i) ? 'Hide' : 'Show'}
            </button>
            {onRemoveQuestion && (
              <button type="button" className="btn btn-link btn-sm" aria-label={`Remove question ${i + 1}`} onClick={() => onRemoveQuestion(i)}>
                Remove
              </button>
            )}
            {open.has(i) && (
              <div className="quiz-q-detail">
                {hasBlocks(q.prompt) && <RichText>{q.prompt}</RichText>}
                <ol className="quiz-q-choices">
                  {q.choices.map((choice, j) => (
                    <li key={j} className={j === q.answer ? 'is-right' : undefined}>
                      <span aria-hidden="true">{LETTERS[j]}. </span>
                      <RichText inline>{choice}</RichText>
                      {j === q.answer && <span className="quiz-q-right"> — right answer</span>}
                    </li>
                  ))}
                </ol>
                {q.why && (
                  <div className="meta">
                    <RichText>{q.why}</RichText>
                  </div>
                )}
              </div>
            )}
          </li>
        ))}
      </ol>
      {questions.length > FIRST && (
        <button type="button" className="btn btn-link btn-sm" aria-expanded={showAll} onClick={() => setShowAll((v) => !v)}>
          {showAll ? 'Show fewer' : `Show all ${questions.length} questions`}
        </button>
      )}
      {onSave && (
        <div className="quiz-preview-actions">
          <button type="button" className="btn btn-primary" disabled={streaming || !questions.length} onClick={onSave}>
            Save quiz
          </button>
        </div>
      )}
    </div>
  );
}
