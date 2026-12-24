import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { asksQuestion, recallsDefinition } from '../../core/card-text';
import type { StudyCard } from '../../core/facts';
import { cardsInSection, checkRecall, recallSections, typingText, type RecallResult, type RecallSection } from '../../core/recall';
import type { AiSettings } from '../ai/connections';
import { useKeys } from '../ai/keyStore';
import {
  checkRecallWithAi,
  hasReadyAi,
  MAX_RECALL_WRITE_UP_CHARS,
  recalledFromVerdicts,
  recallSend,
  RECALL_VERDICTS,
  VERDICT_LABELS,
  type CardVerdict,
  type RecallVerdict
} from '../ai/recall';
import GameFrame, { GameDone } from './GameFrame';
import Markdown from './Markdown';
import Md from './Md';
import TypeOver, { typingScore } from './TypeOver';
import type { RecallDraft, RecallPhase } from '../studyStore';
import '../styles/modes.css';

type Props = {
  title: string;
  /** The set's notes, for the quick re-read and the section picker. */
  notes: string;
  cards: readonly StudyCard[];
  /** Best first-try share of terms recalled, as a percentage; null before the first check. */
  best: number | null;
  /** The first check of a sitting: what was recalled cold, before any re-reading. */
  onChecked: (result: RecallResult, check: 'local' | 'ai') => void;
  /** Start a flashcards pass with just these cards. */
  onStudyMissed: (cardIds: string[]) => void;
  /** The learner's AI connections; the check stays optional and local when absent. */
  ai?: AiSettings;
  /** An unfinished sitting left in this set, restored on open (#218). */
  draft?: RecallDraft | null;
  /** Keep the sitting's place with the set as it changes. */
  onDraftChange?: (draft: RecallDraft | null) => void;
  /** Back to the Study page. */
  onExit?: () => void;
};

type Phase = RecallPhase;

/** A heading's text as inline Markdown: "1. Cells" stays a title, not a list. */
const inlineTitle = (title: string) => title.replace(/^(\d+)([.)])(\s)/, '$1\\$2$3');

const wordCount = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** What the copy step shows: the part being recalled, or only the sentences still missing. */
const leftMarkdown = (cards: readonly StudyCard[]) =>
  cards.map((c) => `- ${recallsDefinition(c) && !asksQuestion(c) ? c.definition : c.context || `**${c.term}**: ${c.definition}`}`).join('\n');

/**
 * Recall, as a loop: pick a part of the notes, read it, type it out while it
 * is still on screen, then hide it and write everything you remember. Check,
 * re-read (and optionally type out) only what you left out, and write again
 * until nothing is left. Checked in the browser (core/recall.ts); nothing
 * typed is sent to the server.
 */
