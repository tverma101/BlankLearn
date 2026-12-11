import { useEffect, useId, useState } from 'react';
import {
  describeModel,
  insecureEndpointWarning,
  modelInfo,
  newConnection,
  pickModel,
  removeConnection,
  SHORT_NAMES,
  testResult,
  unpickModel,
  updateConnection,
  type AiConnection,
  type AiSettings
} from '../ai/connections';
import { getApiKey, isRemembered, setApiKey, useApiKey } from '../ai/keyStore';
import { canRemember } from '../ai/keyVault';
import ProviderLogo from './ProviderLogo';
import { useScrollFade } from './useScrollFade';
import { AiError, cloudflareBaseUrl, listModels, PROVIDERS, providerInfo, streamChat, type ProviderId } from '../ai/providers';

/** "just now", "5 min ago", "3 h ago", or a date, for when a connection was last tested. */
export function testedAgo(at: number, now: number): string {
  const min = Math.round((now - at) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 24 * 60) return `${Math.round(min / 60)} h ago`;
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Ready to send: a key when the provider needs one. */
export function isReady(connection: AiConnection, key: string): boolean {
  return key !== '' || !providerInfo(connection.type).keyRequired;
}

/**
 * The key field, remembered on this device unless unticked. A group, not a form:
 * it sits inside the Create and Ask AI forms, so Enter here saves just the key
 * (#114).
 */
export function KeyForm({ connection, onManage }: { connection: AiConnection; onManage?: () => void }) {
  const info = providerInfo(connection.type);
  const key = useApiKey(connection.id);
  const [draft, setDraft] = useState('');
  const [remember, setRemember] = useState(true);
  const inputId = useId();
  useEffect(() => setDraft(''), [connection.id]);
  if (key) {
    return (
      <p className="ai-key-row">
        <span className="ai-key-ok">{isRemembered(connection.id) ? 'Key saved on this device' : 'Key added for this tab'}</span>
        <button type="button" className="btn btn-link" onClick={() => setApiKey(connection.id, '')}>
          Forget key
        </button>
      </p>
    );
  }
  const save = () => {
    if (!draft.trim()) return;
    setApiKey(connection.id, draft, remember);
    setDraft('');
  };
  return (
    <div className="ai-key-row" role="group" aria-label={`${connection.name} key`}>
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
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          // Keep Enter from submitting a surrounding form.
          event.preventDefault();
          save();
        }}
      />
      <button type="button" className="btn btn-primary" disabled={!draft.trim()} onClick={save}>
        Use key
      </button>
      {canRemember() && (
        <label className="ai-key-remember">
          <input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} />
          Remember on this device
        </label>
      )}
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
    </div>
  );
}

/** Buttons that add a connection of each type. */
export function AddConnection({ ai, onChange, label }: { ai: AiSettings; onChange: (ai: AiSettings) => void; label?: string }) {
  const add = (type: ProviderId) => {
    const conn = newConnection(type, ai.connections);
    onChange({ connections: [...ai.connections, conn], active: ai.active ?? { connectionId: conn.id, model: conn.defaultModel } });
  };
  return (
    <div className="ai-add" role="group" aria-label="Add a connection">
      {label && <span className="meta">{label}</span>}
      {PROVIDERS.map((p) => (
        <button key={p.id} type="button" className={`provider-tile is-${p.id}`} onClick={() => add(p.id)} title={p.note ?? p.label}>
          <ProviderLogo id={p.id} size={30} />
          <span>{SHORT_NAMES[p.id]}</span>
        </button>
      ))}
    </div>
  );
}

type Status = { state: 'idle' | 'busy' | 'ok' | 'bad'; text?: string };

/**
 * Every model the provider listed, plus any typed in by name, as one
 * searchable list: tick a model to put it in the model picker. Lists can run
 * to hundreds, so the box scrolls and the ones turned on come first.
 */
