import { useEffect, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { fetchCards } from '../api';
import { cardsFromReply, loadChat, saveChat, systemPrompt, toolPrompt, TOOLS, type ChatMessage, type ToolId } from '../ai/chat';
import { getApiKey, useApiKey } from '../ai/keyStore';
import { AiError, providerInfo, streamChat } from '../ai/providers';
import type { CardPair } from '../cardIO';
import { summarize, today } from '../progress';
import type { AiSettings } from '../settings';
import { loadProgress } from '../studyStore';
import AiSetup, { modelFor } from './AiSetup';

export type ChatSet = { id: string; title: string; sourceMarkdown: string };

type Props = {
  sets: readonly ChatSet[];
  /** The set open in the study screen, attached by default. */
  openSetId: string | null;
  ai: AiSettings;
  onAiChange: (ai: AiSettings) => void;
  onCreateSet: (cards: CardPair[], title: string) => void;
  onAddCards: (setId: string, cards: CardPair[]) => void;
};

/** Turns sent with each request: enough for a conversation, without resending a long history. */
const CONTEXT_TURNS = 20;

const mdComponents = {
  a: ({ children, href }: { children?: ReactNode; href?: string }) => (
    <a href={href} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  )
};

function Reply({ text }: { text: string }) {
  return (
    <div className="chat-md">
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]} components={mdComponents}>
        {text}
      </ReactMarkdown>
    </div>
  );
}

