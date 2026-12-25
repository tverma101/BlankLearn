import { useEffect, useId, useRef, useState } from 'react';
import {
  cloudflareBaseUrl,
  cloudflareParts,
  describeModel,
  insecureEndpointWarning,
  MAX_CONNECTIONS,
  modelInfo,
  modelListFresh,
  zeroTokenPrice,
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
import { modelDisplayName } from './ModelPicker';
import ProviderLogo from './ProviderLogo';
import { useScrollFade } from './useScrollFade';
import { AiError, listModels, PROVIDERS, providerInfo, streamChat, type ProviderAccess, type ProviderId } from '../ai/providers';

/** "just now", "5 min ago", "3 h ago", or a date, for when a connection was last tested. */
export function testedAgo(at: number, now: number): string {
  const min = Math.round((now - at) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 24 * 60) return `${Math.round(min / 60)} h ago`;
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Ready to send: a key when the provider needs one, and an address when the learner supplies it. */
export function isReady(connection: AiConnection, key: string): boolean {
  const info = providerInfo(connection.type);
  return (key !== '' || !info.keyRequired) && (!info.ownEndpoint || connection.baseUrl !== '');
}

function ConfirmConnectionChange({ trigger, title, detail, action, onConfirm }: {
  trigger: string;
  title: string;
  detail: string;
  action: string;
  onConfirm: () => void;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const cancel = () => {
    setOpen(false);
    button.current?.focus();
  };
  return (
    <>
      <button ref={button} type="button" className="btn btn-link btn-danger" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => open ? cancel() : setOpen(true)}>
        {trigger}
      </button>
      {open && (
        <span id={id} className="stale-note" role="alertdialog" aria-label={title} aria-describedby={`${id}-detail`}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            cancel();
          }}>
          <span id={`${id}-detail`}>{detail}</span>
          <span className="btn-row">
            <button type="button" className="btn btn-link" autoFocus onClick={cancel}>Cancel</button>
            <button type="button" className="btn btn-primary btn-danger-fill" onClick={() => {
              setOpen(false);
              onConfirm();
            }}>{action}</button>
          </span>
        </span>
      )}
    </>
  );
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
  const keyInput = useRef<HTMLInputElement>(null);
  const focusAfterForget = useRef(false);
  useEffect(() => {
    if (key || !focusAfterForget.current) return;
    focusAfterForget.current = false;
    keyInput.current?.focus();
  }, [key]);
  useEffect(() => setDraft(''), [connection.id]);
  // On the AI pages the address is set in Settings, so say that's what is missing.
  if (onManage && info.ownEndpoint && !connection.baseUrl) {
    return (
      <p className="ai-key-row">
        <span>{connection.name} still needs its address.</span>
        <button type="button" className="btn btn-link" onClick={onManage}>
          Finish setting up
        </button>
      </p>
    );
  }
  if (key) {
    return (
      <p className="ai-key-row">
        <span className="ai-key-ok">{isRemembered(connection.id) ? 'Key saved on this device' : 'Key added for this tab'}</span>
        <ConfirmConnectionChange key={connection.id} trigger="Forget key" title="Forget this API key?"
          detail="The key will be removed from BlankLearn. You’ll need to enter it again to use it."
          action="Forget API key" onConfirm={() => {
            focusAfterForget.current = true;
            setApiKey(connection.id, '');
          }} />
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
        ref={keyInput}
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

/** Provider tiles in the order a learner with nothing set up should read them. */
const ACCESS_GROUPS: readonly { access: ProviderAccess; title: string; hint: string }[] = [
  { access: 'keyless', title: 'No key needed', hint: 'Works straight away. Shared limits, so it can be slow or busy. It may keep what it reads.' },
  { access: 'free', title: 'Free with your own key', hint: 'Free tiers have limits; some models require paid credit. Some keep what they read and train on it.' },
  { access: 'paid', title: 'Paid', hint: 'Uses credit on your account.' },
  { access: 'local', title: 'On your computer', hint: 'Ollama, LM Studio or any compatible server.' }
];

/** The keyless service Start free connects: the only one that also makes notes, cards and quizzes. */
const FREE_START: ProviderId = 'kilo';

/** Add a connection: one free start while there is none, and every provider behind one button. */
export function AddConnection({ ai, onChange }: { ai: AiSettings; onChange: (ai: AiSettings) => void }) {
  const [choosing, setChoosing] = useState(false);
  const listId = useId();
  const chooser = useRef<HTMLButtonElement>(null);
  const first = ai.connections.length === 0;
  // A reload keeps at most MAX_CONNECTIONS; offering a thirteenth would
  // quietly drop it (and strand its key) on the next visit.
  const full = ai.connections.length >= MAX_CONNECTIONS;
  const add = (type: ProviderId) => {
    if (full) return;
    const conn = newConnection(type, ai.connections);
    setChoosing(false);
    // The pressed tile goes away; this button stays.
    chooser.current?.focus();
    onChange({ connections: [...ai.connections, conn], active: ai.active ?? { connectionId: conn.id, model: conn.defaultModel } });
  };
  return (
    <div className="ai-add" role="group" aria-label="Add a connection">
      {full ? (
        <span className="meta">You have {MAX_CONNECTIONS} connections. Remove one to add another.</span>
      ) : (
        <>
          <div className={`ai-start${first ? '' : ' is-more'}`}>
            {first && (
              <button type="button" className="ai-start-free c-sky" onClick={() => add(FREE_START)}>
                <strong>Start free</strong>
                <span>No account or key. {SHORT_NAMES[FREE_START]} may keep and train on what you send and any saved notes it reads, so leave out anything private.</span>
              </button>
            )}
            <button ref={chooser} type="button" className="ai-start-own" aria-expanded={choosing} aria-controls={choosing ? listId : undefined} onClick={() => setChoosing(!choosing)}>
              <strong>{first ? 'Choose an AI' : 'Add another AI'}</strong>
              {first && <span>ChatGPT, Claude, Gemini, or one on your computer.</span>}
            </button>
          </div>
          {choosing && (
            <div id={listId} className="ai-add-list">
              {ACCESS_GROUPS.map((group) => {
                // Start free already is the first one.
                const providers = PROVIDERS.filter((p) => p.access === group.access && !(first && p.id === FREE_START));
                if (!providers.length) return null;
                return (
                  <div key={group.access} className="ai-add-group" role="group" aria-label={group.title}>
                    <p className="ai-add-title">
                      {group.title} <span className="meta">{group.hint}</span>
                    </p>
                    {providers.map((p) => (
                      <button key={p.id} type="button" className={`provider-tile is-${p.id}`} onClick={() => add(p.id)} title={p.note ?? p.label}>
                        <ProviderLogo id={p.id} size={30} />
                        <span>{SHORT_NAMES[p.id]}</span>
                      </button>
                    ))}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}

const RELAY_GUIDE = 'https://github.com/tverma101/BlankLearn/tree/main/cloudflare/ai-relay#readme';

/** A Cloudflare connection's address: the learner's own relay, and the account it calls. */
function CloudflareAddress({ connection, onChange }: { connection: AiConnection; onChange: (baseUrl: string) => void }) {
  const saved = cloudflareParts(connection.baseUrl);
  const [relay, setRelay] = useState(saved.relay);
  const [account, setAccount] = useState(saved.accountId);
  const edit = (nextRelay: string, nextAccount: string) => {
    setRelay(nextRelay);
    setAccount(nextAccount);
    onChange(cloudflareBaseUrl(nextRelay, nextAccount));
  };
  const badAccount = account.trim() !== '' && !/^[0-9a-f]{32}$/i.test(account.trim());
  const badRelay = relay.trim() !== '' && cloudflareBaseUrl(relay, '0'.repeat(32)) === '';
  return (
    <>
      <p className="meta conn-note">
        Cloudflare blocks browser apps, so this goes through a small relay on your own Cloudflare account. BlankLearn never sees your key.{' '}
        <a href={RELAY_GUIDE} target="_blank" rel="noreferrer noopener">
          Set up the relay
        </a>
      </p>
      <label className="conn-row">
        <span className="conn-label">Relay</span>
        <input
          className="text-input"
          value={relay}
          placeholder="https://blanklearn-ai.your-name.workers.dev"
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => edit(event.target.value, account)}
        />
      </label>
      <label className="conn-row">
        <span className="conn-label">Account</span>
        <input
          className="text-input"
          value={account}
          placeholder="Account ID (32 letters and numbers)"
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => edit(relay, event.target.value)}
        />
      </label>
      {(badRelay || badAccount) && (
        <p className="field-error conn-note" role="status">
          {badRelay ? 'Use your relay’s https:// address.' : 'An account ID is 32 letters and numbers. Copy it from your Cloudflare dashboard.'}
        </p>
      )}
    </>
  );
}

type Status = { state: 'idle' | 'busy' | 'ok' | 'bad'; text?: string };
/** What a connection learned from one address, and its active model if it was in use. */
type EndpointState = Pick<AiConnection, 'picked' | 'defaultModel' | 'models' | 'fetchedAt' | 'test'> & { activeModel?: string };

/**
 * Every model the provider listed, plus any typed in by name, as one
 * searchable list: tick a model to put it in the model picker. Lists can run
 * to hundreds, so the box scrolls and the ones turned on come first.
 */
function ModelList({
  connection,
  busy,
  onLoad,
  onToggle,
  onDefault
}: {
  connection: AiConnection;
  busy: boolean;
  onLoad: () => void;
  onToggle: (model: string, on: boolean) => void;
  onDefault: (model: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [onlyOn, setOnlyOn] = useState(false);
  const [onlyFree, setOnlyFree] = useState(false);
  const fresh = modelListFresh(connection);
  const searchId = useId();
  const fade = useScrollFade<HTMLUListElement>();
  const picked = new Set(connection.picked);
  const ids = [...connection.picked, ...connection.models.map((m) => m.id).filter((id) => !picked.has(id))];
  const q = query.trim();
  const rows = ids.filter((id) => (!onlyOn || picked.has(id)) && (!onlyFree || (fresh && zeroTokenPrice(modelInfo(connection, id)))) && (!q || id.toLowerCase().includes(q.toLowerCase())))
    .sort((a, b) => fresh ? Number(!modelInfo(connection, a)) - Number(!modelInfo(connection, b)) || Number(!zeroTokenPrice(modelInfo(connection, a))) - Number(!zeroTokenPrice(modelInfo(connection, b))) : 0);
  const canAdd = !onlyFree && q !== '' && !ids.includes(q);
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
          placeholder={connection.models.length ? `Search ${connection.models.length} ${connection.models.length === 1 ? 'model' : 'models'}…` : 'Type a model name…'}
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
        {providerInfo(connection.type).catalogExtras && (
          <label className="model-only">
            <input type="checkbox" checked={onlyFree} onChange={(event) => setOnlyFree(event.target.checked)} /> zero token cost
          </label>
        )}
        <button type="button" className="btn btn-link" onClick={onLoad} disabled={busy}>
          {connection.models.length ? 'Refresh list' : 'Load list'}
        </button>
      </div>
      <p className="meta model-count" aria-live="polite">
        {connection.picked.length} on
        {connection.fetchedAt !== null || connection.models.length > 0 ? ` · ${connection.models.length} ${fresh ? 'listed' : 'cached'}` : ' · not checked yet'}
        {fresh && ' · listed models may still require account access'}
        {!fresh && connection.models.length > 0 && ' · refresh to verify prices'}
        {(q || onlyOn || onlyFree) && ` · showing ${rows.length}`}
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
          const model = modelInfo(connection, id);
          const detail = model
            ? (fresh ? describeModel(model).replace(/(^| · )free$/, '$1zero token cost') : describeModel({ ...model, priceIn: undefined, priceOut: undefined }))
            : '';
          const verification = !model ? (fresh ? 'Not in latest list' : 'Unverified model') : !fresh ? 'Cached model' : '';
          const description = [detail, verification].filter(Boolean).join(' · ');
          return (
            <li key={id} className={`model-row${on ? ' is-on' : ''}`}>
              <label className="model-row-main" title={on && connection.picked.length === 1 ? 'The last model stays on' : undefined}>
                <input type="checkbox" checked={on} disabled={on && connection.picked.length === 1} onChange={(event) => onToggle(id, event.target.checked)} />
                <span className="model-id">{id}</span>
              </label>
              {description && <span className="meta model-desc">{description}</span>}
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
          <li className="model-row is-empty meta">{onlyFree ? (fresh ? 'No models report zero token prices.' : 'Refresh the list to verify zero token prices.') : q ? 'No model matches.' : 'Load the list, or type a model name above.'}</li>
        )}
      </ul>
    </div>
  );
}

/** One connection: a tile that says how it is doing, and opens to its address, key, models and a test. */
function ConnectionCard({ ai, aiRef, connection, open, onToggle, onChange, onRemove }: {
  ai: AiSettings;
  aiRef: React.MutableRefObject<AiSettings>;
  connection: AiConnection;
  open: boolean;
  onToggle: () => void;
  onChange: (ai: AiSettings) => void;
  onRemove: (id: string) => void;
}) {
  const info = providerInfo(connection.type);
  const [status, setStatus] = useState<Status>({ state: 'idle' });
  // Nobody can guess the model names of their own server, so its list starts open.
  const [choosing, setChoosing] = useState(info.ownEndpoint && connection.models.length === 0);
  const [renaming, setRenaming] = useState(false);
  const panelId = useId();
  const key = useApiKey(connection.id);
  // Apply through the latest settings, so a slow load or test finishing
  // merges into edits made meanwhile instead of overwriting them.
  const change = (fn: (c: AiConnection) => AiConnection) => onChange(updateConnection(aiRef.current, connection.id, fn));
  const isActive = ai.active?.connectionId === connection.id;
  const probe = useRef<{ cancel: () => void } | null>(null);
  // Each address typed while this card is open keeps its own models, picks and
  // test, so a typo, or changing away and back, restores them instead of losing them.
  const visited = useRef(new Map<string, EndpointState>());

  const editAddress = (baseUrl: string) => {
    const current = aiRef.current;
    const now = current.connections.find((c) => c.id === connection.id) ?? connection;
    if (baseUrl === now.baseUrl) return;
    // Model discovery, picks and test results describe the old endpoint.
    // Cancel its probe so even a late response cannot repopulate those fields.
    const previousProbe = probe.current;
    probe.current = null;
    previousProbe?.cancel();
    setStatus({ state: 'idle' });
    const active = current.active?.connectionId === connection.id;
    const { picked, defaultModel, models, fetchedAt, test } = now;
    visited.current.set(now.baseUrl, { picked, defaultModel, models, fetchedAt, test, activeModel: active ? current.active?.model : undefined });
    const fresh: EndpointState = { picked: [info.defaultModel], defaultModel: info.defaultModel, models: [], fetchedAt: null, test: null };
    const { activeModel, ...endpoint } = visited.current.get(baseUrl) ?? fresh;
    onChange({
      ...updateConnection(current, connection.id, (c) => ({ ...c, baseUrl, ...endpoint })),
      active: active ? { connectionId: connection.id, model: activeModel ?? endpoint.defaultModel } : current.active
    });
  };

  // A provider that accepts the connection but never answers must not leave
  // the button busy forever: these probes time out on their own.
  const timed = (ms: number) => {
    const startedKey = getApiKey(connection.id);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    const request = {
      cancel: () => {
        clearTimeout(timer);
        controller.abort();
      }
    };
    probe.current = request;
    return {
      signal: controller.signal,
      isCurrent: () => {
        const current = aiRef.current.connections.find((c) => c.id === connection.id);
        return probe.current === request && current !== undefined && !current.disabled
          && current.baseUrl === connection.baseUrl && getApiKey(connection.id) === startedKey;
      },
      stop: () => {
        clearTimeout(timer);
        if (probe.current === request) probe.current = null;
      }
    };
  };
  const isAbort = (err: unknown) => typeof err === 'object' && err !== null && 'name' in err && (err as { name?: unknown }).name === 'AbortError';

  const loadModels = async () => {
    if (probe.current || connection.disabled) return;
    setStatus({ state: 'busy', text: 'Loading models…' });
    const { signal, isCurrent, stop } = timed(30_000);
    try {
      const models = await listModels(connection.type, getApiKey(connection.id), connection.baseUrl, signal);
      if (!isCurrent()) return;
      change((c) => ({ ...c, models, fetchedAt: Date.now() }));
      setStatus({ state: 'ok', text: `${models.length} ${models.length === 1 ? 'model' : 'models'} found. Tick the ones you want in the model picker.` });
    } catch (err) {
      if (!isCurrent()) return;
      change((c) => ({ ...c, fetchedAt: null }));
      setStatus({
        state: 'bad',
        text: isAbort(err) ? 'Loading the model list timed out. Check the address and your connection, then try again.' : err instanceof AiError ? err.message : 'Loading models failed.'
      });
    } finally {
      stop();
    }
  };

  // Only the connection selected by the learner, on Settings. No automatic
  // requests to partially typed custom/relay endpoints, disabled connections,
  // or paid-only providers. The catalogue GET never runs inference.
  const catalogKey = info.modelsPublic ? '' : key;
  const previousCatalogKey = useRef(catalogKey);
  useEffect(() => {
    const changedKey = previousCatalogKey.current !== catalogKey;
    previousCatalogKey.current = catalogKey;
    if (changedKey) {
      // Endpoint visits keep the learner's picks, but not a verification or
      // connection test done under a different credential.
      for (const [address, state] of visited.current) visited.current.set(address, { ...state, fetchedAt: null, test: null });
      change((c) => ({ ...c, fetchedAt: null, test: null }));
    } else if (!info.modelsPublic && modelListFresh(connection)) {
      // A key may have been changed in Ask AI while Settings was unmounted.
      // Revalidate private catalogues, and do not display saved private prices
      // as freshly checked if this provider requires a manual refresh.
      change((c) => ({ ...c, fetchedAt: null }));
    }
    const eligible = !connection.disabled && !info.ownEndpoint
      && (info.access === 'free' || info.access === 'keyless')
      && (info.modelsPublic || !info.keyRequired || Boolean(catalogKey));
    setStatus({ state: 'idle' });
    if (eligible && (!info.modelsPublic || changedKey || !modelListFresh(connection))) void loadModels();
    return () => {
      const previous = probe.current;
      probe.current = null;
      previous?.cancel();
    };
    // A failed refresh stays retryable with the button, not an automatic loop.
  }, [connection.disabled, key]);

  const test = async () => {
    if (probe.current || connection.disabled) return;
    setStatus({ state: 'busy', text: 'Testing…' });
    const { signal, isCurrent, stop } = timed(90_000);
    try {
      let reply = '';
      for await (const chunk of streamChat(
        {
          provider: connection.type,
          model: connection.defaultModel,
          apiKey: getApiKey(connection.id),
          baseUrl: connection.baseUrl,
          system: 'Reply with the single word OK.',
          messages: [{ role: 'user', content: 'Say OK.' }],
          // Reasoning models think before they answer; a tiny cap would end the reply first.
          maxTokens: 1024
        },
        signal
      )) {
        reply += chunk;
      }
      if (!isCurrent()) return;
      const text = reply.trim() ? `Connected: ${connection.defaultModel} replied.` : 'Connected, but the reply was empty.';
      setStatus({ state: 'idle' });
      change((c) => ({ ...c, test: testResult('ok', text, Date.now()) }));
    } catch (err) {
      if (!isCurrent()) return;
      setStatus({ state: 'idle' });
      const message = isAbort(err) ? 'The test timed out: the provider took too long to reply. Check the address, key and model.' : err instanceof AiError ? err.message : 'The test failed.';
      change((c) => ({ ...c, test: testResult('bad', message, Date.now()) }));
    } finally {
      stop();
    }
  };
  const lastTest = connection.test;
  const endpointWarning =
    info.ownEndpoint ? insecureEndpointWarning(typeof window === 'undefined' ? '' : window.location.href, connection.baseUrl) : null;

  const ready = isReady(connection, key);
  const setup = !connection.disabled && !ready;
  const state = connection.disabled ? 'Off' : !ready ? (info.keyRequired && !key ? 'Needs a key' : 'Needs an address') : lastTest?.state === 'bad' ? 'The last test failed' : 'Ready';
  const isDefault = isActive && !connection.disabled;
  const others = connection.picked.length - 1;

  return (
    <li role="listitem" className={`conn${connection.disabled ? ' is-off' : setup ? ' is-setup' : isDefault ? ' is-default' : ''}${open ? ' is-open' : ''}`} aria-label={connection.name}>
      <button type="button" className="conn-tile" aria-expanded={open} aria-controls={panelId} onClick={onToggle}>
        <strong>{connection.name.trim() || SHORT_NAMES[connection.type]}</strong>{' '}
        <span>{state}{isDefault && ready && ai.connections.length > 1 ? ' · default' : ''}</span>
      </button>
      {/* Kept while closed, so a model list still loads and a test still finishes. */}
      <div id={panelId} className="conn-panel" hidden={!open}>
        <div className="conn-body">
          {connection.type === 'cloudflare' && <CloudflareAddress connection={connection} onChange={editAddress} />}
          {connection.type === 'custom' && (
            <label className="conn-row">
              <span className="conn-label">Server</span>
              <input
                className="text-input"
                value={connection.baseUrl}
                placeholder="http://localhost:11434/v1"
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => editAddress(event.target.value.trim())}
              />
            </label>
          )}
          {endpointWarning && (
            <p className="field-error conn-note" role="status">
              {endpointWarning}
            </p>
          )}
          {info.access !== 'keyless' && <KeyForm connection={connection} />}
          {!setup && (
            <>
              <div className="settings-row">
                <div className="settings-text">
                  <span className="settings-label">Model</span>
                  <p className="settings-hint">{modelDisplayName(connection.defaultModel)}{others > 0 && ` and ${others} more`}</p>
                </div>
                <button type="button" className="btn btn-link" aria-expanded={choosing} aria-label={choosing ? 'Done choosing models' : 'Change model'} onClick={() => setChoosing(!choosing)}>
                  {choosing ? 'Done' : 'Change'}
                </button>
              </div>
              {choosing && (
                <ModelList
                  connection={connection}
                  busy={connection.disabled || status.state === 'busy'}
                  onLoad={() => void loadModels()}
                  onToggle={(m, on) => change((c) => (on ? pickModel(c, m) : unpickModel(c, m)))}
                  onDefault={(m) =>
                    onChange({
                      ...updateConnection(ai, connection.id, (c) => ({ ...c, defaultModel: m })),
                      active: isActive ? { connectionId: connection.id, model: m } : ai.active
                    })
                  }
                />
              )}
              <label className="settings-row settings-switch-row">
                <span className="settings-text settings-label">Use this AI</span>
                <input
                  type="checkbox"
                  role="switch"
                  className="switch"
                  checked={!connection.disabled}
                  aria-label={`Use ${connection.name}`}
                  onChange={(event) => change((c) => ({ ...c, disabled: !event.target.checked }))}
                />
              </label>
            </>
          )}
          {info.note && <p className="conn-note">{info.note}</p>}
          {status.state !== 'idle' ? (
            // What to do with a loaded list only helps beside the list.
            (status.state !== 'ok' || choosing) && (
              <p className={status.state === 'bad' ? 'field-error' : status.state === 'ok' ? 'meta ai-test-ok' : 'meta'} role="status">
                {status.text}
              </p>
            )
          ) : (
            lastTest && (
              <p className={lastTest.state === 'bad' ? 'field-error' : 'meta ai-test-ok'} role="status">
                {lastTest.message} <span className="meta">· tested {testedAgo(lastTest.at, Date.now())}</span>
              </p>
            )
          )}
          {renaming && (
            <input
              className="text-input conn-name"
              value={connection.name}
              aria-label="Connection name"
              maxLength={60}
              autoFocus
              onChange={(event) => change((c) => ({ ...c, name: event.target.value }))}
              onKeyDown={(event) => event.key === 'Enter' && setRenaming(false)}
              onBlur={() => !connection.name.trim() && change((c) => ({ ...c, name: SHORT_NAMES[c.type] }))}
            />
          )}
          <div className="conn-actions">
            {!setup && (
              <button type="button" className="btn btn-link" onClick={() => void test()} disabled={connection.disabled || status.state === 'busy'}>
                Test
              </button>
            )}
            {ready && !connection.disabled && !isActive && (
              <button
                type="button"
                className="btn btn-link"
                onClick={() => onChange({ ...ai, active: { connectionId: connection.id, model: connection.defaultModel } })}
              >
                Make default
              </button>
            )}
            {!setup && (
              <button type="button" className="btn btn-link" aria-expanded={renaming} onClick={() => setRenaming(!renaming)}>
                Rename
              </button>
            )}
            <ConfirmConnectionChange trigger="Remove" title="Remove this AI connection?"
              detail={`This removes ${connection.name}, its settings, and any key stored in BlankLearn for it.`}
              action="Remove connection" onConfirm={() => onRemove(connection.id)} />
          </div>
        </div>
      </div>
    </li>
  );
}

/** Settings → AI: a tile for every connection, closed until pressed, and one to add more. */
export default function AiConnections({ ai, onChange }: { ai: AiSettings; onChange: (ai: AiSettings) => void }) {
  const region = useRef<HTMLDivElement>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  // Different catalogues may finish in the same tick. Merge each result into
  // the latest settings, not another card's render snapshot.
  const aiRef = useRef(ai);
  aiRef.current = ai;
  const commit = (next: AiSettings) => {
    aiRef.current = next;
    onChange(next);
  };
  const focusAfterRemove = useRef<number | null>(null);
  const focusAfterAdd = useRef<'setup' | 'tile' | null>(null);
  const addConnection = (next: AiSettings) => {
    const added = next.connections.at(-1)!;
    // Open only what still needs something from them.
    const setup = providerInfo(added.type).ownEndpoint || !isReady(added, getApiKey(added.id));
    setOpenId(setup ? added.id : null);
    // The chooser disappears at the limit, so move to the new tile then.
    focusAfterAdd.current = setup ? 'setup' : next.connections.length >= MAX_CONNECTIONS ? 'tile' : null;
    commit(next);
  };
  useEffect(() => {
    const target = focusAfterAdd.current;
    if (!target) return;
    focusAfterAdd.current = null;
    const added = [...(region.current?.querySelectorAll<HTMLElement>('.conn') ?? [])].at(-1);
    added?.querySelector<HTMLElement>(target === 'setup' ? '.conn-body input' : '.conn-tile')?.focus();
  }, [ai.connections.length]);
  const remove = (id: string) => {
    const index = ai.connections.findIndex((connection) => connection.id === id);
    if (index < 0) return;
    focusAfterRemove.current = index;
    setOpenId(null);
    setApiKey(id, '');
    commit(removeConnection(aiRef.current, id));
  };
  useEffect(() => {
    const index = focusAfterRemove.current;
    if (index === null) return;
    focusAfterRemove.current = null;
    const remaining = region.current?.querySelectorAll<HTMLButtonElement>('.conn-tile');
    const next = remaining?.[Math.min(index, remaining.length - 1)] ?? region.current?.querySelector<HTMLButtonElement>('.ai-add button');
    next?.focus();
  }, [ai.connections.length]);
  return (
    <div ref={region} className={`ai-connections${ai.connections.length ? ' is-tiles' : ''}${ai.connections.length === 1 ? ' is-one' : ''}`}>
      {ai.connections.length > 0 && (
        <ul role="list" className="conn-list">
          {ai.connections.map((c) => (
            <ConnectionCard key={c.id} ai={ai} aiRef={aiRef} connection={c} open={openId === c.id} onToggle={() => setOpenId(openId === c.id ? null : c.id)} onChange={commit} onRemove={remove} />
          ))}
        </ul>
      )}
      <AddConnection ai={ai} onChange={addConnection} />
    </div>
  );
}
