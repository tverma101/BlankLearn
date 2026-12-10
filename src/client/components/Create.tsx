import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchCards } from '../api';
import { cardsFromReply, cardsSoFar, estimateTokens, formatTokens, systemPrompt } from '../ai/chat';
import { modelInfo, resolveChoice, type AiChoice, type AiSettings } from '../ai/connections';
import {
  costNeedsConfirmation,
  DEFAULT_COST_WARN_USD,
  DEFAULT_OUTPUT_TOKENS,
  estimateContext,
  estimateLine,
  formatCost,
  overageMessage,
  type ContextEstimate
} from '../ai/context';
import {
  COUNTS,
  createPrompt,
  creationTitle,
  EMPTY_CREATE,
  kindInfo,
  KINDS,
  loadCreations,
  newCreation,
  notesFromReply,
  saveCreations,
  type CreateKind,
  type CreateState,
  type Creation
} from '../ai/create';
import {
  prepareStudyMaterial,
  repairPrompt,
  STUDY_MODE_LABELS,
  STUDY_MODES,
  type PrepareReport,
  type StudyMode
} from '../ai/prepare';
import { referenceBlock, type AiReference } from '../ai/references';
import { getApiKey, useKeys } from '../ai/keyStore';
import { AiError, streamChat } from '../ai/providers';
import { copyText } from '../exportAnki';
import type { CardPair } from '../cardIO';
import { summarize, today } from '../progress';
import { loadProgress } from '../studyStore';
import { AddConnection, isReady, KeyForm } from './AiConnections';
import CardEditor, { type EditorSet } from './CardEditor';
import Markdown from './Markdown';
import Combobox from './Combobox';
import ModelPicker from './ModelPicker';
import PrivacyNote from './PrivacyNote';
import ReferencePicker from './ReferencePicker';

const readinessKey = (notes: string, modes: readonly StudyMode[]) => JSON.stringify([modes, notes]);

type Props = {
  sets: readonly EditorSet[];
  /** A set to work from, when the learner came here from that set. */
  startSetId: string | null;
  ai: AiSettings;
  maxOutputTokens?: number;
  costWarnUsd?: number;
  onAiChange: (ai: AiSettings) => void;
  onManage: () => void;
  onPrivacy: () => void;
  onCreateSet: (cards: CardPair[], title: string) => void;
  onAddCards: (setId: string, cards: CardPair[]) => void;
  onCreateNotes: (markdown: string) => void;
};

/**
 * Create with AI: pick what to make and what from, then check the result and
 * save it as a set. The learner's own AI does the writing; BlankLearn turns
 * it into something to study.
 */