/** A study chat with the learner's own AI provider, about the learner's own notes. */
export default function Chat({ sets, openSetId, ai, onAiChange, onCreateSet, onAddCards }: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>(loadChat);
  const [draft, setDraft] = useState('');
  const [streaming, setStreaming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attachedId, setAttachedId] = useState<string>(() => (openSetId && sets.some((s) => s.id === openSetId) ? openSetId : ''));
  const [added, setAdded] = useState<Record<number, string>>({});
  const [showSetup, setShowSetup] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const info = providerInfo(ai.provider);
  const key = useApiKey(ai.provider);
  const ready = key !== '' || !info.keyRequired;
  const attached = sets.find((s) => s.id === attachedId) ?? null;

  useEffect(() => saveChat(messages), [messages]);
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [messages.length, streaming === null]);

  const send = async (text: string, history: ChatMessage[] = messages) => {
    const content = text.trim();
    if (!content || streaming !== null) return;
    const userMessage: ChatMessage = { role: 'user', content, at: Date.now() };
    const next = [...history, userMessage];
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
          provider: ai.provider,
          model: modelFor(ai),
          apiKey: getApiKey(ai.provider),
          baseUrl: ai.customBaseUrl,
          system: systemPrompt(attached ? { title: attached.title, sourceMarkdown: attached.sourceMarkdown } : null),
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

  const runTool = async (tool: ToolId) => {
    let missed: CardPair[] = [];
    if (tool === 'mnemonics' && attached) {
      const progress = loadProgress(attached.id);
      try {
        const { cards } = await fetchCards({ sourceMarkdown: attached.sourceMarkdown, edits: progress.edits });
        missed = summarize(progress, cards, today()).mostMissed.map(({ card }) => ({ term: card.term, definition: card.definition }));
      } catch {
        missed = [];
      }
    }
    void send(toolPrompt(tool, missed));
  };

  const lastUser = [...messages].reverse().find((m) => m.role === 'user');

  return (
    <section className="chat" aria-labelledby="chat-heading">
      <div className="page-head-row">
        <h2 id="chat-heading" className="page-title">
          ai chat
        </h2>
        <div className="page-tools">
          <button type="button" className="btn btn-link" aria-expanded={showSetup} onClick={() => setShowSetup((open) => !open)}>
            {info.label} · {modelFor(ai)}
          </button>
          {messages.length > 0 && (
            <button
              type="button"
              className="btn btn-link"
              onClick={() => {
                abort.current?.abort();
                setMessages([]);
                setAdded({});
                setError(null);
              }}
            >
              New chat
            </button>
          )}
        </div>
      </div>

      {(!ready || showSetup) && (
        <div className="card chat-setup">
          {!ready && (
            <p className="meta">
              Bring your own AI: add a key from any provider below. It's used only from this tab and forgotten on reload.
            </p>
          )}
          <AiSetup
            compact
            ai={ai}
            onChange={(next) => {
              // Keep the panel open while the learner is still filling it in.
              setShowSetup(true);
              onAiChange(next);
            }}
          />
          {ready && showSetup && (
            <div className="btn-row">
              <button type="button" className="btn btn-link" onClick={() => setShowSetup(false)}>
                Done
              </button>
            </div>
          )}
        </div>
      )}

      <div className="chat-context">
        <label className="field-label" htmlFor="chat-notes">
          notes
        </label>
        <select id="chat-notes" className="text-input" value={attachedId} onChange={(event) => setAttachedId(event.target.value)}>
          <option value="">None: general chat</option>
          {sets.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title}
            </option>
          ))}
        </select>
        {attached && <span className="meta">sent with each message</span>}
      </div>
      <div className="chat-tools" role="group" aria-label="Study tools">
        {TOOLS.map((t) => (
          <button
            key={t.id}
            type="button"
            className="btn btn-outline btn-sm"
            disabled={!ready || streaming !== null || (t.needsNotes && !attached)}
            title={t.needsNotes && !attached ? 'Choose notes first' : undefined}
            onClick={() => void runTool(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="chat-log" aria-live="polite" aria-busy={streaming !== null}>
        {messages.length === 0 && streaming === null && (
          <p className="meta chat-empty">
            {attached
              ? `Ask anything about “${attached.title}”, or use a tool above. Flashcards the AI makes can become a set in one click.`
              : 'Choose notes to study with, or just ask a question.'}
          </p>
        )}
        {messages.map((m, i) => {
          const cards = m.role === 'assistant' ? cardsFromReply(m.content) : [];
          return (
            <article key={`${m.at}-${i}`} className={`chat-msg is-${m.role}`} aria-label={m.role === 'user' ? 'You' : 'AI'}>
              {m.role === 'user' ? <p className="chat-user-text">{m.content}</p> : <Reply text={m.content} />}
              {cards.length >= 2 && (
                <div className="chat-cards">
                  <span className="meta">{cards.length} cards</span>
                  {added[i] ? (
                    <span className="meta ai-test-ok" role="status">
                      {added[i]}
                    </span>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn btn-link is-strong"
                        onClick={() => onCreateSet(cards, attached ? `${attached.title} (AI cards)` : 'AI cards')}
                      >
                        Study as new set
                      </button>
                      {attached && (
                        <button
                          type="button"
                          className="btn btn-link"
                          onClick={() => {
                            onAddCards(attached.id, cards);
                            setAdded((map) => ({ ...map, [i]: `Added to ${attached.title}.` }));
                          }}
                        >
                          Add to {attached.title}
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
            </article>
          );
        })}
        {streaming !== null && (
          <article className="chat-msg is-assistant" aria-label="AI">
            {streaming ? <Reply text={streaming} /> : <p className="meta">Thinking…</p>}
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
                  onClick={() => {
                    // Resend the last question without duplicating it.
                    const index = messages.lastIndexOf(lastUser);
                    void send(lastUser.content, messages.slice(0, index));
                  }}
                >
                  Try again
                </button>
              )}
              <button type="button" className="btn btn-outline" onClick={() => setShowSetup(true)}>
                Check setup
              </button>
            </div>
          </div>
        )}
        <div ref={endRef} />
      </div>

      <form
        className="chat-composer"
        onSubmit={(event) => {
          event.preventDefault();
          void send(draft);
        }}
      >
        <label className="sr-only" htmlFor="chat-input">
          Message
        </label>
        <textarea
          id="chat-input"
          className="feedback-input chat-input"
          rows={2}
          value={draft}
          disabled={!ready}
          placeholder={ready ? 'Ask about your notes…' : 'Add a key above to start'}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void send(draft);
            }
          }}
        />
        {streaming !== null ? (
          <button type="button" className="btn btn-outline" onClick={() => abort.current?.abort()}>
            Stop
          </button>
        ) : (
          <button type="submit" className="btn btn-primary" disabled={!ready || !draft.trim()}>
            Send
          </button>
        )}
      </form>
      <p className="meta chat-foot">
        Enter sends, Shift+Enter adds a line. Messages{attached ? ' and the chosen notes' : ''} go straight from your browser to{' '}
        {ai.provider === 'custom' ? 'your server' : info.label}. The conversation is saved in this browser.
      </p>
    </section>
  );
}
