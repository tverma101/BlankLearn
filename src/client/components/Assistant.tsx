import { useEffect, useRef, useState } from 'react';
import { withContext, type AskContext } from '../ai/ask';
import { cardsFromReply, cardsSoFar, estimateTokens, formatTokens, loadChat, loadChatChoice, saveChat, saveChatChoice, systemPrompt, type ChatMessage } from '../ai/chat';
import { resolveChoice, type AiChoice, type AiSettings } from '../ai/connections';
import { getApiKey, useKeys } from '../ai/keyStore';
import { AiError, streamChat } from '../ai/providers';
import type { CardPair } from '../cardIO';
import { AddConnection, isReady, KeyForm } from './AiConnections';
import CardEditor, { type EditorSet } from './CardEditor';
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
  const suggestions = attached
    ? ['Explain the hardest idea in these notes simply', 'Quiz me with 5 quick questions, one at a time', 'Which flashcards mode should I use next, and why?']
    : ['What should I study next?', 'Make me a 20-minute study plan for today'];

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
            <p className="meta">
              {attached ? `Ask about “${attached.title}”.` : 'Ask anything about what you study.'} Answers can open your sets. To make a whole set,
              use{' '}
              <button type="button" className="btn btn-link" onClick={onCreate}>
                Create
              </button>
            </p>
            {ready && (
              <ul className="as-suggest">
                {suggestions.map((s) => (
                  <li key={s}>
                    <button type="button" className="btn btn-outline btn-sm" onClick={() => void send(s)}>
                      {s}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {messages.map((m, i) => {
          const cards = m.role === 'assistant' ? cardsFromReply(m.content) : [];
          return (
            <article key={`${m.at}-${i}`} className={`chat-msg is-${m.role}`} aria-label={m.role === 'user' ? 'You' : 'AI'}>
              {m.role === 'user' ? <p className="chat-user-text">{m.content}</p> : <Markdown text={m.content} />}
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
                  <p className="chat-cards">
                    <span className="meta">{cards.length} cards</span>
                    <button type="button" className="btn btn-link is-strong" onClick={() => setEditing(i)}>
                      Save to a set
                    </button>
                  </p>
                ))}
            </article>
          );
        })}
        {streaming !== null && (
          <article className="chat-msg is-assistant" aria-label="AI">
            {streaming ? <Markdown text={streaming} /> : <p className="meta">Thinking…</p>}
            {cardsSoFar(streaming).length >= 2 && (
              <p className="chat-cards meta" aria-live="polite">
                {cardsSoFar(streaming).length} cards so far…
              </p>
            )}
          </article>
        )}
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
            placeholder={ready ? (attached ? `Ask about ${attached.title}…` : 'Ask anything…') : 'Add a key above to start'}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submit();
              }
            }}
          />
          <div className="as-bar">
            {!attached && sets.length > 0 && (
              <select className="model-picker as-notes" aria-label="Notes" value="" onChange={(event) => setAttachedId(event.target.value)}>
                <option value="">Add notes…</option>
                {sets.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </select>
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