export default function Recall({ title, notes, cards, best, onChecked, onStudyMissed, ai, draft, onDraftChange, onExit }: Props) {
  useKeys();
  const sections = useMemo(() => recallSections(notes).filter((s) => cardsInSection(cards, s).length > 0), [notes, cards]);
  const picking = sections.length >= 2;
  // A saved sitting resumes where it was left, with two exceptions that must
  // not reopen as a fresh write: a checked/review sitting (its results cannot
  // be restored, so re-checking its text would record a duplicate first try)
  // and a saved section that no longer exists (continuing would silently
  // widen the scope to the whole note). Both reopen at picking, empty.
  // Headings can repeat, so a saved sitting is matched by its section's start
  // line as well as its title; an older draft without the line resumes only
  // when the title is unambiguous.
  const byTitle = draft?.sectionTitle ? sections.filter((s) => s.title === draft.sectionTitle) : [];
  const savedSection = draft?.sectionTitle
    ? (sections.find((s) => s.startLine === draft.sectionStartLine && s.title === draft.sectionTitle) ?? (byTitle.length === 1 ? byTitle[0]! : null))
    : null;
  const savedGone = Boolean(draft?.sectionTitle) && !savedSection;
  const savedChecked = draft?.phase === 'checked' || draft?.phase === 'review';
  const [phase, setPhase] = useState<Phase>(() => {
    if (!draft || savedGone || savedChecked) return picking ? 'pick' : 'read';
    if (draft.phase === 'pick') return picking ? 'pick' : 'read';
    return draft.phase;
  });
  const [section, setSection] = useState<RecallSection | null>(savedSection);
  const [text, setText] = useState(savedGone || savedChecked ? '' : (draft?.text ?? ''));
  // A resumed sitting keeps its round: how many checks it already had and
  // what they recalled, so a later round is not recorded as a first try
  // over every card. A draft reopening at picking starts the sitting over.
  /** Checks so far this sitting; the next write is round checks + 1. */
  const [checks, setChecks] = useState(() => (savedGone || savedChecked || draft?.phase === 'pick' ? 0 : (draft?.checks ?? 0)));
  const [recalled, setRecalled] = useState<string[]>(() => (savedGone || savedChecked || draft?.phase === 'pick' ? [] : (draft?.recalled ?? [])));

  // The callback identity changes every render (an inline prop), so it is kept
  // in a ref; depending on it directly would save on every render forever.
  const draftChangeRef = useRef(onDraftChange);
  draftChangeRef.current = onDraftChange;
  useEffect(() => {
    draftChangeRef.current?.({ sectionTitle: section?.title ?? null, ...(section ? { sectionStartLine: section.startLine } : {}), text, phase, checks, recalled });
  }, [phase, section, text, checks, recalled]);
  /** What was typed over the notes: practice with them on screen, never scored or saved. */
  const [copy, setCopy] = useState('');
  const [fresh, setFresh] = useState<string[]>([]);
  /** The optional AI check, shown only when the learner asks for it. */
  const [aiPhase, setAiPhase] = useState<'idle' | 'confirm' | 'running' | 'done' | 'error'>('idle');
  const [aiVerdicts, setAiVerdicts] = useState<CardVerdict[]>([]);
  const [aiError, setAiError] = useState('');
  const [aiLocal, setAiLocal] = useState<RecallResult | null>(null);
  const [overrides, setOverrides] = useState<Partial<Record<string, RecallVerdict>>>({});
  const [strict, setStrict] = useState(true);
  const aiAbort = useRef<AbortController | null>(null);
  useEffect(() => () => {
    const pending = aiAbort.current;
    aiAbort.current = null;
    pending?.abort();
  }, []);
  const aiReady = useMemo(() => hasReadyAi(ai), [ai]);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // Cancelling or closing the AI check removes the focused button; return focus to the write-up.
  useEffect(() => {
    if (phase === 'write' && aiPhase === 'idle') inputRef.current?.focus();
  }, [phase, aiPhase]);

  const scope = useMemo(() => cardsInSection(cards, section), [cards, section]);
  const left = scope.filter((c) => !recalled.includes(c.id));
  const byId = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards]);
  const name = section?.title ?? title;
  const aiSend = recallSend(text, section?.markdown ?? notes, left);
  // The copy step types over the whole part, or in later rounds only the sentences still missing.
  const leftKey = left.map((c) => c.id).join(' ');
  const copyText = useMemo(
    () => (phase !== 'copy' ? '' : typingText(checks > 0 ? leftMarkdown(left) : (section?.markdown ?? notes))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [phase, checks, leftKey, section, notes]
  );

  const reset = (next: Phase) => {
    setText('');
    setCopy('');
    setChecks(0);
    setRecalled([]);
    setFresh([]);
    setPhase(next);
  };
  const pick = (s: RecallSection | null) => {
    setSection(s);
    reset('read');
  };
  const write = () => {
    setText('');
    setPhase('write');
  };
  const typeOut = () => {
    setCopy('');
    setPhase('copy');
  };
  const finish = (recalledIds: readonly string[], check: 'local' | 'ai') => {
    const result: RecallResult = { recalled: [...recalledIds], missed: left.filter((c) => !recalledIds.includes(c.id)).map((c) => c.id) };
    if (checks === 0) onChecked(result, check);
    setRecalled((r) => [...r, ...result.recalled]);
    setFresh(result.recalled);
    setChecks((n) => n + 1);
    setAiPhase('idle');
    setAiLocal(null);
    setAiVerdicts([]);
    setOverrides({});
    setPhase('checked');
  };
  const check = () => {
    if (!text.trim()) return;
    finish(checkRecall(left, text).recalled, 'local');
  };
  /** Show exactly what an AI check would send; nothing leaves the browser yet. */
  const startAi = () => {
    if (!text.trim() || !aiReady) return;
    setAiLocal(checkRecall(left, text));
    setAiError('');
    setOverrides({});
    setAiPhase('confirm');
  };
  const sendAi = async () => {
    if (!aiLocal || !ai || aiAbort.current) return;
    const controller = new AbortController();
    aiAbort.current = controller;
    setAiPhase('running');
    try {
      const verdicts = await checkRecallWithAi({
        ai,
        cards: left,
        notes: section?.markdown ?? notes,
        text,
        sectionTitle: section?.title ?? null,
        signal: controller.signal
      });
      if (aiAbort.current !== controller || controller.signal.aborted) return;
      setAiVerdicts(verdicts);
      setAiPhase('done');
    } catch (error) {
      if (aiAbort.current !== controller) return;
      const message = controller.signal.aborted ? 'AI check cancelled.' : (error as Error).message;
      setAiError(`${message} Nothing was recorded; your local check is still here.`);
      setAiPhase('error');
    } finally {
      if (aiAbort.current === controller) aiAbort.current = null;
    }
  };
  const cancelAi = () => {
    const pending = aiAbort.current;
    aiAbort.current = null;
    pending?.abort();
    if (pending) {
      setAiError('AI check cancelled. Nothing was recorded; your local check is still here.');
      setAiPhase('error');
    } else {
      setAiPhase('idle');
    }
  };
  const applyAi = () => {
    finish(recalledFromVerdicts(left, aiVerdicts, overrides, strict), 'ai');
  };
  const continueLocal = (result: RecallResult) => finish(result.recalled, 'local');

  /** The first time through has three steps; later rounds count what has come back instead. */
  const frame = (children: ReactNode, at?: number) => (
    <GameFrame
      game="recall"
      onBack={onExit}
      options={null}
      steps={at !== undefined && checks === 0 ? { names: ['Read', 'Type it out', 'From memory'], at } : undefined}
      count={checks > 0 ? `${recalled.length} of ${scope.length} recalled` : undefined}
    >
      <section className={`recall is-${phase}`} aria-labelledby="recall-heading">
        {children}
      </section>
    </GameFrame>
  );

  if (phase === 'pick') {
    return frame(
      <>
        <h3 id="recall-heading" className="recall-ask">
          What do you want to recall?
        </h3>
        {best !== null && <p className="play-how">Best first try: {best}%.</p>}
        <ul className="recall-sections">
          <li>
            <button type="button" className="recall-section is-whole" onClick={() => pick(null)} autoFocus>
              <span className="recall-section-title">All of {title}</span>
              <span className="meta">{cards.length} terms</span>
            </button>
          </li>
          {sections.map((s) => (
            <li key={s.startLine}>
              <button type="button" className="recall-section" onClick={() => pick(s)}>
                <span className="recall-section-title">
                  <Md>{inlineTitle(s.title)}</Md>
                </span>
                <span className="meta">
                  {cardsInSection(cards, s).length} {cardsInSection(cards, s).length === 1 ? 'term' : 'terms'}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </>
    );
  }

  if (phase === 'read') {
    return frame(
      <>
        <h3 id="recall-heading" className="sr-only">
          Read it through
        </h3>
        <div className="play-paper recall-read" tabIndex={0} aria-label={`Notes: ${name}`}>
          <Markdown text={section?.markdown ?? notes} images terms />
        </div>
        <div className="play-foot">
          {picking && (
            <button type="button" className="btn play-quiet" onClick={() => reset('pick')}>
              Pick another part
            </button>
          )}
          <button type="button" className="btn play-quiet" onClick={write}>
            Skip to memory
          </button>
          <button type="button" className="btn play-main" autoFocus onClick={typeOut}>
            Type it out
          </button>
        </div>
      </>,
      0
    );
  }

  if (phase === 'copy') {
    const { accuracy } = typingScore(copyText, copy);
    const done = copyText.length > 0 && copy.length >= copyText.length;
    return frame(
      <>
        <h3 id="recall-heading" className="sr-only">
          {done ? 'Typed out. Now hide it.' : checks > 0 ? `Type out the ${left.length} you left out` : 'Type over your notes'}
        </h3>
        <TypeOver text={copyText} value={copy} onChange={setCopy} onSubmit={write} label="Type the notes out" autoFocus />
        <div className="play-foot">
          <span className="play-foot-text" aria-live="polite">
            {done ? `Done · ${accuracy}% right` : copy ? `${Math.round((copy.length / copyText.length) * 100)}% typed · ${accuracy}% right` : 'Type over the grey text'}
          </span>
          <button type="button" className={`btn ${done ? 'play-main' : 'play-quiet'}`} onClick={write} autoFocus={done}>
            Hide it and write from memory
          </button>
        </div>
      </>,
      1
    );
  }

  if (phase === 'write') {
    return frame(
      <>
        <h3 id="recall-heading" className="sr-only">
          {checks > 0 ? `Write the ${left.length} you left out` : 'Write it from memory'}
        </h3>
        <textarea
          ref={inputRef}
          aria-label="Everything you remember"
          className="play-paper recall-input"
          value={text}
          rows={10}
          autoFocus
          spellCheck
          readOnly={aiPhase !== 'idle'}
          placeholder={checks === 0 ? `Write everything you remember about ${name}. Lists, sentences and half-remembered words all count.` : `Write the ${left.length} you left out. What you already recalled still counts.`}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              if (aiPhase === 'idle') check();
            }
          }}
        />
        {!aiReady && aiPhase === 'idle' && (
          <p className="play-fine">
            The check looks for each term in what you wrote. <a href="#/settings/ai">Connect an AI</a> if you also want it to read for meaning.
          </p>
        )}
        {aiPhase === 'idle' && (
          <div className="play-foot">
            <span className="play-foot-text" aria-live="polite">
              {wordCount(text)} {wordCount(text) === 1 ? 'word' : 'words'}
            </span>
            {aiReady && (
              <button type="button" className="btn play-quiet" disabled={!text.trim()} onClick={startAi}>
                Check with AI
              </button>
            )}
            <button type="button" className="btn play-main" disabled={!text.trim()} onClick={check}>
              Check what I recalled
            </button>
          </div>
        )}
        {aiPhase === 'confirm' && aiLocal && (
          <div className="play-sheet ai-check" role="region" aria-label="AI accuracy check">
            <h4 className="card-title">Send an AI accuracy check?</h4>
            <p>Only this leaves your browser, once you press Send:</p>
            <ul className="ai-send">
              <li>
                {aiSend.truncated
                  ? `Your write-up: ${aiSend.words} of ${aiSend.totalWords} words (the check reads the first ${MAX_RECALL_WRITE_UP_CHARS} characters)`
                  : `Your write-up: ${aiSend.words} ${aiSend.words === 1 ? 'word' : 'words'}`}
              </li>
              <li>
                Notes for {name}: {aiSend.noteWords} words
              </li>
              <li>
                {aiSend.cards} cards in this part: {left.map((c) => c.term).join(', ')}
              </li>
            </ul>
            <p className="meta">No other set, notes, progress or AI key is sent. Nothing is recorded until you confirm the verdicts.</p>
            <div className="btn-row">
              <button type="button" className="btn play-main" onClick={() => void sendAi()} autoFocus>
                Send to AI
              </button>
              <button type="button" className="btn play-quiet" onClick={cancelAi}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {aiPhase === 'running' && (
          <div className="play-sheet ai-check" role="status">
            <p>Checking your write-up with AI…</p>
            <button type="button" className="btn play-quiet" onClick={cancelAi}>
              Stop checking
            </button>
          </div>
        )}
        {aiPhase === 'error' && aiLocal && (
          <div className="play-sheet ai-check" role="alert">
            <p>{aiError}</p>
            <p className="meta">
              Your local check marked {aiLocal.recalled.length} of {left.length} as mentioned. Nothing was recorded.
            </p>
            <div className="btn-row">
              <button type="button" className="btn play-main" onClick={() => continueLocal(aiLocal)}>
                Use my local result
              </button>
              <button type="button" className="btn play-quiet" onClick={() => void sendAi()}>
                Try AI again
              </button>
              <button type="button" className="btn play-quiet" onClick={cancelAi}>
                Keep writing
              </button>
            </div>
          </div>
        )}
        {aiPhase === 'done' && (
          <div className="play-sheet ai-check" role="region" aria-label="AI accuracy check verdicts">
            <h4 className="card-title">AI verdicts, for you to confirm</h4>
            <p className="meta">
              Local check: your write-up mentioned {aiLocal?.recalled.length ?? 0} of {left.length}. AI verdicts are advisory and untrusted; override any
              you disagree with. Nothing has been recorded yet.
            </p>
            <ul className="ai-verdicts">
              {left.map((card) => {
                const verdict = aiVerdicts.find((v) => v.cardId === card.id);
                const shown = overrides[card.id] ?? verdict?.verdict ?? 'missing';
                const mentioned = aiLocal?.recalled.includes(card.id) ?? false;
                return (
                  <li key={card.id}>
                    <div className="ai-verdict-head">
                      <strong>{card.term}</strong>
                      <span className="meta">Local: {mentioned ? 'mentioned' : 'not mentioned'}</span>
                      <label className="meta">
                        AI verdict for {card.term}
                        <select
                          value={shown}
                          onChange={(event) => setOverrides((current) => ({ ...current, [card.id]: event.target.value as RecallVerdict }))}
                        >
                          {RECALL_VERDICTS.map((value) => (
                            <option key={value} value={value}>
                              {VERDICT_LABELS[value]}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    {verdict && <p className="ai-evidence">{verdict.evidence}</p>}
                  </li>
                );
              })}
            </ul>
            <label className="check">
              <input type="checkbox" checked={strict} onChange={(event) => setStrict(event.target.checked)} />
              Only fully accurate answers count as recalled
            </label>
            <div className="btn-row">
              <button type="button" className="btn play-main" onClick={applyAi} autoFocus>
                Confirm and record
              </button>
              <button type="button" className="btn play-quiet" onClick={cancelAi}>
                Cancel, nothing recorded
              </button>
            </div>
          </div>
        )}
      </>,
      2
    );
  }

  if (phase === 'review') {
    return frame(
      <>
        <h3 id="recall-heading" className="recall-ask is-small">
          Re-read the {left.length} you left out
        </h3>
        <ul className="play-paper recall-left">
          {left.map((c) => (
            <li key={c.id}>
              {/* The sentence as written in the notes, term in bold, reads better than a blanked prompt. */}
              {c.context ? (
                <Md>{c.context}</Md>
              ) : (
                <>
                  <strong>
                    <Md>{c.term}</Md>
                  </strong>{' '}
                  · <Md>{c.definition}</Md>
                </>
              )}
            </li>
          ))}
        </ul>
        <div className="play-foot">
          <button type="button" className="btn play-quiet" onClick={() => setPhase('read')}>
            Read the whole {section ? 'part' : 'note'} again
          </button>
          <button type="button" className="btn play-quiet" onClick={typeOut}>
            Type them out first
          </button>
          <button type="button" className="btn play-main" autoFocus onClick={write}>
            Hide it and rewrite
          </button>
        </div>
      </>
    );
  }

  const total = scope.length;
  const got = recalled.length;
  const percent = total ? Math.round((got / total) * 100) : 0;
  const done = left.length === 0;
  return frame(
    <GameDone
      big={`${got} / ${total}`}
      titleId="recall-heading"
      well={got * 2 >= total}
      title={
        done
          ? checks === 1
            ? 'You recalled every term.'
            : `Everything recalled, in ${checks} rounds.`
          : checks === 1
            ? `You recalled ${percent}% of the terms.`
            : `${fresh.length} more this round. ${left.length} to go.`
      }
      actions={
        done ? (
          <button type="button" className="btn quiz-ready" autoFocus onClick={() => (picking ? reset('pick') : pick(null))}>
            {picking ? 'Recall another part' : 'Start over'}
          </button>
        ) : (
          <>
            <button type="button" className="btn quiz-ready" autoFocus onClick={() => setPhase('review')}>
              Show what's left
            </button>
            <button type="button" className="btn quiz-settings-button" onClick={() => onStudyMissed(left.map((c) => c.id))}>
              Study them as flashcards
            </button>
          </>
        )
      }
    >
      {got > 0 && (
        <>
          <h4 className="play-missed-title">Recalled</h4>
          <ul className="recall-hits">
            {recalled.map((id) => (
              <li key={id} className={fresh.includes(id) && checks > 1 ? 'is-new' : undefined}>
                <Md>{byId.get(id)?.term ?? ''}</Md>
                {fresh.includes(id) && checks > 1 && <span className="sr-only"> (new this round)</span>}
              </li>
            ))}
          </ul>
        </>
      )}
      <details className="recall-own">
        <summary>What you wrote</summary>
        <p className="recall-text">{text}</p>
      </details>
    </GameDone>
  );
}
