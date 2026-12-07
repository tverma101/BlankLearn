import { useState } from 'react';
import { getApiKey, setApiKey, useApiKey } from '../ai/keyStore';
import { AiError, PROVIDERS, providerInfo, streamChat, type ProviderId } from '../ai/providers';
import type { AiSettings } from '../settings';

type Props = {
  ai: AiSettings;
  onChange: (ai: AiSettings) => void;
  /** Smaller form for the chat screen. */
  compact?: boolean;
};

export function modelFor(ai: AiSettings): string {
  return ai.models[ai.provider] ?? providerInfo(ai.provider).defaultModel;
}

/** Provider, model and key. The key field writes to tab memory only. */
export default function AiSetup({ ai, onChange, compact = false }: Props) {
  const info = providerInfo(ai.provider);
  const key = useApiKey(ai.provider);
  const [draftKey, setDraftKey] = useState('');
  const [test, setTest] = useState<{ state: 'idle' | 'busy' | 'ok' | 'bad'; text?: string }>({ state: 'idle' });
  const hasKey = key !== '';
  const ready = hasKey || !info.keyRequired;

  const runTest = async () => {
    setTest({ state: 'busy' });
    try {
      let reply = '';
      for await (const chunk of streamChat({
        provider: ai.provider,
        model: modelFor(ai),
        apiKey: getApiKey(ai.provider),
        baseUrl: ai.customBaseUrl,
        system: 'Reply with the single word OK.',
        messages: [{ role: 'user', content: 'Say OK.' }],
        maxTokens: 16
      })) {
        reply += chunk;
      }
      setTest({ state: 'ok', text: reply.trim() ? `Connected: ${info.label} replied.` : `Connected, but ${info.label} sent an empty reply.` });
    } catch (err) {
      setTest({ state: 'bad', text: err instanceof AiError ? err.message : 'The test failed.' });
    }
  };

  return (
    <div className={`ai-setup${compact ? ' is-compact' : ''}`}>
      <div className="ai-fields">
        <label className="field">
          <span className="field-label">provider</span>
          <select
            className="text-input"
            value={ai.provider}
            onChange={(event) => {
              setTest({ state: 'idle' });
              setDraftKey('');
              onChange({ ...ai, provider: event.target.value as ProviderId });
            }}
          >
            {PROVIDERS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">model</span>
          <input
            className="text-input"
            value={ai.models[ai.provider] ?? ''}
            placeholder={info.defaultModel}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => onChange({ ...ai, models: { ...ai.models, [ai.provider]: event.target.value } })}
          />
        </label>
        {ai.provider === 'custom' && (
          <label className="field field-wide">
            <span className="field-label">server address</span>
            <input
              className="text-input"
              value={ai.customBaseUrl}
              placeholder="http://localhost:11434/v1"
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => onChange({ ...ai, customBaseUrl: event.target.value.trim() })}
            />
          </label>
        )}
      </div>
      {info.note && <p className="meta">{info.note}</p>}

      {hasKey ? (
        <p className="ai-key-row">
          <span className="ai-key-ok">Key added for this tab</span>
          <button type="button" className="btn btn-link" onClick={() => setApiKey(ai.provider, '')}>
            Forget key
          </button>
          <button type="button" className="btn btn-link" onClick={() => void runTest()} disabled={test.state === 'busy'}>
            {test.state === 'busy' ? 'Testing…' : 'Test connection'}
          </button>
        </p>
      ) : (
        <form
          className="ai-key-row"
          onSubmit={(event) => {
            event.preventDefault();
            setApiKey(ai.provider, draftKey);
            setDraftKey('');
            setTest({ state: 'idle' });
          }}
        >
          <label className="sr-only" htmlFor={`ai-key-${compact ? 'c' : 's'}`}>
            {info.label} API key
          </label>
          <input
            id={`ai-key-${compact ? 'c' : 's'}`}
            className="text-input ai-key-input"
            type="password"
            value={draftKey}
            placeholder={`${info.label} key: ${info.keyPlaceholder}`}
            autoComplete="off"
            spellCheck={false}
            data-1p-ignore="true"
            data-lpignore="true"
            onChange={(event) => setDraftKey(event.target.value)}
          />
          <button type="submit" className="btn btn-primary" disabled={!draftKey.trim()}>
            Use key
          </button>
          {!info.keyRequired && (
            <button type="button" className="btn btn-link" onClick={() => void runTest()} disabled={test.state === 'busy'}>
              {test.state === 'busy' ? 'Testing…' : 'Test connection'}
            </button>
          )}
          {info.keyUrl && (
            <a className="btn btn-link" href={info.keyUrl} target="_blank" rel="noreferrer noopener">
              Get a key
            </a>
          )}
        </form>
      )}
      {test.state === 'ok' || test.state === 'bad' ? (
        <p className={test.state === 'ok' ? 'meta ai-test-ok' : 'field-error'} role="status">
          {test.text}
        </p>
      ) : null}
      <p className="meta ai-privacy">
        {ready ? 'Ready. ' : ''}Your key stays in this tab's memory. It isn't saved, isn't in backups and never reaches
        BlankLearn's server. Your browser talks to {ai.provider === 'custom' ? 'your server' : info.label} directly
        {ai.provider === 'custom' ? '' : `, and ${info.label} bills your account for what you use`}. Reloading the page
        forgets the key.
      </p>
    </div>
  );
}
