import { useEffect, useId, useRef, useState } from 'react';
import { withContext, type AskContext } from '../ai/ask';
import {
  actionPrompt,
  CHAT_ACTIONS,
  cardsFromReply,
  cardsSoFar,
  estimateTokens,
  formatTokens,
  loadChat,
  loadChatChoice,
  matchActions,
  saveChat,
  saveChatChoice,
  systemPrompt,
  splitAtCards,
  type ChatActionId,
  type ChatMessage
} from '../ai/chat';
import { resolveChoice, type AiChoice, type AiSettings } from '../ai/connections';
import { getApiKey, useKeys } from '../ai/keyStore';
import { AiError, streamChat } from '../ai/providers';
import type { CardPair } from '../cardIO';
import { AddConnection, isReady, KeyForm } from './AiConnections';
import CardEditor, { type EditorSet } from './CardEditor';
import { PlusMenu, SlashList } from './ChatMenu';
import Markdown from './Markdown';
import ModelPicker from './ModelPicker';
import { useScrollFade } from './useScrollFade';
import PrivacyNote from './PrivacyNote';

export type AskRequest = { id: number; text: string; setId: string | null; context?: AskContext };

type Props = {
  sets: readonly EditorSet[];
  /** The set on screen, attached by default. */
  contextSetId: string | null;
  ai: AiSettings;
  onAiChange: (ai: AiSettings) => void;
  onManage: () => void;
  /** Opens Settings → About & privacy. */
  onPrivacy: () => void;
  onCreate: () => void;
  onCreateSet: (cards: CardPair[], title: string) => void;
  onAddCards: (setId: string, cards: CardPair[]) => void;
  onClose: () => void;
  /** A question asked from elsewhere in the app ("Explain this card"). */
  request: AskRequest | null;
};

/** Turns sent with each request: enough for a conversation, without resending a long history. */
const CONTEXT_TURNS = 20;

/** Rows a cards preview shows before "+N more". */
const PREVIEW_ROWS = 3;

/** A reply's cards as a short preview: count, first rows, and what to do with them. */
function CardsPreview({ cards, streaming, onSave }: { cards: readonly CardPair[]; streaming?: boolean; onSave?: () => void }) {
  const more = cards.length - PREVIEW_ROWS;
  return (
    <div className="chat-cards" role="group" aria-label={`${cards.length} cards`}>
      <ul className="chat-cards-rows">
        {cards.slice(0, PREVIEW_ROWS).map((c, i) => (
          <li key={i}>
            <span className="chat-cards-term">{c.term}</span>
            <span className="chat-cards-def">{c.definition}</span>
          </li>
        ))}
      </ul>
      <p className="chat-cards-foot">
        <span className="meta" aria-live={streaming ? 'polite' : undefined}>
          {cards.length} cards{streaming ? ' so far…' : ''}
          {more > 0 && ` · +${more} more`}
        </span>
        {onSave && (
          <button type="button" className="btn btn-link is-strong" onClick={onSave}>
            Save to a set
          </button>
        )}
      </p>
    </div>
  );
}

/**
 * Ask AI: a side panel on every screen for questions about what the learner
 * is studying. Replies can link straight to a set's flashcards, a test or
 * review, and cards in a reply can be saved into a set.
 */