export default function Create({ sets, startSetId, ai, maxOutputTokens = DEFAULT_OUTPUT_TOKENS, costWarnUsd = DEFAULT_COST_WARN_USD, onAiChange, onManage, onPrivacy, onCreateSet, onAddCards, onCreateNotes }: Props) {
  const initial = useRef<Creation[] | null>(null);
  if (initial.current === null) initial.current = loadCreations();
  const [creations, setCreations] = useState<Creation[]>(initial.current);
  const [creationId, setCreationId] = useState<string | null>(initial.current[0]?.id ?? null);
  const [state, setState] = useState<CreateState>(() => {
    const saved = initial.current?.[0]?.state ?? EMPTY_CREATE;
    const setId = startSetId ?? saved.setId;
    return { ...saved, setId: setId && sets.some((s) => s.id === setId) ? setId : null };
  });
  const [streaming, setStreaming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const [refine, setRefine] = useState('');
  const [copied, setCopied] = useState(false);
  const [confirmCost, setConfirmCost] = useState(false);
  // Readiness belongs to the exact notes and modes it checked, so it never shows for another reply or creation.
  const [prepared, setPrepared] = useState<{ key: string; report: PrepareReport } | null>(null);
  const [repairing, setRepairing] = useState(false);
  const [references, setReferences] = useState<AiReference[]>([]);
  const abort = useRef<AbortController | null>(null);
  const activeRun = useRef<object | null>(null);
  useKeys();

  const resolved = resolveChoice(ai);
  const choice: AiChoice | null = resolved ? { connectionId: resolved.connection.id, model: resolved.model } : null;
  const ready = resolved ? isReady(resolved.connection, getApiKey(resolved.connection.id)) : false;
  const set = sets.find((s) => s.id === state.setId) ?? null;
  const kind = kindInfo(state.kind);
  const result = [...state.turns].reverse().find((t) => t.role === 'assistant')?.content ?? null;
  const shown = streaming ?? result;
  const modes = state.modes?.length ? state.modes : STUDY_MODES;
  const resultNotes = result === null ? null : notesFromReply(result);
  const readyKey = resultNotes === null ? null : readinessKey(resultNotes, modes);
  const preparing = prepared && prepared.key === readyKey ? prepared.report : null;
  const cards = useMemo(() => (kind.makesCards && shown ? (streaming !== null ? cardsSoFar(shown) : cardsFromReply(shown)) : []), [kind.makesCards, shown, streaming]);
  const noteTokens = set ? estimateTokens(set.sourceMarkdown) : 0;
  const nextPrompt = createPrompt({ kind: state.kind, count: state.count, topic: state.topic, notesTitle: set?.title ?? null, modes, references });
  const createSystem = `${systemPrompt(set ? { title: set.title, sourceMarkdown: set.sourceMarkdown } : null)}${references.length ? `\n\n${referenceBlock(references)}` : ''}`;
  const estimate: ContextEstimate | null = resolved
    ? estimateContext({
        system: createSystem,
        messages: [...state.turns, { role: 'user', content: nextPrompt }],
        maxOutputTokens,
        info: modelInfo(resolved.connection, resolved.model),
        sections: [
          ...references.map((reference) => ({ kind: 'reference' as const, label: reference.title, text: reference.text })),
          ...(set ? [{ kind: 'notes' as const, label: set.title, text: set.sourceMarkdown }] : [])
        ]
      })
    : null;

  useEffect(() => {
    if (creationId) {
      setCreations((list) =>
        list.map((c) => (c.id === creationId ? { ...c, title: creationTitle(state), updatedAt: Date.now(), state } : c))
      );
    } else if (state.turns.length || state.topic.trim() || state.setId) {
      const made = newCreation(state);
      setCreationId(made.id);
      setCreations((list) => [made, ...list].slice(0, 40));
    }
  }, [state, creationId]);
  useEffect(() => {
    const saved = saveCreations(creations);
    setStorageWarning(saved.ok ? null : saved.error);
  }, [creations]);
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => setConfirmCost(false), [state.kind, state.count, state.topic, state.setId, state.turns.length]);
  useEffect(() => {
    if (startSetId && sets.some((s) => s.id === startSetId)) setState((s) => ({ ...s, setId: startSetId }));
  }, [startSetId, sets]);

  // A saved or reopened complete set is checked again locally (no AI request), so Save comes back when it is valid.
  const needsCheck = state.kind === 'complete' && streaming === null && resultNotes !== null && readyKey !== null && preparing === null;
  useEffect(() => {
    if (!needsCheck || resultNotes === null || readyKey === null) return;
    const controller = new AbortController();
    prepareStudyMaterial(resultNotes, modes, controller.signal).then(
      (report) => {
        if (!controller.signal.aborted) setPrepared({ key: readyKey, report });
      },
      () => {}
    );
    return () => controller.abort();
    // `readyKey` already covers `modes` and `resultNotes`.
  }, [needsCheck, readyKey]);

  const update = (patch: Partial<CreateState>) => setState((s) => ({ ...s, ...patch }));

  const run = async (turns: CreateState['turns'], allowRepair = true) => {
    if (!resolved || streaming !== null) return;
    setState((s) => ({ ...s, turns }));
    setError(null);
    setCopied(false);
    setPrepared(null);
    setStreaming('');
    const controller = new AbortController();
    abort.current = controller;
    const token = {};
    activeRun.current = token;
    const current = () => activeRun.current === token;
    let reply = '';
    try {
      for await (const chunk of streamChat(
        {
          provider: resolved.connection.type,
          model: resolved.model,
          apiKey: getApiKey(resolved.connection.id),
          baseUrl: resolved.connection.baseUrl,
          system: createSystem,
          messages: turns,
          maxTokens: maxOutputTokens
        },
        controller.signal
      )) {
        reply += chunk;
        setStreaming(reply);
      }
      const content = reply || '(empty reply)';
      const nextTurns: CreateState['turns'] = [...turns, { role: 'assistant', content }];
      if (current()) setState((s) => ({ ...s, turns: nextTurns }));
      if (kind.id === 'complete' && current()) {
        // The same text the result shows, so this readiness matches the local re-check's key.
        const notes = notesFromReply(content);
        const report = await prepareStudyMaterial(notes, modes, controller.signal);
        if (!current()) return;
        setPrepared({ key: readinessKey(notes, modes), report });
        if (!report.ok && allowRepair && report.error) {
          setRepairing(true);
          await run([...nextTurns, { role: 'user', content: repairPrompt(report.error) }], false);
          // The repair run has its own token, so this run is no longer current(); always clear the flag.
          setRepairing(false);
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        if (current() && reply) setState((s) => ({ ...s, turns: [...turns, { role: 'assistant', content: reply }] }));
      } else if (current()) {
        setError(err instanceof AiError ? err.message : 'The request failed. Please try again.');
      }
    } finally {
      if (abort.current === controller) abort.current = null;
      if (current()) {
        activeRun.current = null;
        setStreaming(null);
      }
    }
  };

  const create = async () => {
    if (estimate && costNeedsConfirmation(estimate, costWarnUsd) && !confirmCost) {
      setConfirmCost(true);
      return;
    }
    let missed: CardPair[] = [];
    if (state.kind === 'tricks' && set) {
      const progress = loadProgress(set.id);
      try {
        const { cards: all } = await fetchCards({ sourceMarkdown: set.sourceMarkdown, edits: progress.edits });
        missed = summarize(progress, all, today()).mostMissed.map(({ card }) => ({ term: card.term, definition: card.definition }));
      } catch {
        missed = [];
      }
    }
    const fresh = newCreation({ ...state, turns: [] });
    setCreationId(fresh.id);
    setCreations((list) => [fresh, ...list].slice(0, 40));
    void run([
      {
        role: 'user',
        content: createPrompt({ kind: state.kind, count: state.count, topic: state.topic, notesTitle: set?.title ?? null, missed, modes, references })
      }
    ]);
  };

  const openCreation = (creation: Creation) => {
    abort.current?.abort();
    activeRun.current = null;
    setStreaming(null);
    setCreationId(creation.id);
    setState(creation.state);
    setRefine('');
    setError(null);
    setCopied(false);
    setPrepared(null);
    setRepairing(false);
  };

  const startFresh = () => {
    abort.current?.abort();
    activeRun.current = null;
    setStreaming(null);
    setCreationId(null);
    setState({ ...EMPTY_CREATE, setId: set?.id ?? null, modes: [...modes] });
    setRefine('');
    setError(null);
    setCopied(false);
    setPrepared(null);
    setRepairing(false);
  };

  // A saved set or an attached reference is a source on its own; the topic then only narrows it.
  const hasSource = Boolean(set) || references.some((reference) => reference.text.trim());
  const canCreate =
    ready &&
    streaming === null &&
    (hasSource || Boolean(state.topic.trim())) &&
    !estimate?.over &&
    (state.kind !== 'complete' || modes.length > 0);
  const title = set ? `${set.title} (${kind.label.toLowerCase()})` : state.topic.trim().split('\n')[0]?.slice(0, 60) || 'AI cards';

  return (
    <section className="create" aria-labelledby="create-heading">
      <h2 id="create-heading" className="page-title">
        Create with AI
      </h2>

      {creations.length > 0 && (
        <div className="create-recent" aria-label="Recent creations">
          <span className="meta">Recent</span>
          <div className="create-recent-list">
            {creations.slice(0, 6).map((creation) => (
              <button
                key={creation.id}
                type="button"
                className={`create-recent-item${creation.id === creationId ? ' is-active' : ''}`}
                aria-current={creation.id === creationId ? 'true' : undefined}
                title={creation.title}
                onClick={() => openCreation(creation)}
              >
                {creation.title}
              </button>
            ))}
          </div>
          <button type="button" className="btn btn-link btn-sm" onClick={startFresh} disabled={streaming !== null}>
            New
          </button>
        </div>
      )}

      {storageWarning && (
        <p className="alert alert-error" role="alert">
          {storageWarning}
        </p>
      )}

      {!resolved ? (
        <div className="create-connect card">
          <p>
            Connect your own AI account to make flashcards, study notes, practice questions and memory tricks from your notes or any
            topic. Everything else in BlankLearn works without it.
          </p>
          <AddConnection ai={ai} onChange={onAiChange} label="Connect:" />
          <p className="meta">
            <PrivacyNote kind="keys" onDetails={onPrivacy} />
          </p>
        </div>
      ) : (
        <form
          className="create-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (canCreate) void create();
          }}
        >
          <div className="create-line">
            <span className="create-word" id="make-label">
              Make
            </span>
            <div className="choice-cards" role="radiogroup" aria-labelledby="make-label">
              {KINDS.map((k) => (
                <label key={k.id} className={`choice-card${state.kind === k.id ? ' is-on' : ''}`}>
                  <input
                    type="radio"
                    name="create-kind"
                    className="sr-only"
                    checked={state.kind === k.id}
                    aria-describedby={`create-kind-${k.id}`}
                    onChange={() => update({ kind: k.id as CreateKind })}
                  />
                  <span className="choice-title">{k.label}</span>
                  <span className="choice-hint" id={`create-kind-${k.id}`} aria-hidden="true">
                    {k.hint}
                  </span>
                </label>
              ))}
            </div>
          </div>
          {state.kind === 'complete' && (
            <div className="create-line">
              <span className="create-word" id="modes-label">
                Modes
              </span>
              <div className="create-modes" role="group" aria-labelledby="modes-label">
                {STUDY_MODES.map((mode) => (
                  <label key={mode} className={`create-mode${modes.includes(mode) ? ' is-on' : ''}`}>
                    <input
                      type="checkbox"
                      className="sr-only"
                      checked={modes.includes(mode)}
                      onChange={() => {
                        const next = STUDY_MODES.filter((m) => (m === mode ? !modes.includes(m) : modes.includes(m)));
                        if (next.length) update({ modes: next });
                      }}
                    />
                    <span>{STUDY_MODE_LABELS[mode]}</span>
                  </label>
                ))}
              </div>
            </div>
          )}
          <div className="create-line">
            <label className="create-word" htmlFor="create-from">
              From
            </label>
            <Combobox
              id="create-from"
              className="create-from"
              options={[{ value: '', label: 'A topic or pasted text' }, ...sets.map((s) => ({ value: s.id, label: s.title, group: 'Your sets' }))]}
              value={state.setId ?? ''}
              onChange={(value) => update({ setId: value || null })}
            />
            {set && <span className="meta" title="Your notes go to the AI with the request">~{formatTokens(noteTokens)} tokens of notes</span>}
          </div>
          <ReferencePicker sets={sets} value={references} onChange={setReferences} />
          <label className="sr-only" htmlFor="create-topic">
            {hasSource ? 'Focus (optional)' : 'Topic or text'}
          </label>
          <textarea
            id="create-topic"
            className="feedback-input create-topic"
            rows={set ? 1 : 3}
            value={state.topic}
            placeholder={
              hasSource ? 'Focus on… (optional, e.g. “only chapter 2” or “the formulas”)' : 'A topic, like “the Krebs cycle”, or paste text to work from'
            }
            onChange={(event) => update({ topic: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                if (canCreate) void create();
              }
            }}
          />
          {!ready && <KeyForm key={resolved.connection.id} connection={resolved.connection} onManage={onManage} />}
          {estimate && (
            <p className="meta as-estimate">
              {estimateLine(estimate)} <span className="as-estimate-note">(estimate)</span>
            </p>
          )}
          {estimate?.over && (
            <p className="alert alert-error" role="alert">
              {overageMessage(estimate)}
            </p>
          )}
          {estimate && !estimate.over && costNeedsConfirmation(estimate, costWarnUsd) && (
            <p className="meta as-cost-warn" role="status">
              This creation could cost up to {formatCost(estimate.cost)}; your warning threshold is ${costWarnUsd.toFixed(2)}.{' '}
              {confirmCost ? 'Click Create anyway to confirm.' : 'Click Create again to confirm.'}
            </p>
          )}
          <div className="create-bar">
            {kind.makesCards && (
              <>
                <label className="sr-only" htmlFor="create-count">
                  How many
                </label>
                <select id="create-count" className="model-picker" value={state.count} onChange={(event) => update({ count: Number(event.target.value) })}>
                  {COUNTS.map((n) => (
                    <option key={n} value={n}>
                      {n} {state.kind === 'questions' ? 'questions' : 'cards'}
                    </option>
                  ))}
                </select>
              </>
            )}
            <ModelPicker ai={ai} value={choice} onChange={(next) => onAiChange({ ...ai, active: next })} onManage={onManage} />
            <span className="grow" />
            {streaming !== null ? (
              <button type="button" className="btn btn-outline" onClick={() => abort.current?.abort()}>
                Stop
              </button>
            ) : (
              <button type="submit" className="btn btn-primary" disabled={!canCreate}>
                {confirmCost ? 'Create anyway' : 'Create'}
              </button>
            )}
          </div>
        </form>
      )}

      {error && (
        <div className="alert alert-error" role="alert">
          <span>{error}</span>
          <div className="alert-actions">
            {state.turns.length > 0 && state.turns[state.turns.length - 1]?.role === 'user' && (
              <button type="button" className="btn btn-paper" onClick={() => void run(state.turns)}>
                Try again
              </button>
            )}
            <button type="button" className="btn btn-outline" onClick={onManage}>
              Check connection
            </button>
          </div>
        </div>
      )}

      {shown !== null && (
        <section className="create-result" aria-label="Result" aria-busy={streaming !== null}>
          <div className="create-result-head">
            <h3 className="pickup-head">
              {kind.makesCards ? `${cards.length} ${state.kind === 'questions' ? 'questions' : 'cards'}` : kind.label.toLowerCase()}
              {streaming !== null && <span className="meta"> · writing…</span>}
            </h3>
            {streaming === null && (
              <button
                type="button"
                className="btn btn-link"
                onClick={() => {
                  setState((s) => ({ ...s, turns: [] }));
                  setError(null);
                }}
              >
                Clear
              </button>
            )}
          </div>
          <div className="rule" aria-hidden="true" />
          {kind.makesCards ? (
            cards.length === 0 ? (
              <Markdown text={shown || '…'} />
            ) : (
              // One editor per request, kept from the first streamed row to the end so edits survive.
              <CardEditor
                key={state.turns.filter((t) => t.role === 'user').length}
                cards={cards}
                sets={sets}
                defaultSetId={set?.id ?? null}
                defaultTitle={title}
                onCreate={onCreateSet}
                onAdd={onAddCards}
                streaming={streaming !== null}
              />
            )
          ) : (
            <>              <Markdown text={state.kind === 'notes' || state.kind === 'complete' ? notesFromReply(shown) : shown} />
              {state.kind === 'complete' && streaming === null && (
                <section className="create-readiness" aria-label="Mode readiness">
                  {preparing ? (
                    <ul className="create-mode-report">
                      {preparing.modes.map((mode) => (
                        <li key={mode.mode} className={mode.ok ? 'is-ok' : 'is-bad'}>
                          <span aria-hidden="true">{mode.ok ? '✓' : '×'}</span> {STUDY_MODE_LABELS[mode.mode]}: {mode.detail}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="meta">{repairing ? 'The first result failed validation; repairing once…' : 'Checking every selected mode…'}</p>
                  )}
                  {preparing && !preparing.ok && (
                    <p className="alert alert-error" role="alert">
                      {preparing.error} Nothing has been saved.
                    </p>
                  )}
                </section>
              )}
              {streaming === null && (
                <div className="btn-row create-actions">
                  {(state.kind === 'notes' || (state.kind === 'complete' && preparing?.ok)) && (
                    <button type="button" className="btn btn-primary" onClick={() => onCreateNotes(notesFromReply(shown))}>
                      Save as set &amp; study
                    </button>
                  )}
                  <button
                    type="button" className="btn btn-link"
                    onClick={() => void copyText(state.kind === 'notes' || state.kind === 'complete' ? notesFromReply(shown) : shown).then((ok) => setCopied(ok))}
                  >
                    {copied ? 'Copied' : 'Copy'}
                  </button>
                </div>
              )}
            </>
          )}
          {streaming === null && result !== null && ready && (
            <form
              className="create-refine"
              onSubmit={(event) => {
                event.preventDefault();
                const ask = refine.trim();
                if (!ask) return;
                setRefine('');
                void run([
                  ...state.turns,
                  { role: 'user', content: `${ask}\n\nReply with the full updated result in the same format, nothing else.` }
                ]);
              }}
            >
              <label className="sr-only" htmlFor="create-refine">
                Change something
              </label>
              <input
                id="create-refine"
                className="text-input"
                value={refine}
                placeholder="Change something: “shorter definitions”, “add 5 on enzymes”, “simpler words”…"
                onChange={(event) => setRefine(event.target.value)}
              />
              <button type="submit" className="btn btn-outline" disabled={!refine.trim()}>
                Refine
              </button>
            </form>
          )}
        </section>
      )}
    </section>
  );
}
