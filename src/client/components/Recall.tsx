import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { recallsDefinition } from '../../core/card-text';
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
import Markdown from './Markdown';
import Md from './Md';
import TypeOver, { typingScore } from './TypeOver';
import type { RecallDraft, RecallPhase } from '../studyStore';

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
};

type Phase = RecallPhase;

/** A heading's text as inline Markdown: "1. Cells" stays a title, not a list. */
const inlineTitle = (title: string) => title.replace(/^(\d+)([.)])(\s)/, '$1\\$2$3');

const wordCount = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** What the copy step shows: the part being recalled, or only the sentences still missing. */
const leftMarkdown = (cards: readonly StudyCard[]) =>
  cards.map((c) => `- ${recallsDefinition(c) ? c.definition : c.context || `**${c.term}**: ${c.definition}`}`).join('\n');

/**
 * Recall, as a loop: pick a part of the notes, read it, type it out while it
 * is still on screen, then hide it and write everything you remember. Check,
 * re-read (and optionally type out) only what you left out, and write again
 * until nothing is left. Checked in the browser (core/recall.ts); nothing
 * typed is sent to the server.
 */
export default function Recall({ title, notes, cards, best, onChecked, onStudyMissed, ai, draft, onDraftChange }: Props) {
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
  const inputId = useId();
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

  if (phase === 'pick') {
    return (
      <section className="recall card sheet c-coral" aria-labelledby="recall-heading">
        <h3 id="recall-heading" className="card-title">
          What do you want to recall?
        </h3>
        <p className="meta">
          Pick a part of your notes. You'll read it once, hide it, write what you remember, then go over what you left out until nothing is left.
          {best !== null && <> Best first try: {best}%.</>}
        </p>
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
      </section>
    );
  }

  if (phase === 'read') {
    return (
      // Every step after picking takes the whole main pane (styles.css: .main:has(.recall.is-full)).
      <section className="recall card sheet c-coral is-full" aria-labelledby="recall-heading">
        <div className="to-head">
          <div className="to-head-text">
            <p className="recall-step meta">{checks ? 'Read it again' : 'Step 1 of 3 · Read'}</p>
            <h3 id="recall-heading" className="card-title">
              Read it through
            </h3>
            <p className="meta">
              {scope.length} {scope.length === 1 ? 'term' : 'terms'} to recall once it is hidden.{' '}
              {picking && (
                <button type="button" className="btn btn-link" onClick={() => reset('pick')}>
                  Pick another part
                </button>
              )}
            </p>
          </div>
          <div className="to-head-actions">
            <button type="button" className="btn btn-outline" onClick={write}>
              Skip to writing from memory
            </button>
            <button type="button" className="btn btn-primary" autoFocus onClick={typeOut}>
              Type it out
            </button>
          </div>
        </div>
        <div className="recall-read" tabIndex={0} aria-label={`Notes: ${name}`}>
          <div className="recall-read-text">
            <Markdown text={section?.markdown ?? notes} images />
          </div>
        </div>
      </section>
    );
  }

  if (phase === 'copy') {
    const later = checks > 0;
    const { right, accuracy } = typingScore(copyText, copy);
    const done = copyText.length > 0 && copy.length >= copyText.length;
    return (
      <section className="recall card sheet c-coral is-full is-typing" aria-labelledby="recall-heading">
        <div className="to-head">
          <div className="to-head-text">
            <p className="recall-step meta">{later ? `Round ${checks + 1} · Type it out` : 'Step 2 of 3 · Type it out'}</p>
            <h3 id="recall-heading" className="card-title">
              {done ? 'Typed out. Now hide it.' : later ? `Type out the ${left.length} you left out` : 'Type over your notes'}
            </h3>
            <p className="meta">Type each letter over the grey text. Mistakes turn red; Backspace fixes them. Symbols your keyboard lacks take any key.</p>
          </div>
          <div className="to-head-actions">
            <span className="meta" aria-live="polite">
              {done ? `Done · ${accuracy}% right` : copy ? `${Math.round((copy.length / copyText.length) * 100)}% typed · ${accuracy}% right` : `${copyText.length.toLocaleString('en')} characters`}
            </span>
            <button type="button" className={`btn ${done ? 'btn-primary' : 'btn-outline'}`} onClick={write} autoFocus={done}>
              Hide it and write from memory
            </button>
          </div>
        </div>
        <div className="meter recall-meter" aria-hidden="true">
          <div className="meter-fill" style={{ width: `${copyText.length ? (Math.min(copy.length, copyText.length) / copyText.length) * 100 : 0}%` }} />
        </div>
        <TypeOver text={copyText} value={copy} onChange={setCopy} onSubmit={write} label="Type the notes out" autoFocus />
      </section>
    );
  }

  if (phase === 'write') {
    const round = checks + 1;
    return (
      <section className="recall card sheet c-coral is-full" aria-labelledby="recall-heading">
        <div className="to-head">
          <div className="to-head-text">
            <p className="recall-step meta">{round === 1 ? 'Step 3 of 3 · From memory' : `Round ${round} · ${recalled.length} of ${scope.length} recalled`}</p>
            <h3 id="recall-heading" className="card-title">
              {round === 1 ? 'Write what you remember' : `Write the ${left.length} you left out`}
            </h3>
            <p className="meta">
              {round === 1
                ? `The notes are hidden now. Write down everything you remember about ${name}: terms, what they mean, how they connect.`
                : 'Only what was missing last time needs writing. What you already recalled still counts.'}
            </p>
          </div>
          {aiPhase === 'idle' && (
            <div className="to-head-actions">
              <span className="meta" aria-live="polite">
                {wordCount(text)} {wordCount(text) === 1 ? 'word' : 'words'}
              </span>
              {aiReady && (
                <button type="button" className="btn btn-outline" disabled={!text.trim()} onClick={startAi}>
                  Check with AI
                </button>
              )}
              <button type="button" className="btn btn-primary" disabled={!text.trim()} onClick={check}>
                Check what I recalled
              </button>
            </div>
          )}
        </div>
        <label className="sr-only" htmlFor={inputId}>
          Everything you remember
        </label>
        <textarea
          ref={inputRef}
          id={inputId}
          className="recall-input"
          value={text}
          rows={10}
          autoFocus
          spellCheck
          readOnly={aiPhase !== 'idle'}
          placeholder="Start anywhere. Lists, sentences and half-remembered words all count."
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              if (aiPhase === 'idle') check();
            }
          }}
        />
        {!aiReady && aiPhase === 'idle' && (
          <p className="meta">
            The check looks for each term in what you wrote. <a href="#/settings/ai">Connect an AI</a> if you also want it to read for meaning.
          </p>
        )}
        {aiPhase === 'confirm' && aiLocal && (
          <div className="ai-check" role="region" aria-label="AI accuracy check">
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
              <button type="button" className="btn btn-primary" onClick={() => void sendAi()} autoFocus>
                Send to AI
              </button>
              <button type="button" className="btn btn-link" onClick={cancelAi}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {aiPhase === 'running' && (
          <div className="ai-check" role="status">
            <p>Checking your write-up with AI…</p>
            <button type="button" className="btn btn-link" onClick={cancelAi}>
              Stop checking
            </button>
          </div>
        )}
        {aiPhase === 'error' && aiLocal && (
          <div className="ai-check" role="alert">
            <p>{aiError}</p>
            <p className="meta">
              Your local check marked {aiLocal.recalled.length} of {left.length} as mentioned. Nothing was recorded.
            </p>
            <div className="btn-row">
              <button type="button" className="btn btn-primary" onClick={() => continueLocal(aiLocal)}>
                Use my local result
              </button>
              <button type="button" className="btn btn-outline" onClick={() => void sendAi()}>
                Try AI again
              </button>
              <button type="button" className="btn btn-link" onClick={cancelAi}>
                Keep writing
              </button>
            </div>
          </div>
        )}
        {aiPhase === 'done' && (
          <div className="ai-check" role="region" aria-label="AI accuracy check verdicts">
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
              <button type="button" className="btn btn-primary" onClick={applyAi} autoFocus>
                Confirm and record
              </button>
              <button type="button" className="btn btn-link" onClick={cancelAi}>
                Cancel, nothing recorded
              </button>
            </div>
          </div>
        )}
      </section>
    );
  }

  if (phase === 'review') {
    return (
      <section className="recall card sheet c-coral is-full" aria-labelledby="recall-heading">
        <div className="to-head">
          <div className="to-head-text">
            <p className="recall-step meta">
              {recalled.length} of {scope.length} recalled
            </p>
            <h3 id="recall-heading" className="card-title">
              Re-read the {left.length} you left out
            </h3>
            <p className="meta">
              <button type="button" className="btn btn-link" onClick={() => setPhase('read')}>
                Read the whole {section ? 'part' : 'note'} again
              </button>
            </p>
          </div>
          <div className="to-head-actions">
            <button type="button" className="btn btn-outline" onClick={typeOut}>
              Type them out first
            </button>
            <button type="button" className="btn btn-primary" autoFocus onClick={write}>
              Hide it and rewrite
            </button>
          </div>
        </div>
        <ul className="recall-left">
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
      </section>
    );
  }

  const total = scope.length;
  const got = recalled.length;
  const percent = total ? Math.round((got / total) * 100) : 0;
  const done = left.length === 0;
  return (
    <section className="recall card sheet c-coral" aria-labelledby="recall-heading">
      <p className="display-num" role="status">
        {got} / {total}
      </p>
      <h3 id="recall-heading" className="card-title">
        {done
          ? checks === 1
            ? 'You recalled every term.'
            : `Everything recalled, in ${checks} rounds.`
          : checks === 1
            ? `You recalled ${percent}% of the terms.`
            : `${fresh.length} more this round. ${left.length} to go.`}
      </h3>
      {got > 0 && (
        <>
          <h4 className="recall-label">Recalled</h4>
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
      {!done && (
        <p className="meta">
          {left.length} {left.length === 1 ? 'term' : 'terms'} still to recall. Re-read just those when you're ready, then write again.
        </p>
      )}
      <details className="recall-own">
        <summary>What you wrote</summary>
        <p className="recall-text">{text}</p>
      </details>
      <div className="card-foot">
        <div className="btn-row">
          {done ? (
            <button type="button" className="btn btn-primary" autoFocus onClick={() => (picking ? reset('pick') : pick(null))}>
              {picking ? 'Recall another part' : 'Start over'}
            </button>
          ) : (
            <>
              <button type="button" className="btn btn-primary" autoFocus onClick={() => setPhase('review')}>
                Show what's left
              </button>
              <button type="button" className="btn btn-link" onClick={() => onStudyMissed(left.map((c) => c.id))}>
                Study them as flashcards
              </button>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
