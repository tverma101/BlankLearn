import { useEffect, useId, useRef, useState } from 'react';
import { AUTO_APPROVABLE, CANCELLED_RESULT, resultDetail, UNDO_MS, type ActionRecord, type AppTools, type AutoApproveTool } from '../ai/actions';
import { LIMIT_NOTE, runAgent, type ToolRunner } from '../ai/agent';
import { withContext, type AskContext } from '../ai/ask';
import {
  actionPrompt,
  CHAT_ACTIONS,
  cardsFromReply,
  cardsSoFar,
  estimateTokens,
  formatTokens,
  historyTurns,
  loadChatChoice,
  matchActions,
  saveChatChoice,
  systemPrompt,
  splitAtCards,
  type ChatActionId,
  type ChatMessage
} from '../ai/chat';
import {
  conversationTitle,
  conversationToMarkdown,
  formatStorage,
  loadConversations,
  newConversation,
  saveConversations,
  searchConversations,
  type Conversation
} from '../ai/conversations';
import { modelInfo, resolveChoice, toolSupport, type AiChoice, type AiSettings } from '../ai/connections';
import {
  costNeedsConfirmation,
  estimateContext,
  estimateLine,
  DEFAULT_COST_WARN_USD,
  DEFAULT_OUTPUT_TOKENS,
  formatCost,
  overageMessage,
  type ContextEstimate
} from '../ai/context';
import { referenceBlock, type AiReference } from '../ai/references';
import { getApiKey, useKeys } from '../ai/keyStore';
import { AiError, type AgentTurn } from '../ai/providers';
import { prepareCall, toolDefinitions, type ToolContext } from '../ai/tools';
import { fileStem, type CardPair } from '../cardIO';
import { downloadTextFile } from '../exportAnki';
import { AddConnection, isReady, KeyForm } from './AiConnections';
import ActionCard, { CardsPreview, type Decision, type PendingWrite } from './ActionCard';
import CardEditor, { type EditorSet } from './CardEditor';
import { PlusMenu, SlashList } from './ChatMenu';
import Markdown from './Markdown';
import ModelPicker from './ModelPicker';
import { useScrollFade } from './useScrollFade';
import PrivacyNote from './PrivacyNote';
import ReferencePicker from './ReferencePicker';
import { VisualHostContext, type VisualHost } from './visuals/context';

export type AskRequest = { id: number; text: string; setId: string | null; context?: AskContext };

type Props = {
  sets: readonly EditorSet[];
  /** The set on screen, attached by default. */
  contextSetId: string | null;
  ai: AiSettings;
  maxOutputTokens?: number;
  costWarnUsd?: number;
  onAiChange: (ai: AiSettings) => void;
  onManage: () => void;
  /** Opens Settings → About & privacy. */
  onPrivacy: () => void;
  onCreate: () => void;
  onCreateSet: (cards: CardPair[], title: string) => void;
  onAddCards: (setId: string, cards: CardPair[]) => void;
  /** What the AI's tools read and write, when the model can call tools. */
  tools?: AppTools;
  /** Writes the learner lets run without a card (Settings → AI); none by default. */
  autoApprove?: readonly AutoApproveTool[];
  onClose: () => void;
  /** A question asked from elsewhere in the app ("Explain this card"). */
  request: AskRequest | null;
};

/** Turns sent with each request: enough for a conversation, without resending a long history. */
const CONTEXT_TURNS = 20;

/**
 * Kept while the panel is closed, so closing and reopening (or moving
 * between screens) returns to the same draft, context and Undo buttons.
 */
const kept: { draft: string; context: AskContext | null } = { draft: '', context: null };
const undos = new Map<string, { until: number; run: () => boolean }>();
/** The conversation the panel was on when it closed, so reopening resumes it. */
let lastActiveId: string | null = null;

/** Text of a run's replies so far, one paragraph per step. */
const joinText = (parts: readonly string[]) => parts.filter((t) => t.trim()).join('\n\n');

/** A run that ended early: anything still waiting or running didn't happen. */
const settle = (actions: readonly ActionRecord[], why: string): ActionRecord[] =>
  actions.map((a) => (a.state === 'proposed' || a.state === 'running' ? { ...a, state: 'cancelled', detail: why } : a));

/**
 * Ask AI: a side panel on every screen for questions about what the learner
 * is studying. Replies can link straight to a set's flashcards, a test or
 * review, and cards in a reply can be saved into a set.
 */
