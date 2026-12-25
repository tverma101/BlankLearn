/**
 * Paper layouts for printing: cut-out cards (fronts, then mirrored backs so
 * a duplex sheet lines up), a paper quiz or practice test with its answer
 * sheet on separate pages, and a note. Rendered through `PrintArea` into a
 * portal on `document.body`, where `styles/print.css` hides the app and
 * shows only these sheets. On screen the portal stays `display: none`.
 *
 * Answer exposure follows the screen each sheet is printed from: cards and
 * saved quizzes are the learner's own data, and a practice test's answer
 * sheet is built only from a graded result already on screen. An ungraded
 * practice test prints questions only — its answers stay on the server.
 */
import { lazy, Suspense, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { PublicQuestion, TestPaper, TestResult } from '../../core/study';
import { CARDS_COLUMNS, CARDS_PER_SHEET, backOrder, chunk } from '../print';
import { steadyPerm } from '../quizShuffle';
import type { QuizQuestion } from '../quizzes';
import Md from './Md';
import '../styles/print.css';

// The full Markdown renderer is heavy; notes print through it lazily, the
// same way card text stays out of the first screen's download.
const Markdown = lazy(() => import('./Markdown'));

/** Render print-only content at the top level, outside the app frame. */
export function PrintArea({ children }: { children: ReactNode }) {
  if (typeof document === 'undefined') return null;
  return createPortal(<div className="print-area">{children}</div>, document.body);
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const letter = (i: number) => LETTERS[i] ?? String(i + 1);

/* ── Cut-out cards ─────────────────────────────────────────────────── */

export type PrintableCard = { term: string; definition: string };

/**
 * Fronts and backs for duplex printing. Each sheet of eight fronts is
 * followed by its backs in mirrored row order (`backOrder`), so after a
 * flip on the long edge every definition sits behind its term. The header
 * strip has the same height on both sides, keeping the grids aligned.
 */
export function CardsPrintSheet({ title, cards }: { title?: string; cards: readonly PrintableCard[] }) {
  if (!cards.length) return null;
  const numbered = cards.map((card, i) => ({ ...card, n: i + 1 }));
  const sheets = chunk(numbered, CARDS_PER_SHEET);
  type Numbered = (typeof numbered)[number];
  const pad = (sheet: readonly Numbered[]): Array<Numbered | null> => [
    ...sheet,
    ...Array.from({ length: CARDS_PER_SHEET - sheet.length }, () => null)
  ];
  return (
    <>
      {sheets.map((sheet, s) => {
        const cells = pad(sheet);
        const backs = backOrder(cells, CARDS_COLUMNS);
        return (
          <div key={s} className="print-cards-wrap">
            <section className="print-sheet print-cards-page print-cards-front" aria-label={`Cards front, sheet ${s + 1} of ${sheets.length}`}>
              <div className="print-cards-head">
                <span className="print-cards-title">{title || 'Cards'}</span>
                <span>Cut along the lines · sheet {s + 1} of {sheets.length}</span>
              </div>
              <div className="print-cards-grid">
                {cells.map((cell, i) => (
                  <div key={i} className="print-card-cell is-front">
                    {cell && (
                      <>
                        <span className="print-card-num">{cell.n}</span>
                        <span className="print-card-term">
                          <Md>{cell.term}</Md>
                        </span>
                      </>
                    )}
                  </div>
                ))}
              </div>
            </section>
            <section className="print-sheet print-cards-page print-cards-back" aria-label={`Cards back, sheet ${s + 1} of ${sheets.length}`}>
              <div className="print-cards-head">
                <span>Printed double-sided? Flip on the long edge.</span>
                <span>Backs · sheet {s + 1} of {sheets.length}</span>
              </div>
              <div className="print-cards-grid">
                {backs.map((cell, i) => (
                  <div key={i} className="print-card-cell is-back">
                    {cell && (
                      <>
                        <span className="print-card-num">{cell.n}</span>
                        <span className="print-card-def">
                          <Md>{cell.definition}</Md>
                        </span>
                      </>
                    )}
                  </div>
                ))}
              </div>
            </section>
          </div>
        );
      })}
    </>
  );
}

/* ── Saved quiz: test pages, then a separate answer sheet ──────────── */

export function QuizPrintSheet({ title, questions }: { title: string; questions: readonly QuizQuestion[] }) {
  if (!questions.length) return null;
  return (
    <>
      <section className="print-sheet print-test-sheet" aria-label={`Quiz: ${title}`}>
        <div className="print-test-head">
          <h1>{title}</h1>
          <p className="print-test-meta">
            {questions.length} {questions.length === 1 ? 'question' : 'questions'} · Choose the best answer for each one.
          </p>
        </div>
        {questions.map((q, i) => (
          <div key={i} className="print-q">
            <p className="print-q-text">
              <span className="print-q-num">{i + 1}.</span> <Md>{q.prompt}</Md>
            </p>
            <ol className="print-choices">
              {steadyPerm(i, q).map((at, c) => (
                <li key={at}>
                  <span className="print-choice-box" aria-hidden="true" />
                  <b>{letter(c)}.</b> <Md>{q.choices[at] as string}</Md>
                </li>
              ))}
            </ol>
          </div>
        ))}
      </section>
      <section className="print-sheet print-answer-sheet" aria-label={`Answer sheet: ${title}`}>
        <div className="print-test-head">
          <h1>Answer sheet</h1>
          <p className="print-test-meta">{title}</p>
        </div>
        <ol className="print-answer-list">
          {questions.map((q, i) => (
            <li key={i} className="print-answer">
              <p>
                <strong>
                  {i + 1}. {letter(steadyPerm(i, q).indexOf(q.answer))} — <Md>{q.choices[q.answer] ?? ''}</Md>
                </strong>
              </p>
              {q.why && (
                <p className="print-answer-why">
                  <Md>{q.why}</Md>
                </p>
              )}
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}

/* ── Practice test: the paper as set, answers only once graded ─────── */

/** One question on paper, in the same words and option order as on screen. */
function PracticeQuestionPrint({ q, number }: { q: PublicQuestion; number: number }) {
  return (
    <div className="print-q">
      <p className="print-q-text">
        <span className="print-q-num">{number}.</span>{' '}
        {q.type === 'matching' ? (
          <>Match each with its {q.answerSide === 'term' ? 'term' : 'definition'}:</>
        ) : q.type === 'true-false' ? (
          <Md>{q.prompt}</Md>
        ) : (
          <Md>{q.prompt}</Md>
        )}
      </p>
      {q.type === 'written' && <div className="print-blank-line" aria-hidden="true" />}
      {q.type === 'choice' && (
        <ol className="print-choices">
          {q.options.map((option, i) => (
            <li key={i}>
              <span className="print-choice-box" aria-hidden="true" />
              <b>{letter(i).toLowerCase()}.</b> <Md>{option}</Md>
            </li>
          ))}
        </ol>
      )}
      {q.type === 'true-false' && (
        <>
          <p className="print-q-shown">
            <span className="print-test-meta">{q.answerSide === 'term' ? 'Term' : 'Definition'}: </span>
            <Md>{q.shown}</Md>
          </p>
          <p className="print-tf-row">
            <span className="print-choice-box" aria-hidden="true" /> True
            <span className="print-choice-box print-tf-gap" aria-hidden="true" /> False
          </p>
        </>
      )}
      {q.type === 'matching' && (
        <div className="print-match">
          <ol className="print-match-prompts">
            {q.prompts.map((prompt, i) => (
              <li key={i}>
                <span className="print-q-num">{i + 1}.</span> <Md>{prompt}</Md>
                <span className="print-match-line" aria-hidden="true" />
              </li>
            ))}
          </ol>
          <ol className="print-choices print-match-options">
            {q.options.map((option, i) => (
              <li key={i}>
                <b>{letter(i).toLowerCase()}.</b> <Md>{option}</Md>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}

export function PracticeTestPrintSheet({
  title,
  paper,
  result
}: {
  title?: string;
  paper: TestPaper;
  /** The graded result, when the learner has checked this paper on screen. */
  result?: TestResult | null;
}) {
  if (!paper.questions.length) return null;
  const byId = new Map(result?.results.map((r) => [r.id, r]) ?? []);
  const heading = title || 'Practice test';
  return (
    <>
      <section className="print-sheet print-test-sheet" aria-label={`Practice test: ${heading}`}>
        <div className="print-test-head">
          <h1>{heading}</h1>
          <p className="print-test-meta">
            {paper.questions.length} {paper.questions.length === 1 ? 'question' : 'questions'}
            {result ? ` · You scored ${result.correct} of ${result.total}` : ''}
          </p>
        </div>
        {paper.questions.map((q, i) => (
          <PracticeQuestionPrint key={q.id} q={q} number={i + 1} />
        ))}
      </section>
      {result && (
        <section className="print-sheet print-answer-sheet" aria-label={`Answer sheet: ${heading}`}>
          <div className="print-test-head">
            <h1>Answer sheet</h1>
            <p className="print-test-meta">{heading}</p>
          </div>
          <ol className="print-answer-list">
            {paper.questions.map((q, i) => {
              const expected = byId.get(q.id)?.expected ?? [];
              return (
                <li key={q.id} className="print-answer">
                  <p>
                    <span className="print-q-num">{i + 1}.</span>{' '}
                    {q.type === 'matching' ? (
                      expected.map((e, j) => (
                        <span key={j} className="print-answer-pair">
                          {j + 1} → <Md>{e}</Md>
                          {j < expected.length - 1 && ' · '}
                        </span>
                      ))
                    ) : q.type === 'choice' ? (
                      <strong>
                        {(() => {
                          const at = q.options.indexOf(expected[0] ?? '');
                          return at >= 0 ? `${letter(at).toLowerCase()}. ` : '';
                        })()}
                        <Md>{expected[0] ?? ''}</Md>
                      </strong>
                    ) : (
                      <strong>
                        <Md>{expected[0] ?? ''}</Md>
                      </strong>
                    )}
                  </p>
                </li>
              );
            })}
          </ol>
        </section>
      )}
    </>
  );
}

/* ── A note as a clean reading copy ────────────────────────────────── */

export function NotePrintSheet({ markdown, approvedExternalImages = [] }: { markdown: string; approvedExternalImages?: readonly string[] }) {
  return (
    <section className="print-sheet print-notes-sheet" aria-label="Note">
      <div className="print-notes">
        <Suspense fallback={<pre className="print-note-plain">{markdown}</pre>}>
          {/* Local pictures always print. Remote pictures are allowed only
              when the current note's read view has explicitly loaded them. */}
          <Markdown text={markdown} images printExternalImages={approvedExternalImages} />
        </Suspense>
      </div>
    </section>
  );
}
