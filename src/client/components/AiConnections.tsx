import { useId, useState } from 'react';
import {
  describeModel,
  modelInfo,
  newConnection,
  pickModel,
  removeConnection,
  SHORT_NAMES,
  unpickModel,
  updateConnection,
  type AiConnection,
  type AiSettings
} from '../ai/connections';
import { getApiKey, setApiKey, useApiKey } from '../ai/keyStore';
import { AiError, listModels, PROVIDERS, providerInfo, streamChat, type ProviderId } from '../ai/providers';

/** Ready to send: a key when the provider needs one. */
export function isReady(connection: AiConnection, key: string): boolean {
  return key !== '' || !providerInfo(connection.type).keyRequired;
}

/** The key field. What's typed goes to tab memory only. */
export function KeyForm({ connection, onManage }: { connection: AiConnection; onManage?: () => void }) {
  const info = providerInfo(connection.type);
  const key = useApiKey(connection.id);
  const [draft, setDraft] = useState('');
  const inputId = useId();
  if (key) {
    return (
      <p className="ai-key-row">
        <span className="ai-key-ok">Key added for this tab</span>
        <button type="button" className="btn btn-link" onClick={() => setApiKey(connection.id, '')}>
          Forget key
        </button>
      </p>
    );
  }
  return (
    <form
      className="ai-key-row"
      onSubmit={(event) => {
        event.preventDefault();
        setApiKey(connection.id, draft);
        setDraft('');
      }}
    >
      <label className="sr-only" htmlFor={inputId}>
        {connection.name} API key
      </label>
      <input
        id={inputId}
        className="text-input ai-key-input"
        type="password"
        value={draft}
        placeholder={info.keyRequired ? `${connection.name} key: ${info.keyPlaceholder}` : `${connection.name} key (optional)`}
        autoComplete="off"
        spellCheck={false}
        data-1p-ignore="true"
        data-lpignore="true"
        onChange={(event) => setDraft(event.target.value)}
      />
      <button type="submit" className="btn btn-primary" disabled={!draft.trim()}>
        Use key
      </button>
      {info.keyUrl && (
        <a className="btn btn-link" href={info.keyUrl} target="_blank" rel="noreferrer noopener">
          Get a key
        </a>
      )}
      {onManage && (
        <button type="button" className="btn btn-link" onClick={onManage}>
          Connections
        </button>
      )}
    </form>
  );
}

/** Buttons that add a connection of each type. */
export function AddConnection({ ai, onChange, label = 'Add' }: { ai: AiSettings; onChange: (ai: AiSettings) => void; label?: string }) {
  const add = (type: ProviderId) => {
    const conn = newConnection(type, ai.connections);
    onChange({ connections: [...ai.connections, conn], active: ai.active ?? { connectionId: conn.id, model: conn.defaultModel } });
  };
  return (
    <div className="ai-add" role="group" aria-label="Add a connection">
      <span className="meta">{label}</span>
      {PROVIDERS.map((p) => (
        <button key={p.id} type="button" className="btn btn-outline btn-sm" onClick={() => add(p.id)} title={p.note ?? p.label}>
          {SHORT_NAMES[p.id]}
        </button>
      ))}
    </div>
  );
}

type Status = { state: 'idle' | 'busy' | 'ok' | 'bad'; text?: string };