function ModelList({
  connection,
  busy,
  onLoad,
  onTest,
  onToggle,
  onDefault
}: {
  connection: AiConnection;
  busy: boolean;
  onLoad: () => void;
  onTest: () => void;
  onToggle: (model: string, on: boolean) => void;
  onDefault: (model: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [onlyOn, setOnlyOn] = useState(false);
  const searchId = useId();
  const fade = useScrollFade<HTMLUListElement>();
  const picked = new Set(connection.picked);
  const ids = [...connection.picked, ...connection.models.map((m) => m.id).filter((id) => !picked.has(id))];
  const q = query.trim();
  const rows = ids.filter((id) => (!onlyOn || picked.has(id)) && (!q || id.toLowerCase().includes(q.toLowerCase())));
  const canAdd = q !== '' && !ids.includes(q);
  const add = () => {
    if (!canAdd) return;
    onToggle(q, true);
    setQuery('');
  };

  return (
    <div className="conn-models">
      <div className="model-tools">
        <label className="sr-only" htmlFor={searchId}>
          Search {connection.name} models
        </label>
        <input
          id={searchId}
          className="text-input"
          type="search"
          value={query}
          placeholder={connection.models.length ? `Search ${connection.models.length} models…` : 'Type a model name…'}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              add();
            }
          }}
        />
        <label className="model-only">
          <input type="checkbox" checked={onlyOn} onChange={(event) => setOnlyOn(event.target.checked)} /> on only
        </label>
        <button type="button" className="btn btn-link" onClick={onLoad} disabled={busy}>
          {connection.models.length ? 'Refresh list' : 'Load list'}
        </button>
        <button type="button" className="btn btn-link" onClick={onTest} disabled={busy}>
          Test
        </button>
      </div>
      <p className="meta model-count" aria-live="polite">
        {connection.picked.length} on
        {connection.models.length > 0 && ` · ${connection.models.length} from ${connection.name}`}
        {(q || onlyOn) && ` · showing ${rows.length}`}
      </p>
      <ul ref={fade} className="model-list" aria-label={`${connection.name} models`}>
        {canAdd && (
          <li className="model-row is-add">
            <button type="button" className="btn btn-link is-strong" onClick={add}>
              Add “{q}”
            </button>
            <span className="meta">By name</span>
          </li>
        )}
        {rows.map((id) => {
          const on = picked.has(id);
          const isDefault = id === connection.defaultModel;
          const detail = describeModel(modelInfo(connection, id));
          return (
            <li key={id} className={`model-row${on ? ' is-on' : ''}`}>
              <label className="model-row-main" title={on && connection.picked.length === 1 ? 'The last model stays on' : undefined}>
                <input type="checkbox" checked={on} disabled={on && connection.picked.length === 1} onChange={(event) => onToggle(id, event.target.checked)} />
                <span className="model-id">{id}</span>
              </label>
              {detail && <span className="meta model-desc">{detail}</span>}
              {on &&
                (isDefault ? (
                  <span className="model-default">default</span>
                ) : (
                  <button type="button" className="btn btn-link model-make-default" aria-label={`Make ${id} the default`} onClick={() => onDefault(id)}>
                    make default
                  </button>
                ))}
            </li>
          );
        })}
        {rows.length === 0 && !canAdd && (
          <li className="model-row is-empty meta">{q ? 'No model matches.' : 'Load the list, or type a model name above.'}</li>
        )}
      </ul>
    </div>
  );
}