export default function Assistant({ sets, contextSetId, ai, onAiChange, onManage, onPrivacy, onCreate, onCreateSet, onAddCards, onClose, request }: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>(loadChat);
  const [draft, setDraft] = useState('');
  const [streaming, setStreaming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attachedId, setAttachedId] = useState<string>(contextSetId ?? '');
  const [editing, setEditing] = useState<number | null>(null);
  const [choice, setChoice] = useState<AiChoice | null>(loadChatChoice);
  /** Context from a study screen (a card, a missed answer), sent with the next message unless removed. */
  const [context, setContext] = useState<AskContext | null>(null);
  /** The + menu: closed, its study actions, or the sets "Attach notes" lists. */
  const [plus, setPlus] = useState<'closed' | 'actions' | 'notes'>('closed');
  const [slashActive, setSlashActive] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState<string | null>(null);
  const slashId = useId();
  const abort = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fade = useScrollFade<HTMLDivElement>();
  useKeys();

  const resolved = resolveChoice(ai, choice);
  const ready = resolved ? isReady(resolved.connection, getApiKey(resolved.connection.id)) : false;
  const attached = sets.find((s) => s.id === attachedId) ?? null;

  // Picked for this chat but no longer usable (removed, or its connection switched off).
  const fellBack = Boolean(choice && resolved && resolved.connection.id !== choice.connectionId);

  useEffect(() => saveChat(messages), [messages]);
  useEffect(() => saveChatChoice(choice), [choice]);
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => inputRef.current?.focus(), []);
  useEffect(() => {
    if (contextSetId) setAttachedId(contextSetId);
  }, [contextSetId]);
  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [messages.length, streaming === null]);

  const send = async (text: string, history: ChatMessage[] = messages, notes = attached) => {
    const content = text.trim();
    if (!content || streaming !== null || !resolved) return;
    const next: ChatMessage[] = [...history, { role: 'user', content, at: Date.now() }];
    setMessages(next);
    setDraft('');
    setError(null);
    setStreaming('');
    const controller = new AbortController();
    abort.current = controller;
    let reply = '';
    try {
      for await (const chunk of streamChat(
        {
          provider: resolved.connection.type,
          model: resolved.model,
          apiKey: getApiKey(resolved.connection.id),
          baseUrl: resolved.connection.baseUrl,
          system: systemPrompt(notes ? { title: notes.title, sourceMarkdown: notes.sourceMarkdown } : null, sets),
          messages: next.slice(-CONTEXT_TURNS).map(({ role, content: c }) => ({ role, content: c }))
        },
        controller.signal
      )) {
        reply += chunk;
        setStreaming(reply);
      }
      setMessages((list) => [...list, { role: 'assistant', content: reply || '(empty reply)', at: Date.now() }]);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        if (reply) setMessages((list) => [...list, { role: 'assistant', content: `${reply}\n\n*(stopped)*`, at: Date.now() }]);
      } else {
        setError(err instanceof AiError ? err.message : 'The request failed. Please try again.');
      }
    } finally {
      if (abort.current === controller) abort.current = null;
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

  const canSend = ready && streaming === null && (draft.trim() !== '' || context !== null);
  const submit = () => {
    if (!canSend) return;
    const text = withContext(draft, context);
    setContext(null);
    void send(text);
  };

  const lastUser = [...messages].reverse().find((m) => m.role === 'user');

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

  return (
    <aside className="assistant" aria-labelledby="assistant-heading" onKeyDown={(event) => event.key === 'Escape' && onClose()}>
      <header className="as-head">
        <h2 id="assistant-heading" className="as-title">
          Ask AI
        </h2>
        {messages.length > 0 && (
          <button
            type="button"
            className="btn btn-link"
            onClick={() => {
              abort.current?.abort();
              setMessages([]);
              setEditing(null);
              setError(null);
              setChoice(null);
              setContext(null);
            }}
          >
            New chat
          </button>
        )}
        <button type="button" className="rail-toggle" onClick={onClose} aria-label="Close Ask AI" title="Close (Esc)">
          <span aria-hidden="true">×</span>
        </button>
      </header>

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
              {m.role === 'user' ? (
                <p className="chat-user-text">{m.content}</p>
              ) : cards.length >= 2 ? (
                split.before && <Markdown text={split.before} />
              ) : (
                <Markdown text={m.content} />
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
                {split.before ? <Markdown text={split.before} /> : sofar.length < 2 && <p className="meta">Thinking…</p>}
                {sofar.length >= 2 && <CardsPreview cards={sofar} streaming />}
                {split.after && <Markdown text={split.after} />}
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
          {!ready && <KeyForm connection={resolved.connection} onManage={onManage} />}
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
                Send
              </button>
            )}
          </div>
        </form>
      )}
    </aside>
  );
}
