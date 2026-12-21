import { lazy, Suspense, useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react';
import { autoCapitals } from '../autoCapitals';
import { folderStore } from '../folders';
import { quizStore, type Quiz } from '../quizzes';
import FolderPicker from './FolderPicker';
import NavIcon, { type IconName } from './NavIcon';
import '../styles/tiles.css';

/** The share panel (and its compressor) loads only when Share link is pressed. */
const ShareLinkDialog = lazy(() => import('./ShareLink'));

type TitleProps = { value: string; onChange: (title: string) => void; onCommit: (title: string) => void };

/** What a quiz opens on: its name (editable in place), Ready and Settings, above the sheet the questions come on. */
export function QuizReady({
  quiz,
  title,
  resumeAt,
  onReady,
  settingsButton
}: {
  quiz: Quiz;
  title: TitleProps;
  /** The question an unfinished attempt stopped at; null when there is none. */
  resumeAt: number | null;
  onReady: () => void;
  settingsButton: ReactNode;
}) {
  const count = quiz.questions.length;
  return (
    <div className="quiz-hello">
      <label className="sr-only" htmlFor="quiz-title">
        Quiz title
      </label>
      {/* The wrapper holds the same words, so the box grows with the name instead of cutting it off. */}
      <span className={`quiz-hello-title${title.value.length > 36 ? ' is-long' : ''}`} data-text={title.value}>
        <textarea
          id="quiz-title"
          rows={1}
          title="Rename"
          value={title.value}
          maxLength={120}
          {...autoCapitals}
          onChange={(event) => title.onChange(event.target.value.replace(/\n/g, ' '))}
          onBlur={(event) => title.onCommit(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            title.onCommit(event.currentTarget.value);
            event.currentTarget.blur();
          }}
        />
      </span>
      <p className="quiz-meta">
        <span>
          <b>{count}</b> {count === 1 ? 'question' : 'questions'}
        </span>
        {resumeAt !== null ? (
          <span>
            <b>Question {resumeAt}</b> where you stopped
          </span>
        ) : (
          quiz.best && (
            <span>
              <b>
                {quiz.best.correct}/{quiz.best.total}
              </b>{' '}
              your best
            </span>
          )
        )}
      </p>
      <div className="quiz-hello-actions">
        <button type="button" className="btn quiz-ready" onClick={onReady}>
          {resumeAt !== null ? 'Continue' : 'Ready'}
        </button>
        {settingsButton}
      </div>
    </div>
  );
}

const pic = (children: ReactNode) => (
  <svg className="quiz-option-pic" viewBox="0 0 120 54" aria-hidden="true" focusable="false">
    {children}
  </svg>
);
const word = (x: number, y: number, text: string, size: number) => (
  <text x={x} y={y} fontSize={size} className="mp-text mp-mid">
    {text}
  </text>
);
const numbers = (order: string, lift: readonly number[]) =>
  pic(
    [...order].map((n, i) => (
      <g key={n}>
        <rect x={17 + i * 31} y={15 + lift[i]} width="24" height="24" className="mp-paper mp-edge" />
        {word(29 + i * 31, 32.5 + lift[i], n, 15)}
      </g>
    ))
  );

const PICTURES = {
  // One answer, marked right as soon as it is picked.
  each: pic(
    <>
      <rect x="14" y="15" width="92" height="24" className="mp-paper mp-edge" />
      {word(28, 32, 'B', 14)}
      <rect x="82" y="15" width="24" height="24" className="mp-right mp-edge" />
      <path d="M88 27.5l4.5 4.5 8-9" className="mp-mark" />
    </>
  ),
  // The paper handed back with a score.
  end: pic(
    <>
      {/* Taller than the frame, so it always runs off the bottom. */}
      <rect x="32" y="9" width="56" height="200" className="mp-paper mp-edge" />
      {word(60, 36, '4/5', 20)}
    </>
  ),
  shuffled: numbers('312', [-5, 5, -2]),
  ordered: numbers('123', [0, 0, 0])
};

type Option = { on: boolean; pick: () => void; title: string; hint: string; picture: keyof typeof PICTURES };

function OptionPair({ legend, options }: { legend: string; options: readonly Option[] }) {
  const id = useId();
  return (
    <fieldset className="quiz-options">
      <legend>{legend}</legend>
      <div className="quiz-option-row">
        {options.map((o, i) => (
          <label key={o.picture} className={`quiz-option c-violet${o.on ? ' is-on' : ''}`}>
            <input type="radio" name={id} className="quiz-option-input" checked={o.on} onChange={o.pick} aria-labelledby={`${id}-t${i}`} aria-describedby={`${id}-h${i}`} />
            {PICTURES[o.picture]}
            <span className="quiz-option-text">
              <span className="quiz-option-title" id={`${id}-t${i}`}>
                {o.title}
              </span>
              <span className="quiz-option-hint" id={`${id}-h${i}`}>
                {o.hint}
              </span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Tool({ icon, label, name, danger, open, onClick }: { icon: IconName; label: string; name: string; danger?: boolean; open?: boolean; onClick: () => void }) {
  return (
    <button type="button" className={`quiz-tool${danger ? ' is-danger' : ''}`} aria-label={name} title={name} aria-expanded={open} onClick={onClick}>
      <NavIcon name={icon} />
      <span>{label}</span>
    </button>
  );
}

/** The quiz's settings, on the sheet the questions come on: how it runs, then everything else you can do with it under More, closed until asked for. */
export function QuizSettings({
  panelRef,
  quiz,
  exam,
  onExam,
  shuffle,
  onShuffle,
  startOver,
  onEdit,
  onPrint,
  onDownload,
  onDelete,
  onClose
}: {
  panelRef: Ref<HTMLElement>;
  quiz: Quiz;
  exam: boolean;
  onExam: (on: boolean) => void;
  shuffle: boolean;
  onShuffle: (on: boolean) => void;
  /** Null when no answers would be lost. `asking` shows the question; it is also asked before a new order. */
  startOver: { asking: boolean; ask: () => void; confirm: () => void; cancel: () => void } | null;
  onEdit: () => void;
  onPrint: () => void;
  onDownload: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const moreId = useId();
  const [more, setMore] = useState(false);
  const [tool, setTool] = useState<'folder' | 'share' | 'delete' | null>(null);
  const toggle = (next: 'folder' | 'share' | 'delete') => setTool((now) => (now === next ? null : next));
  const folder = folderStore.useAll().find((f) => f.id === quiz.folderId);
  const slotRef = useRef<HTMLDivElement>(null);
  // What a button opened can land below the fold, so the page follows it down as it grows.
  useEffect(() => {
    const slot = slotRef.current;
    if (!more || !slot || typeof ResizeObserver === 'undefined') return;
    const follow = new ResizeObserver(() => slot.scrollIntoView({ block: 'nearest' }));
    follow.observe(slot);
    return () => follow.disconnect();
  }, [more]);

  return (
    <section className="quiz-paper on-paper is-settings" aria-label="Quiz settings" tabIndex={-1} ref={panelRef}>
      <div className="quiz-panel-head">
        <h3>Settings</h3>
        <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>
          Done
        </button>
      </div>
      <div className="quiz-option-pairs">
        <OptionPair
          legend="When do you see the answers?"
          options={[
            { on: !exam, pick: () => onExam(false), title: 'After each question', hint: 'See why right away', picture: 'each' },
            { on: exam, pick: () => onExam(true), title: 'At the end', hint: 'Like a real test', picture: 'end' }
          ]}
        />
        <OptionPair
          legend="What order are the questions in?"
          options={[
            { on: shuffle, pick: () => onShuffle(true), title: 'Shuffled', hint: 'Mixed every time', picture: 'shuffled' },
            { on: !shuffle, pick: () => onShuffle(false), title: 'In order', hint: 'As they were written', picture: 'ordered' }
          ]}
        />
      </div>
      {startOver &&
        (startOver.asking ? (
          <div className="quiz-panel-ask" role="group" aria-label="Start over?">
            <span>Start over? Your answers so far are cleared.</span>
            <button type="button" className="btn btn-primary btn-sm" onClick={startOver.confirm}>
              Start over
            </button>
            <button type="button" className="btn btn-link" autoFocus onClick={startOver.cancel}>
              Keep going
            </button>
          </div>
        ) : (
          <button type="button" className="quiz-panel-row" onClick={startOver.ask}>
            Start over
          </button>
        ))}
      <button type="button" className="quiz-panel-row" aria-expanded={more} aria-controls={moreId} onClick={() => setMore(!more)}>
        More
        <svg className="quiz-panel-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {/* Always there, so it can slide shut as well as open; out of reach while shut. */}
      <div id={moreId} className={`quiz-more${more ? ' is-open' : ''}`} inert={!more} aria-hidden={!more} ref={slotRef}>
        <div className="quiz-more-body">
          <div className="quiz-tools">
            <Tool icon="blanks" label="Edit" name="Edit questions" onClick={onEdit} />
            <Tool icon="folder" label={folder?.name ?? 'Folder'} name={folder ? `Folder: ${folder.name}` : 'Folder: none'} open={tool === 'folder'} onClick={() => toggle('folder')} />
            <Tool icon="link" label="Share" name="Share link" open={tool === 'share'} onClick={() => toggle('share')} />
            <Tool icon="print" label="Print" name="Print test" onClick={onPrint} />
            <Tool icon="download" label="Download" name="Download .csv" onClick={onDownload} />
            <Tool icon="trash" label="Delete" name="Delete quiz" danger open={tool === 'delete'} onClick={() => toggle('delete')} />
          </div>
          {tool === 'folder' && (
            <div className="quiz-panel-ask">
              <FolderPicker label="Keep in" value={quiz.folderId} onChange={(id) => quizStore.change(quiz.id, (q) => ({ ...q, folderId: id }))} />
            </div>
          )}
          {tool === 'share' && (
            <Suspense fallback={null}>
              <ShareLinkDialog item={{ kind: 'quiz', title: quiz.title, questions: quiz.questions }} onClose={() => setTool(null)} />
            </Suspense>
          )}
          {tool === 'delete' && (
            <div className="quiz-panel-ask">
              <span>Delete this quiz?</span>
              <button type="button" className="btn btn-outline btn-danger btn-sm" onClick={onDelete}>
                Delete
              </button>
              <button type="button" className="btn btn-link" autoFocus onClick={() => setTool(null)}>
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