/** One connection: address, key, models and a connection test. */
function ConnectionCard({ ai, connection, onChange }: { ai: AiSettings; connection: AiConnection; onChange: (ai: AiSettings) => void }) {
  const info = providerInfo(connection.type);
  const [status, setStatus] = useState<Status>({ state: 'idle' });
  const key = useApiKey(connection.id);
  const change = (fn: (c: AiConnection) => AiConnection) => onChange(updateConnection(ai, connection.id, fn));
  const isActive = ai.active?.connectionId === connection.id;

  const loadModels = async () => {
    setStatus({ state: 'busy', text: 'Loading models…' });
    try {
      const models = await listModels(connection.type, getApiKey(connection.id), connection.baseUrl, undefined, undefined, connection.accountId);
      change((c) => ({ ...c, models, fetchedAt: Date.now() }));
      setStatus({ state: 'ok', text: `${models.length} ${models.length === 1 ? 'model' : 'models'} found. Tick the ones you want in the model picker.` });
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
        accountId: connection.accountId,
        system: 'Reply with the single word OK.',
        messages: [{ role: 'user', content: 'Say OK.' }],
        maxTokens: 16
      })) {
        reply += chunk;
      }
      const text = reply.trim() ? `Connected: ${connection.defaultModel} replied.` : 'Connected, but the reply was empty.';
      setStatus({ state: 'idle' });
      change((c) => ({ ...c, test: testResult('ok', text, Date.now()) }));
    } catch (err) {
      setStatus({ state: 'idle' });
      change((c) => ({ ...c, test: testResult('bad', err instanceof AiError ? err.message : 'The test failed.', Date.now()) }));
    }
  };
  const lastTest = connection.test;
  const endpointWarning =
    connection.type === 'custom' || connection.type === 'cloudflare'
      ? insecureEndpointWarning(typeof window === 'undefined' ? '' : window.location.href, connection.baseUrl)
      : null;

  return (
    <li className={`conn${connection.disabled ? ' is-off' : ''}`} aria-label={connection.name}>
      <div className="conn-head">
        <label className="conn-switch">
          <input
            type="checkbox"
            role="switch"
            checked={!connection.disabled}
            aria-label={`Use ${connection.name}`}
            onChange={(event) => change((c) => ({ ...c, disabled: !event.target.checked }))}
          />
          <span aria-hidden="true">{connection.disabled ? 'Off' : 'On'}</span>
        </label>
        <ProviderLogo id={connection.type} size={18} />
        <input
          className="conn-name"
          value={connection.name}
          aria-label="Connection name"
          maxLength={60}
          onChange={(event) => change((c) => ({ ...c, name: event.target.value }))}
          onBlur={() => !connection.name.trim() && change((c) => ({ ...c, name: SHORT_NAMES[c.type] }))}
        />
        {connection.name.trim() !== SHORT_NAMES[connection.type] && <span className="meta">{SHORT_NAMES[connection.type]}</span>}
        <span className={`conn-dot${!connection.disabled && isReady(connection, key) ? ' is-ready' : ''}`}>
          {connection.disabled ? 'off' : isReady(connection, key) ? 'ready' : 'needs key'}
        </span>
        {connection.disabled ? null : isActive ? (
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
      {connection.type === 'cloudflare' && (
        <label className="conn-row">
          <span className="conn-label">Account</span>
          <input
            className="text-input"
            value={connection.accountId}
            placeholder="Cloudflare account ID"
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => {
              const accountId = event.target.value.trim();
              change((c) => ({ ...c, accountId, baseUrl: cloudflareBaseUrl(accountId) }));
            }}
          />
        </label>
      )}
      {connection.type === 'cloudflare' && (
        <p className="meta conn-note">
          {connection.baseUrl ? (
            <>
              Endpoint: <code>{connection.baseUrl}</code>
            </>
          ) : (
            'No account ID yet: chat and model loading wait until one is set. The ID is not secret; your token stays in the Key field below.'
          )}
        </p>
      )}
      {info.baseUrl && !info.needsAccountId && connection.type !== 'custom' && (
        <p className="meta conn-note">
          Endpoint: <code>{info.baseUrl}</code>
        </p>
      )}
      {endpointWarning && (
        <p className="field-error conn-note" role="status">
          {endpointWarning}
        </p>
      )}
      {info.note && <p className="meta conn-note">{info.note}</p>}
      <div className="conn-row">
        <span className="conn-label">Key</span>
        <KeyForm connection={connection} />
      </div>
      <div className="conn-row is-top">
        <span className="conn-label">Models</span>
        <ModelList
          connection={connection}
          busy={status.state === 'busy'}
          onLoad={() => void loadModels()}
          onTest={() => void test()}
          onToggle={(m, on) => change((c) => (on ? pickModel(c, m) : unpickModel(c, m)))}
          onDefault={(m) =>
            onChange({
              ...updateConnection(ai, connection.id, (c) => ({ ...c, defaultModel: m })),
              active: isActive ? { connectionId: connection.id, model: m } : ai.active
            })
          }
        />
      </div>
      {status.state !== 'idle' ? (
        <p className={status.state === 'bad' ? 'field-error' : status.state === 'ok' ? 'meta ai-test-ok' : 'meta'} role="status">
          {status.text}
        </p>
      ) : (
        lastTest && (
          <p className={lastTest.state === 'bad' ? 'field-error' : 'meta ai-test-ok'} role="status">
            {lastTest.message} <span className="meta">· tested {testedAgo(lastTest.at, Date.now())}</span>
          </p>
        )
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
      <AddConnection ai={ai} onChange={onChange} label={ai.connections.length ? 'Add another' : undefined} />
    </div>
  );
}
