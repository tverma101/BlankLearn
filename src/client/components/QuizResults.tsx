import { useMemo, useRef, type Ref } from 'react';
import { sceneTopicOf } from '../../core/scene-topic';
import { useBurst } from '../motion';
import { SCENES, sceneFor } from '../quizScene';
import type { Quiz, QuizQuestion } from '../quizzes';
import { loadSettings } from '../settings';
import QuizScene from './QuizScene';
import RichText from './RichText';
import '../styles/quiz-results.css';

export type MissedQuestion = {
  /** Its number in the saved quiz. */
  qi: number;
  q: QuizQuestion;
  /** The order its choices were shown in. */
  perm: readonly number[];
  /** The place picked, in that order; undefined when it was left out. */
  picked: number | undefined;
};

type Props = {
  headingRef: Ref<HTMLHeadingElement>;
  correct: number;
  total: number;
  /** The whole quiz, not a retry of the missed ones. */
  full: boolean;
  quiz: Quiz;
  missed: readonly MissedQuestion[];
  onRetryMissed: () => void;
  onRetryAll: () => void;
  onDone: () => void;
};

const CROSS = 'M0 0h2v1h1v1h2v-1h1v-1h2v1h-1v1h-1v2h1v1h1v1h-2v-1h-1v-1h-2v1h-1v1h-2v-1h1v-1h1v-2h-1v-1h-1z';
const TICK = 'M8 0v2h-1v1h-1v1h-1v1h-1v1h-2v-1h-1v-1h-1v-2h1v1h1v1h2v-1h1v-1h1v-1h1v-1z';
const Mark = ({ right }: { right: boolean }) => (
  <svg className="quiz-miss-mark" viewBox="0 0 8 6" width="24" height="18" shapeRendering="crispEdges" aria-hidden="true">
    <path d={right ? TICK : CROSS} fill="currentColor" />
  </svg>
);

/** A finished sitting: the score and what to do next, then each miss with your answer beside the right one. */
export default function QuizResults({ headingRef, correct, total, full, quiz, missed, onRetryMissed, onRetryAll, onDone }: Props) {
  const { best } = quiz;
  const beaten = full && best !== null && best.correct / best.total > correct / total;
  const perfect = missed.length === 0;
  const box = useRef<HTMLDivElement>(null);
  useBurst(perfect, box, '.quiz-score', 18);
  const look = useMemo(() => loadSettings().look ?? {}, []);
  const scene = SCENES[look.scene ?? -1] ?? sceneFor(quiz.id);
  const topic = useMemo(() => sceneTopicOf(quiz.title, quiz.questions.flatMap((q) => [q.prompt, ...q.choices, q.why])), [quiz.title, quiz.questions]);
  return (
    <div className="quiz-results" data-scene={scene} ref={box}>
      {look.picture !== false && <QuizScene scene={scene} topic={topic} plants={perfect ? total : 0} />}
      <div className="quiz-results-paper">
        <div className="quiz-result-head">
          <h3 className="quiz-score" tabIndex={-1} ref={headingRef} role="status">
            <span className="sr-only">You got </span>
            {correct} of {total}
            <span className="sr-only"> ({total ? Math.round((correct / total) * 100) : 0}%)</span>
            {perfect && <small> Everything right</small>}
          </h3>
          <div className="quiz-results-actions">
            {!perfect && (
              <button type="button" className="is-main" onClick={onRetryMissed}>
                Retry {missed.length} missed
              </button>
            )}
            <button type="button" className={perfect ? 'is-main' : undefined} onClick={onRetryAll}>
              Retry all
            </button>
            <button type="button" onClick={onDone}>
              Done
            </button>
          </div>
          {beaten && (
            <p>
              Best so far: {best.correct} of {best.total}
            </p>
          )}
          {!full && <p>Missed questions only — this score was not saved; answers still update spaced review.</p>}
        </div>
        {!perfect && (
          <>
            <h4 className="sr-only">What you missed</h4>
            <ul className="quiz-missed">
              {missed.map(({ qi, q, perm, picked }) => {
                const yours = picked === undefined ? undefined : perm[picked];
                const others = perm.filter((orig) => orig !== q.answer && orig !== yours);
                return (
                  <li key={qi}>
                    <div className="quiz-missed-prompt">
                      <RichText>{q.prompt}</RichText>
                    </div>
                    <div className="quiz-miss-pair">
                      {yours === undefined ? (
                        <p className="quiz-miss-none">You didn’t answer this one.</p>
                      ) : (
                        <div className="quiz-miss is-wrong">
                          <Mark right={false} />
                          <span className="sr-only">Your answer: </span>
                          <span className="quiz-choice-text">
                            <RichText inline>{q.choices[yours] as string}</RichText>
                          </span>
                        </div>
                      )}
                      <div className="quiz-miss is-right">
                        <Mark right />
                        <span className="sr-only">Right answer: </span>
                        <span className="quiz-choice-text">
                          <RichText inline>{q.choices[q.answer] as string}</RichText>
                        </span>
                      </div>
                    </div>
                    {q.why && (
                      <div className="quiz-missed-why">
                        <RichText>{q.why}</RichText>
                      </div>
                    )}
                    {others.length > 0 && (
                      <div className="quiz-miss-others">
                        <span>Other choices</span>
                        <ul>
                          {others.map((orig) => (
                            <li key={orig} className="quiz-choice-text">
                              <RichText inline>{q.choices[orig] as string}</RichText>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