export default function Assistant({ sets, contextSetId, ai, maxOutputTokens = DEFAULT_OUTPUT_TOKENS, costWarnUsd = DEFAULT_COST_WARN_USD, onAiChange, onManage, onPrivacy, onCreate, onCreateSet, onAddCards, tools, autoApprove = [], onClose, request }: Props) {
  const initial = useRef<{ threads: Conversation[]; activeId: string } | null>(null);
  if (initial.current === null) {
    const saved = loadConversations();
    const threads = saved.length ? saved : [newConversation()];
    const active = threads.find((c) => c.id === lastActiveId) ?? threads[0]!;
    initial.current = { threads, activeId: active.id };
  }
  const [threads, setThreads] = useState<Conversation[]>(initial.current.threads);
  const [activeId, setActiveId] = useState(initial.current.activeId);
  const active = threads.find((c) => c.id === activeId) ?? threads[0]!;
  const messages = active.messages;
  const [draft, setDraft] = useState(kept.draft);
  const [streaming, setStreaming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attachedId, setAttachedId] = useState<string>(active.setId ?? contextSetId ?? '');
  const [editing, setEditing] = useState<number | null>(null);
  const [choice, setChoice] = useState<AiChoice | null>(active.model ?? loadChatChoice());
  const [references, setReferences] = useState<AiReference[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [renameId, setRenameId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  /** Context from a study screen (a card, a missed answer), sent with the next message unless removed. */
  const [context, setContext] = useState<AskContext | null>(kept.context);
  /** Tool calls in the reply being written. */
  const [live, setLive] = useState<ActionRecord[]>([]);
  /** Writes waiting for the learner, by call id. */
  const [pending, setPending] = useState<Record<string, PendingWrite>>({});
  const [, setTick] = useState(0);
  const decide = useRef(new Map<string, (decision: Decision) => void>());
  const liveRef = useRef<ActionRecord[]>([]);
  const replyRef = useRef<string | null>(null);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  /** The + menu: closed, its study actions, or the sets "Attach notes" lists. */
  const [plus, setPlus] = useState<'closed' | 'actions' | 'notes'>('closed');
  const [slashActive, setSlashActive] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState<string | null>(null);
  const [confirmCost, setConfirmCost] = useState(false);
  const slashId = useId();
  const abort = useRef<AbortController | null>(null);
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fade = useScrollFade<HTMLDivElement>();
  useKeys();

  const resolved = resolveChoice(ai, choice);
  const ready = resolved ? isReady(resolved.connection, getApiKey(resolved.connection.id)) : false;
  const attached = sets.find((s) => s.id === attachedId) ?? null;

  // Picked for this chat but no longer usable (removed, or its connection switched off).
  const fellBack = Boolean(choice && resolved && resolved.connection.id !== choice.connectionId);

  const setMessages = (next: ChatMessage[] | ((list: ChatMessage[]) => ChatMessage[])) => {
    setThreads((list) =>
      list.map((conversation) => {
        if (conversation.id !== activeId) return conversation;
        const messages = typeof next === 'function' ? next(conversation.messages) : next;
        const title =
          conversation.title === 'New conversation' || conversation.title === 'Earlier conversation'
            ? conversationTitle(messages)
            : conversation.title;
        return { ...conversation, messages, title, updatedAt: Date.now() };
      })
    );
  };

  const asked = withContext(draft, context).trim();
  const useTools = Boolean(tools) && resolved ? toolSupport(resolved.connection, resolved.model) : false;
  const referenceContext = references.length ? `\n\n${referenceBlock(references)}` : '';
  const estimate: ContextEstimate | null = resolved
    ? estimateContext({
        system: `${systemPrompt(attached ? { title: attached.title, sourceMarkdown: attached.sourceMarkdown } : null, sets, useTools, true)}${referenceContext}`,
        messages: historyTurns([...messages, ...(asked ? [{ role: 'user' as const, content: asked, at: 0 }] : [])].slice(-CONTEXT_TURNS)),
        tools: useTools ? toolDefinitions() : undefined,
        maxOutputTokens,
        info: modelInfo(resolved.connection, resolved.model),
        sections: [
          ...(context ? [{ kind: 'context' as const, label: context.label, text: context.text }] : []),
          ...references.map((reference) => ({ kind: 'reference' as const, label: reference.title, text: reference.text })),
          ...(attached ? [{ kind: 'notes' as const, label: attached.title, text: attached.sourceMarkdown }] : [])
        ]
      })
    : null;

  useEffect(() => {
    lastActiveId = activeId;
  }, [activeId]);
  useEffect(() => {
    const saved = saveConversations(threads);
    setStorageWarning(saved.ok ? null : saved.error);
  }, [threads]);
  useEffect(() => setConfirmCost(false), [draft, context, attachedId, messages.length]);
  useEffect(() => saveChatChoice(choice), [choice]);
  useEffect(() => {
    if (!choice) return;
    setThreads((list) => list.map((c) => (c.id === activeId ? { ...c, model: choice } : c)));
  }, [choice, activeId]);
  useEffect(() => {
    kept.draft = draft;
    kept.context = context;
  }, [draft, context]);
  // Closing the panel mid-reply stops it, and keeps what it did so far in the transcript.
  useEffect(
    () => () => {
      if (replyRef.current === null) return;
      abort.current?.abort();
      const actions = settle(liveRef.current, 'Stopped: Ask AI was closed before this finished.');
      const stopped: ChatMessage = { role: 'assistant', content: `${replyRef.current}\n\n*(stopped)*`.trim(), at: Date.now(), ...(actions.length ? { actions } : {}) };
      const conversations = loadConversations();
      const id = activeIdRef.current;
      const current = conversations.find((c) => c.id === id);
      if (current) {
        const messages = [...messagesRef.current, stopped];
        saveConversations(
          conversations.map((c) =>
            c.id === id
              ? {
                  ...c,
                  messages,
                  title: c.title === 'New conversation' || c.title === 'Earlier conversation' ? conversationTitle(messages) : c.title,
                  updatedAt: Date.now()
                }
              : c
          )
        );
      }
      replyRef.current = null;
    },
    []
  );
  // Re-render when the next Undo runs out.
  useEffect(() => {
    const now = Date.now();
    const next = Math.min(...[...undos.values()].map((u) => u.until).filter((t) => t > now));
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setTick((n) => n + 1), next - now + 50);
    return () => clearTimeout(timer);
  });
  useEffect(() => inputRef.current?.focus(), []);
  useEffect(() => {
    if (contextSetId) setAttachedId(contextSetId);
  }, [contextSetId]);
  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [messages.length, streaming === null]);

  const setActions = (next: ActionRecord[]) => {
    liveRef.current = next;
    setLive(next);
  };
  /** Change one action wherever it is: in the reply being written or in the transcript. */
  const patchAction = (id: string, patch: Partial<ActionRecord>) => {
    if (liveRef.current.some((a) => a.id === id)) setActions(liveRef.current.map((a) => (a.id === id ? { ...a, ...patch } : a)));
    setMessages((list) => (list.some((m) => m.actions?.some((a) => a.id === id)) ? list.map((m) => (m.actions?.some((a) => a.id === id) ? { ...m, actions: m.actions.map((a) => (a.id === id ? { ...a, ...patch } : a)) } : m)) : list));
  };

  /**
   * Runs one tool call. Reads run at once. A write is shown as a card and
   * waits for the learner unless they turned on auto-approve for it; what it
   * runs is whatever they confirmed (cards edited, or moved to another set),
   * checked against the registry again.
   */
  const runner = (app: AppTools): ToolRunner => async (call, args, signal) => {
    const first = prepareCall(call.name, args, app);
    if (!first.ok) {
      setActions([...liveRef.current, { id: call.id, tool: call.name, summary: `Use ${call.name}`, write: false, state: 'failed', detail: first.error }]);
      return { error: first.error };
    }
    let prepared = first;
    const write = prepared.tool.permission === 'write';
    const ask = write && !autoApprove.includes(prepared.tool.name as AutoApproveTool);
    setActions([...liveRef.current, { id: call.id, tool: prepared.tool.name, summary: prepared.summary, write, state: ask ? 'proposed' : 'running' }]);
    if (ask) {
      setPending((p) => ({ ...p, [call.id]: { tool: prepared.tool.name, input: prepared.input } }));
      let decision: Decision;
      try {
        decision = await new Promise<Decision>((resolve, reject) => {
          decide.current.set(call.id, resolve);
          signal.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')), { once: true });
        });
      } finally {
        decide.current.delete(call.id);
        setPending(({ [call.id]: _, ...rest }) => rest);
      }
      if (!decision.ok) {
        patchAction(call.id, { state: 'cancelled' });
        return CANCELLED_RESULT;
      }
      const again = prepareCall(decision.tool, decision.input, app);
      if (!again.ok || !(AUTO_APPROVABLE as readonly string[]).includes(again.tool.name)) {
        const error = again.ok ? 'That action is not allowed.' : again.error;
        patchAction(call.id, { state: 'failed', detail: error });
        return { error };
      }
      prepared = again;
      patchAction(call.id, { state: 'running', tool: prepared.tool.name, summary: prepared.summary });
    }
    // The writes report what Undo needs; the model only sees the tool's result.
    const undo: { run?: () => boolean } = {};
    const context: ToolContext = {
      ...app,
      createSet: async (cards, title) => {
        const made = await app.createSet(cards, title);
        if (made.created) undo.run = () => app.undoCreate(made.setId);
        return made;
      },
      addCards: async (setId, cards) => {
        const added = await app.addCards(setId, cards);
        if (added.added) undo.run = () => app.undoAdd(setId, added.before, added.after);
        return added;
      },
      createNotesSet: async (markdown) => {
        const made = await app.createNotesSet(markdown);
        if (made.created) undo.run = () => app.undoCreate(made.setId);
        return made;
      }
    };
    try {
      const result = await prepared.tool.handler(prepared.input, context);
      const detail = resultDetail(prepared.tool.name, result);
      patchAction(call.id, { state: 'done', ...(detail ? { detail } : {}) });
      if (undo.run) undos.set(call.id, { until: Date.now() + UNDO_MS, run: undo.run });
      return result;
    } catch (err) {
      const error = err instanceof Error ? err.message : `${prepared.tool.name} failed.`;
      patchAction(call.id, { state: 'failed', detail: error });
      return { error };
    }
  };

  const undoAction = (id: string) => {
    const entry = undos.get(id);
    undos.delete(id);
    const ok = Boolean(entry && Date.now() < entry.until && entry.run());
    patchAction(id, ok ? { undone: true, detail: 'Undone.' } : { detail: "Couldn't undo: the set has changed since." });
  };

  const send = async (text: string, history: ChatMessage[] = messages, notes = attached) => {
    const content = text.trim();
    if (!content || streaming !== null || !resolved) return;
    const next: ChatMessage[] = [...history, { role: 'user', content, at: Date.now() }];
    setMessages(next);
    setDraft('');
    setError(null);
    setStreaming('');
    setActions([]);
    replyRef.current = '';
    const controller = new AbortController();
    abort.current = controller;
    const useTools = Boolean(tools) && toolSupport(resolved.connection, resolved.model);
    let done: string[] = [];
    let reply = '';
    const show = (value: string) => {
      reply = value;
      replyRef.current = value;
      setStreaming(value);
    };
    const finish = (body: string, actions: ActionRecord[]) => {
      replyRef.current = null;
      setActions([]);
      if (!body && !actions.length) return;
      setMessages((list) => [...list, { role: 'assistant', content: body, at: Date.now(), ...(actions.length ? { actions } : {}) }]);
    };
    try {
      const result = await runAgent(
        {
          provider: resolved.connection.type,
          model: resolved.model,
          apiKey: getApiKey(resolved.connection.id),
          baseUrl: resolved.connection.baseUrl,
          system: `${systemPrompt(notes ? { title: notes.title, sourceMarkdown: notes.sourceMarkdown } : null, sets, useTools, true)}${referenceContext}`,
          messages: historyTurns(next.slice(-CONTEXT_TURNS)),
          maxTokens: maxOutputTokens,
          ...(useTools ? { tools: toolDefinitions() } : {})
        },
        tools ? runner(tools) : async () => ({ error: 'No tools here.' }),
        controller.signal,
        {
          onText: (step) => show(joinText([...done, step])),
          onTurns: (turns: readonly AgentTurn[]) => {
            done = turns.flatMap((t) => (t.role === 'assistant' && t.content ? [t.content] : []));
            show(joinText(done));
          }
        }
      );
      const body = joinText([joinText(done), result.stopped === 'limit' ? `*${LIMIT_NOTE}*` : '']);
      finish(body || (liveRef.current.length ? '' : '(empty reply)'), liveRef.current);
    } catch (err) {
      const actions = settle(liveRef.current, 'Stopped before this finished.');
      if (err instanceof DOMException && err.name === 'AbortError') {
        finish(reply ? `${reply}\n\n*(stopped)*` : '', actions);
      } else {
        finish(reply, actions);
        setError(err instanceof AiError ? err.message : 'The request failed. Please try again.');
      }
    } finally {
      if (abort.current === controller) abort.current = null;
      replyRef.current = null;
      setStreaming(null);
    }
  };
  const sendRef = useRef(send);
  sendRef.current = send;

  // A question from elsewhere: put it in the box with its set and context as chips. Nothing is sent until the learner sends.
  const handled = useRef(0);
  useEffect(() => {
    if (!request || request.id === handled.current) return;
    handled.current = request.id;
    const notes = request.setId ? (sets.find((s) => s.id === request.setId) ?? null) : null;
    if (notes) setAttachedId(notes.id);
    setDraft(request.text);
    setContext(request.context ?? null);
    inputRef.current?.focus();
  }, [request, sets]);

  const canSend = ready && streaming === null && (draft.trim() !== '' || context !== null) && !estimate?.over;
  /**
   * What visuals in replies may use: saved progress for ```stats blocks, and
   * a follow-up to the AI when one doesn't draw. The draft is kept.
   */
  const visualHost: VisualHost = {
    ...(tools ? { data: { sets: tools.sets, progress: tools.progress, today: tools.today } } : {}),
    ...(streaming === null && resolved
      ? {
          onAsk: (text: string) => {
            const keep = draft;
            void send(text);
            setDraft(keep);
          }
        }
      : {})
  };

  const submit = () => {
    if (!canSend) return;
    if (estimate && costNeedsConfirmation(estimate, costWarnUsd) && !confirmCost) {
      setConfirmCost(true);
      return;
    }
    const text = withContext(draft, context);
    setContext(null);
    void send(text);
  };

  const lastUser = [...messages].reverse().find((m) => m.role === 'user');

  const actionCards = (actions: readonly ActionRecord[] | undefined) =>
    actions?.length ? (
      <div className="chat-actions">
        {actions.map((a) => {
          const undo = undos.get(a.id);
          return (
            <ActionCard
              key={a.id}
              action={a}
              pending={pending[a.id]}
              onDecide={(d) => decide.current.get(a.id)?.(d)}
              sets={sets}
              onUndo={undo && !a.undone && undo.until > Date.now() ? () => undoAction(a.id) : undefined}
            />
          );
        })}
      </div>
    ) : null;

  // "/" alone in the box opens the study actions; what follows filters them.
  const slashQuery = /^\/(\S*)$/.exec(draft)?.[1] ?? null;
  const slashItems = slashQuery === null ? [] : matchActions(slashQuery);
  const slashOpen = ready && slashQuery !== null && slashDismissed !== draft;
  const slashAt = Math.min(slashActive, Math.max(slashItems.length - 1, 0));

  /** An action fills the box with an editable request; nothing is sent until the learner sends. */
  const runAction = (id: ChatActionId) => {
    if (id === 'notes') {
      setDraft('');
      setPlus('notes');
      return;
    }
    setPlus('closed');
    setDraft(actionPrompt(id, Boolean(attached)));
    requestAnimationFrame(() => {
      const box = inputRef.current;
      if (!box) return;
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    });
  };
  const plusItems =
    plus === 'notes'
      ? sets.length
        ? sets.map((s) => ({ key: s.id, label: s.title }))
        : [{ key: '', label: 'No sets yet', hint: 'Create one first' }]
      : CHAT_ACTIONS.map((a) => ({ key: a.id, label: a.label, hint: a.hint }));

  const startNew = () => {
    abort.current?.abort();
    if (active.messages.length === 0 && active.title === 'New conversation') {
      setHistoryOpen(false);
      setEditing(null);
      setError(null);
      setContext(null);
      return;
    }
    if (threads.length >= 60) {
      setStorageWarning('There are too many conversations. Delete one before starting another.');
      return;
    }
    const made = newConversation({ setId: attachedId || null, model: choice });
    setThreads((list) => [made, ...list]);
    setActiveId(made.id);
    setDraft('');
    setAttachedId(made.setId ?? contextSetId ?? '');
    setEditing(null);
    setError(null);
    setContext(null);
    setHistoryOpen(false);
  };

  const switchTo = (id: string) => {
    const next = threads.find((c) => c.id === id);
    if (!next) return;
    abort.current?.abort();
    setActiveId(next.id);
    setChoice(next.model ?? loadChatChoice());
    setAttachedId(next.setId ?? contextSetId ?? '');
    setEditing(null);
    setError(null);
    setContext(null);
    setHistoryOpen(false);
    setRenameId(null);
    setDeleteId(null);
  };

  const commitRename = (id: string) => {
    const title = renameText.replace(/\s+/g, ' ').trim().slice(0, 80);
    if (title) setThreads((list) => list.map((c) => (c.id === id ? { ...c, title, updatedAt: Date.now() } : c)));
    setRenameId(null);
  };

  const removeConversation = (id: string) => {
    abort.current?.abort();
    const rest = threads.filter((c) => c.id !== id);
    const made = rest.length ? null : newConversation({ setId: attachedId || null, model: choice });
    const next = made ? [made, ...rest] : rest;
    setThreads(next);
    if (id === activeId) {
      const pick = next[0]!;
      setActiveId(pick.id);
      setChoice(pick.model ?? loadChatChoice());
      setAttachedId(pick.setId ?? contextSetId ?? '');
      setEditing(null);
      setError(null);
    }
    setDeleteId(null);
  };

  const exportConversation = (conversation: Conversation) => {
    const ok = downloadTextFile(`${fileStem(conversation.title)}.md`, conversationToMarkdown(conversation));
    setStorageWarning(ok ? null : 'The browser blocked the download.');
  };

  const visible = searchConversations(threads, query);

  return (
    <aside className="assistant" aria-labelledby="assistant-heading" onKeyDown={(event) => event.key === 'Escape' && onClose()}>
      <header className="as-head">
        <h2 id="assistant-heading" className="as-title">
          Ask AI
        </h2>
        <button
          type="button"
          className="btn btn-link"
          aria-expanded={historyOpen}
          onClick={() => setHistoryOpen((open) => !open)}
        >
          History
        </button>
        <button type="button" className="btn btn-link" onClick={startNew}>
          New chat
        </button>
        <button type="button" className="rail-toggle" onClick={onClose} aria-label="Close Ask AI" title="Close (Esc)">
          <span aria-hidden="true">×</span>
        </button>
      </header>

      {storageWarning && (
        <p className="alert alert-error as-storage" role="alert">
          {storageWarning}
        </p>
      )}

      {historyOpen && (
        <section className="as-history" aria-label="Conversations">
          <div className="as-history-head">
            <label className="sr-only" htmlFor="as-history-search">
              Search conversations
            </label>
            <input
              id="as-history-search"
              className="text-input"
              type="search"
              value={query}
              placeholder="Search conversations"
              onChange={(event) => setQuery(event.target.value)}
            />
            <span className="meta">
              {threads.length} · {formatStorage(JSON.stringify(threads).length * 2)}
            </span>
          </div>
          <ul className="as-history-list">
            {visible.length === 0 && <li className="as-menu-empty">No conversation matches</li>}
            {visible.map((conversation) => (
              <li key={conversation.id} className={`as-history-row${conversation.id === activeId ? ' is-active' : ''}`}>
                {renameId === conversation.id ? (
                  <form
                    className="as-history-rename"
                    onSubmit={(event) => {
                      event.preventDefault();
                      commitRename(conversation.id);
                    }}
                  >
                    <label className="sr-only" htmlFor={`as-rename-${conversation.id}`}>
                      Conversation name
                    </label>
                    <input
                      id={`as-rename-${conversation.id}`}
                      className="text-input"
                      value={renameText}
                      autoFocus
                      onChange={(event) => setRenameText(event.target.value)}
                    />
                    <button type="submit" className="btn btn-outline btn-sm">
                      Save
                    </button>
                    <button type="button" className="btn btn-link btn-sm" onClick={() => setRenameId(null)}>
                      Cancel
                    </button>
                  </form>
                ) : (
                  <>
                    <button
                      type="button"
                      className="as-history-open"
                      aria-current={conversation.id === activeId ? 'true' : undefined}
                      onClick={() => switchTo(conversation.id)}
                    >
                      <span className="as-history-title">{conversation.title}</span>
                      <span className="as-history-meta">
                        {new Date(conversation.updatedAt).toLocaleDateString()} · {conversation.messages.length} messages
                      </span>
                    </button>
                    <div className="as-history-actions">
                      <button
                        type="button"
                        className="btn btn-link btn-sm"
                        aria-label={`Rename ${conversation.title}`}
                        onClick={() => {
                          setRenameId(conversation.id);
                          setRenameText(conversation.title);
                        }}
                      >
                        Rename
                      </button>
                      <button
                        type="button"
                        className="btn btn-link btn-sm"
                        aria-label={`Export ${conversation.title}`}
                        onClick={() => exportConversation(conversation)}
                      >
                        Export
                      </button>
                      {deleteId === conversation.id ? (
                        <>
                          <button
                            type="button"
                            className="btn btn-link btn-sm"
                            aria-label={`Confirm delete ${conversation.title}`}
                            onClick={() => removeConversation(conversation.id)}
                          >
                            Delete
                          </button>
                          <button type="button" className="btn btn-link btn-sm" onClick={() => setDeleteId(null)}>
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-link btn-sm"
                          aria-label={`Delete ${conversation.title}`}
                          onClick={() => setDeleteId(conversation.id)}
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <VisualHostContext.Provider value={visualHost}>
      <div ref={fade} className="as-log" aria-live="polite" aria-busy={streaming !== null}>
        {!resolved && (
          <div className="as-empty">
            <p>
              <PrivacyNote kind="keys" lead="Connect your own AI to ask about your notes." onDetails={onPrivacy} />
            </p>
            <AddConnection ai={ai} onChange={onAiChange} label="Connect:" />
          </div>
        )}
        {resolved && messages.length === 0 && streaming === null && (
          <div className="as-empty">
            <p className="meta as-hint">
              {attached ? `Ask about “${attached.title}”` : 'Ask about what you study'}, type / for study actions, or{' '}
              <button type="button" className="btn btn-link" onClick={onCreate}>
                create a set
              </button>
              .
            </p>
          </div>
        )}
        {messages.map((m, i) => {
          const cards = m.role === 'assistant' ? cardsFromReply(m.content) : [];
          const split = splitAtCards(m.content);
          return (
            <article key={`${m.at}-${i}`} className={`chat-msg is-${m.role}`} aria-label={m.role === 'user' ? 'You' : 'AI'}>
              {actionCards(m.actions)}
              {m.role === 'user' ? (
                <p className="chat-user-text">{m.content}</p>
              ) : cards.length >= 2 ? (
                split.before && <Markdown text={split.before} />
              ) : (
                m.content && <Markdown text={m.content} />
              )}
              {cards.length >= 2 &&
                (editing === i ? (
                  <CardEditor
                    cards={cards}
                    sets={sets}
                    defaultSetId={attached?.id ?? null}
                    defaultTitle={attached ? `${attached.title} (AI cards)` : 'AI cards'}
                    onCreate={(pairs, title) => {
                      setEditing(null);
                      onCreateSet(pairs, title);
                    }}
                    onAdd={(setId, pairs) => {
                      setEditing(null);
                      onAddCards(setId, pairs);
                    }}
                  />
                ) : (
                  <CardsPreview cards={cards} onSave={() => setEditing(i)} />
                ))}
              {cards.length >= 2 && split.after && <Markdown text={split.after} />}
            </article>
          );
        })}
        {streaming !== null &&
          (() => {
            const sofar = cardsSoFar(streaming);
            const split = sofar.length >= 2 ? splitAtCards(streaming) : { before: streaming, after: '' };
            return (
              <article className="chat-msg is-assistant" aria-label="AI">
                {actionCards(live)}
                {split.before ? (
                  <Markdown text={split.before} live />
                ) : (
                  sofar.length < 2 && !Object.keys(pending).length && <p className="meta">{live.some((a) => a.state === 'running') ? 'Working…' : 'Thinking…'}</p>
                )}
                {sofar.length >= 2 && <CardsPreview cards={sofar} streaming />}
                {split.after && <Markdown text={split.after} live />}
              </article>
            );
          })()}
        {error && (
          <div className="alert alert-error" role="alert">
            <span>{error}</span>
            <div className="alert-actions">
              {lastUser && (
                <button
                  type="button"
                  className="btn btn-paper"
                  onClick={() => void send(lastUser.content, messages.slice(0, messages.lastIndexOf(lastUser)))}
                >
                  Try again
                </button>
              )}
              <button type="button" className="btn btn-outline" onClick={onManage}>
                Check connection
              </button>
            </div>
          </div>
        )}
        <div ref={endRef} />
      </div>
      </VisualHostContext.Provider>

      {resolved && (
        <form
          className="as-composer"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          {fellBack && (
            <p className="meta as-notice" role="status">
              The model picked for this chat isn't available any more, so it uses {resolved.connection.name} › {resolved.model}.
            </p>
          )}
          {!ready && <KeyForm key={resolved.connection.id} connection={resolved.connection} onManage={onManage} />}
          <ReferencePicker sets={sets} value={references} onChange={setReferences} label="Attach materials" />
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
              This send could cost up to {formatCost(estimate.cost)}; your warning threshold is ${costWarnUsd.toFixed(2)}.{' '}
              {confirmCost ? 'Click Send anyway to confirm.' : 'Click Send again to confirm.'}
            </p>
          )}
          {(attached || context) && (
            <ul className="as-chips" aria-label="Sent with your message">
              {attached && (
                <li className="as-chip" title={`~${formatTokens(estimateTokens(attached.sourceMarkdown))} tokens of notes`}>
                  <span className="as-chip-text">Notes: {attached.title}</span>
                  <button type="button" className="as-chip-x" aria-label={`Don't send the notes “${attached.title}”`} onClick={() => setAttachedId('')}>
                    ×
                  </button>
                </li>
              )}
              {context && (
                <li className="as-chip" title={context.text}>
                  <span className="as-chip-text">{context.label}</span>
                  <button type="button" className="as-chip-x" aria-label={`Don't send ${context.label}`} onClick={() => setContext(null)}>
                    ×
                  </button>
                </li>
              )}
            </ul>
          )}
          <label className="sr-only" htmlFor="as-input">
            Message
          </label>
          <textarea
            id="as-input"
            ref={inputRef}
            className="as-input"
            rows={2}
            value={draft}
            disabled={!ready}
            placeholder={ready ? 'Ask, or type / for actions (Shift+Enter for a new line)' : 'Add a key above to start'}
            role={slashOpen ? 'combobox' : undefined}
            aria-autocomplete={slashOpen ? 'list' : undefined}
            aria-expanded={slashOpen ? true : undefined}
            aria-controls={slashOpen ? slashId : undefined}
            aria-activedescendant={slashOpen && slashItems.length ? `${slashId}-${slashAt}` : undefined}
            onChange={(event) => {
              setDraft(event.target.value);
              setSlashActive(0);
            }}
            onKeyDown={(event) => {
              if (slashOpen) {
                const n = slashItems.length;
                if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && n) {
                  event.preventDefault();
                  setSlashActive((slashAt + (event.key === 'ArrowDown' ? 1 : -1) + n) % n);
                  return;
                }
                if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && n) {
                  event.preventDefault();
                  runAction(slashItems[slashAt].id);
                  return;
                }
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  setSlashDismissed(draft);
                  return;
                }
              }
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submit();
              }
            }}
          />
          {slashOpen && (
            <SlashList
              id={slashId}
              title="Study actions"
              items={slashItems.map((a) => ({ key: a.id, label: a.label, hint: a.hint }))}
              active={slashAt}
              onActive={setSlashActive}
              onPick={(key) => runAction(key as ChatActionId)}
            />
          )}
          <div className="as-bar">
            {ready && (
              <PlusMenu
                open={plus !== 'closed'}
                title={plus === 'notes' ? 'Attach notes' : 'Study actions'}
                items={plusItems}
                onToggle={() => setPlus((p) => (p === 'closed' ? 'actions' : 'closed'))}
                onClose={() => setPlus('closed')}
                onPick={(key) => {
                  if (plus === 'notes') {
                    setPlus('closed');
                    if (key) setAttachedId(key);
                    inputRef.current?.focus();
                  } else runAction(key as ChatActionId);
                }}
              />
            )}
            <ModelPicker
              ai={ai}
              value={{ connectionId: resolved.connection.id, model: resolved.model }}
              onChange={(next) => {
                setChoice(next);
                inputRef.current?.focus();
              }}
              onManage={onManage}
              up
            />
            <span className="grow" />
            {streaming !== null ? (
              <button type="button" className="btn btn-outline btn-sm" onClick={() => abort.current?.abort()}>
                Stop
              </button>
            ) : (
              <button type="submit" className="btn btn-primary btn-sm" disabled={!canSend}>
                {confirmCost ? 'Send anyway' : 'Send'}
              </button>
            )}
          </div>
        </form>
      )}
    </aside>
  );
}