/** One connection: address, key, models and a connection test. */
function ConnectionCard({ ai, connection, onChange }: { ai: AiSettings; connection: AiConnection; onChange: (ai: AiSettings) => void }) {
  const info = providerInfo(connection.type);
  const [status, setStatus] = useState<Status>({ state: 'idle' });
  const [adding, setAdding] = useState('');
  const listId = useId();
  const key = useApiKey(connection.id);
  const change = (fn: (c: AiConnection) => AiConnection) => onChange(updateConnection(ai, connection.id, fn));
  const isActive = ai.active?.connectionId === connection.id;

  const loadModels = async () => {
    setStatus({ state: 'busy', text: 'Loading models…' });
    try {
      const models = await listModels(connection.type, getApiKey(connection.id), connection.baseUrl);
      change((c) => ({ ...c, models, fetchedAt: Date.now() }));
      setStatus({ state: 'ok', text: `${models.length} ${models.length === 1 ? 'model' : 'models'} found. Search them in “Add model”.` });
    } catch (err) {
      setStatus({ state: 'bad', text: err instanceof AiError ? err.message : 'Loading models failed.' });
    }
  };

  const test = async () => {
    setStatus({ state: 'busy', text: 'Testing…' });
    try {
      let reply = '';
      for await (const chunk of streamChat({
        provider: connection.type,
        model: connection.defaultModel,
        apiKey: getApiKey(connection.id),
        baseUrl: connection.baseUrl,
        system: 'Reply with the single word OK.',
        messages: [{ role: 'user', content: 'Say OK.' }],
        maxTokens: 16
      })) {
        reply += chunk;
      }
      setStatus({ state: 'ok', text: reply.trim() ? `Connected: ${connection.defaultModel} replied.` : 'Connected, but the reply was empty.' });
    } catch (err) {
      setStatus({ state: 'bad', text: err instanceof AiError ? err.message : 'The test failed.' });
    }
  };

  const addModel = () => {
    if (!adding.trim()) return;
    change((c) => pickModel(c, adding));
    setAdding('');
  };

  return (
    <li className="conn" aria-label={connection.name}>
      <div className="conn-head">
        <input
          className="conn-name"
          value={connection.name}
          aria-label="Connection name"
          maxLength={60}
          onChange={(event) => change((c) => ({ ...c, name: event.target.value }))}
          onBlur={() => !connection.name.trim() && change((c) => ({ ...c, name: SHORT_NAMES[c.type] }))}
        />
        <span className="meta">{info.label}</span>
        <span className={`conn-dot${isReady(connection, key) ? ' is-ready' : ''}`}>{isReady(connection, key) ? 'ready' : 'needs key'}</span>
        {isActive ? (
          <span className="meta">default</span>
        ) : (
          <button
            type="button"
            className="btn btn-link"
            onClick={() => onChange({ ...ai, active: { connectionId: connection.id, model: connection.defaultModel } })}
          >
            Make default
          </button>
        )}
        <button
          type="button"
          className="btn btn-link btn-danger"
          onClick={() => {
            setApiKey(connection.id, '');
            onChange(removeConnection(ai, connection.id));
          }}
        >
          Remove
        </button>
      </div>
      {connection.type === 'custom' && (
        <label className="conn-row">
          <span className="conn-label">Server</span>
          <input
            className="text-input"
            value={connection.baseUrl}
            placeholder="http://localhost:11434/v1"
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => change((c) => ({ ...c, baseUrl: event.target.value.trim() }))}
          />
        </label>
      )}
      {connection.type === 'custom' && info.note && <p className="meta conn-note">{info.note}</p>}
      <div className="conn-row">
        <span className="conn-label">Key</span>
        <KeyForm connection={connection} />
      </div>
      <div className="conn-row is-top">
        <span className="conn-label">Models</span>
        <div className="conn-models">
          <ul className="model-chips" aria-label={`${connection.name} models in the picker`}>
            {connection.picked.map((m) => {
              const detail = describeModel(modelInfo(connection, m));
              return (
                <li key={m} className={`model-chip${m === connection.defaultModel ? ' is-default' : ''}`} title={detail || undefined}>
                  <button
                    type="button"
                    className="model-chip-name"
                    aria-pressed={m === connection.defaultModel}
                    title={m === connection.defaultModel ? 'Default model' : 'Make this the default model'}
                    onClick={() => {
                      const next = { ...connection, defaultModel: m };
                      onChange({
                        ...updateConnection(ai, connection.id, () => next),
                        active: isActive ? { connectionId: connection.id, model: m } : ai.active
                      });
                    }}
                  >
                    {m === connection.defaultModel && <span aria-hidden="true">★ </span>}
                    {m}
                  </button>
                  {connection.picked.length > 1 && (
                    <button type="button" className="model-chip-x" aria-label={`Remove ${m}`} onClick={() => change((c) => unpickModel(c, m))}>
                      ×
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          <form
            className="conn-add-model"
            onSubmit={(event) => {
              event.preventDefault();
              addModel();
            }}
          >
            <input
              className="text-input"
              list={listId}
              value={adding}
              aria-label={`Add a ${connection.name} model`}
              placeholder={connection.models.length ? `Search ${connection.models.length} models…` : 'Model name, e.g. ' + info.defaultModel}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => setAdding(event.target.value)}
            />
            <datalist id={listId}>
              {connection.models.map((m) => (
                <option key={m.id} value={m.id} label={describeModel(m) || undefined} />
              ))}
            </datalist>
            <button type="submit" className="btn btn-link" disabled={!adding.trim()}>
              Add model
            </button>
            <button type="button" className="btn btn-link" onClick={() => void loadModels()} disabled={status.state === 'busy'}>
              {connection.models.length ? 'Refresh list' : 'Load list'}
            </button>
            <button type="button" className="btn btn-link" onClick={() => void test()} disabled={status.state === 'busy'}>
              Test
            </button>
          </form>
        </div>
      </div>
      {status.state !== 'idle' && (
        <p className={status.state === 'bad' ? 'field-error' : status.state === 'ok' ? 'meta ai-test-ok' : 'meta'} role="status">
          {status.text}
        </p>
      )}
    </li>
  );
}

/** Settings → AI: every connection, and buttons to add more. */
export default function AiConnections({ ai, onChange }: { ai: AiSettings; onChange: (ai: AiSettings) => void }) {
  return (
    <div className="ai-connections">
      {ai.connections.length > 0 && (
        <ul className="conn-list">
          {ai.connections.map((c) => (
            <ConnectionCard key={c.id} ai={ai} connection={c} onChange={onChange} />
          ))}
        </ul>
      )}
      <AddConnection ai={ai} onChange={onChange} label={ai.connections.length ? 'Add another:' : 'Connect:'} />
    </div>
  );
}
