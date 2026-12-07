/**
 * Bring-your-own-key AI. The browser calls the learner's chosen provider
 * directly: BlankLearn's server never sees the key, the prompt or the reply.
 * This module only builds requests and reads streamed replies; it never
 * stores anything (see keyStore.ts for where the key lives).
 */

export type ProviderId = 'openai' | 'anthropic' | 'gemini' | 'openrouter' | 'custom';

export type ProviderInfo = {
  id: ProviderId;
  label: string;
  defaultModel: string;
  keyRequired: boolean;
  /** Where to create a key. */
  keyUrl?: string;
  keyPlaceholder: string;
  note?: string;
};

export const PROVIDERS: readonly ProviderInfo[] = [
  { id: 'openai', label: 'OpenAI', defaultModel: 'gpt-5-mini', keyRequired: true, keyUrl: 'https://platform.openai.com/api-keys', keyPlaceholder: 'sk-…' },
  {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    defaultModel: 'claude-sonnet-5-5',
    keyRequired: true,
    keyUrl: 'https://console.anthropic.com/settings/keys',
    keyPlaceholder: 'sk-ant-…'
  },
  { id: 'gemini', label: 'Google Gemini', defaultModel: 'gemini-2.5-flash', keyRequired: true, keyUrl: 'https://aistudio.google.com/apikey', keyPlaceholder: 'AIza…' },
  {
    id: 'openrouter',
    label: 'OpenRouter (many models)',
    defaultModel: 'openrouter/auto',
    keyRequired: true,
    keyUrl: 'https://openrouter.ai/keys',
    keyPlaceholder: 'sk-or-…'
  },
  {
    id: 'custom',
    label: 'OpenAI-compatible server',
    defaultModel: 'llama3.2',
    keyRequired: false,
    keyPlaceholder: 'optional',
    note: 'Ollama, LM Studio, Groq, Together, vLLM and others. A local server must allow requests from this site (Ollama: set OLLAMA_ORIGINS).'
  }
];

export function providerInfo(id: ProviderId): ProviderInfo {
  return PROVIDERS.find((p) => p.id === id) ?? (PROVIDERS[0] as ProviderInfo);
}

export type ChatTurn = { role: 'user' | 'assistant'; content: string };

export type ChatRequest = {
  provider: ProviderId;
  model: string;
  apiKey: string;
  /** OpenAI-compatible base URL, used by `custom` only. */
  baseUrl?: string;
  system: string;
  messages: readonly ChatTurn[];
  maxTokens?: number;
};

export class AiError extends Error {
  constructor(
    message: string,
    readonly status?: number
  ) {
    super(message);
    this.name = 'AiError';
  }
}

const trimSlash = (url: string) => url.replace(/\/+$/, '');

/** The HTTP request for one streamed chat reply. Keys go in headers, never in the URL. */
export function buildRequest(req: ChatRequest): { url: string; init: { method: 'POST'; headers: Record<string, string>; body: string } } {
  const model = req.model.trim() || providerInfo(req.provider).defaultModel;
  const json = { 'content-type': 'application/json' };
  switch (req.provider) {
    case 'anthropic':
      return {
        url: 'https://api.anthropic.com/v1/messages',
        init: {
          method: 'POST',
          headers: {
            ...json,
            'x-api-key': req.apiKey,
            'anthropic-version': '2023-06-01',
            // Anthropic asks browser callers to opt in: the key is the learner's own, in their own tab.
            'anthropic-dangerous-direct-browser-access': 'true'
          },
          body: JSON.stringify({ model, max_tokens: req.maxTokens ?? 4096, system: req.system, messages: req.messages, stream: true })
        }
      };
    case 'gemini':
      return {
        url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,
        init: {
          method: 'POST',
          headers: { ...json, 'x-goog-api-key': req.apiKey },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: req.system }] },
            contents: req.messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
            generationConfig: { maxOutputTokens: req.maxTokens ?? 4096 }
          })
        }
      };
    default: {
      const base =
        req.provider === 'openai'
          ? 'https://api.openai.com/v1'
          : req.provider === 'openrouter'
            ? 'https://openrouter.ai/api/v1'
            : trimSlash(req.baseUrl ?? '');
      const headers: Record<string, string> = { ...json };
      if (req.apiKey) headers.authorization = `Bearer ${req.apiKey}`;
      if (req.provider === 'openrouter') headers['x-title'] = 'BlankLearn';
      return {
        url: `${base}/chat/completions`,
        init: {
          method: 'POST',
          headers,
          body: JSON.stringify({ model, stream: true, messages: [{ role: 'system', content: req.system }, ...req.messages] })
        }
      };
    }
  }
}

export type SseEvent = { event?: string; data: string };

/** Split complete server-sent events off the front of a buffer; the unfinished tail is returned as `rest`. */
export function parseSse(buffer: string): { events: SseEvent[]; rest: string } {
  const normalized = buffer.replace(/\r\n?/g, '\n');
  const blocks = normalized.split('\n\n');
  const rest = blocks.pop() ?? '';
  const events: SseEvent[] = [];
  for (const block of blocks) {
    let event: string | undefined;
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (data.length) events.push({ event, data: data.join('\n') });
  }
  return { events, rest };
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** Text (or an error) carried by one streamed event. */
export function readDelta(provider: ProviderId, event: SseEvent): { text?: string; error?: string; done?: boolean } {
  if (event.data === '[DONE]') return { done: true };
  let value: unknown;
  try {
    value = JSON.parse(event.data);
  } catch {
    return {};
  }
  if (!isRecord(value)) return {};
  const error = isRecord(value.error) && typeof value.error.message === 'string' ? value.error.message : undefined;
  if (error) return { error };
  if (provider === 'anthropic') {
    if (value.type === 'message_stop') return { done: true };
    const delta = value.delta;
    return isRecord(delta) && delta.type === 'text_delta' && typeof delta.text === 'string' ? { text: delta.text } : {};
  }
  if (provider === 'gemini') {
    const candidate = Array.isArray(value.candidates) ? value.candidates[0] : undefined;
    const parts = isRecord(candidate) && isRecord(candidate.content) && Array.isArray(candidate.content.parts) ? candidate.content.parts : [];
    const text = parts.map((p: unknown) => (isRecord(p) && typeof p.text === 'string' && p.thought !== true ? p.text : '')).join('');
    return text ? { text } : {};
  }
  const choice = Array.isArray(value.choices) ? value.choices[0] : undefined;
  const content = isRecord(choice) && isRecord(choice.delta) ? choice.delta.content : undefined;
  return typeof content === 'string' && content ? { text: content } : {};
}

/** Remove the key from any text that might be shown or kept. */
export function redact(text: string, apiKey: string): string {
  return apiKey && apiKey.length >= 6 ? text.split(apiKey).join('[your key]') : text;
}

/** A readable reason for a failed provider response. */
export async function describeFailure(res: Pick<Response, 'status' | 'text'>, req: Pick<ChatRequest, 'provider' | 'apiKey'>): Promise<string> {
  let detail = '';
  try {
    const raw = await res.text();
    try {
      const body = JSON.parse(raw) as unknown;
      const err: unknown = Array.isArray(body) ? body[0] : body;
      if (isRecord(err)) {
        if (isRecord(err.error) && typeof err.error.message === 'string') detail = err.error.message;
        else if (typeof err.error === 'string') detail = err.error;
        else if (typeof err.message === 'string') detail = err.message;
      }
    } catch {
      detail = raw.slice(0, 200);
    }
  } catch {
    detail = '';
  }
  const label = providerInfo(req.provider).label;
  const lead =
    res.status === 401 || res.status === 403
      ? `${label} rejected the key (${res.status}).`
      : res.status === 404
        ? `${label} doesn't know that model or address (404).`
        : res.status === 429
          ? `${label} says you're over your rate limit or credit (429).`
          : `${label} returned an error (${res.status}).`;
  return redact(detail ? `${lead} ${detail.slice(0, 300)}` : lead, req.apiKey);
}

/**
 * Stream one reply, yielding text as it arrives. Throws AiError with a
 * readable message; an abort ends quietly with an AbortError.
 */
export async function* streamChat(req: ChatRequest, signal?: AbortSignal, fetchImpl: typeof fetch = fetch): AsyncGenerator<string> {
  const info = providerInfo(req.provider);
  if (info.keyRequired && !req.apiKey.trim()) throw new AiError(`Add your ${info.label} key in Settings first.`);
  if (req.provider === 'custom' && !/^https?:\/\//.test(req.baseUrl ?? '')) throw new AiError('Set the server address in Settings first.');
  const { url, init } = buildRequest(req);
  let res: Response;
  try {
    res = await fetchImpl(url, { ...init, signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new AiError(
      req.provider === 'custom'
        ? `Couldn't reach ${trimSlash(req.baseUrl ?? '')}. Check the server is running and allows requests from this site.`
        : `Couldn't reach ${info.label}. Check your connection.`
    );
  }
  if (!res.ok) throw new AiError(await describeFailure(res, req), res.status);

  const decoder = new TextDecoder();
  let buffer = '';
  const handle = function* (events: SseEvent[]): Generator<string, boolean> {
    for (const event of events) {
      const delta = readDelta(req.provider, event);
      if (delta.error) throw new AiError(redact(`${info.label}: ${delta.error}`, req.apiKey));
      if (delta.text) yield delta.text;
      if (delta.done) return true;
    }
    return false;
  };

  if (!res.body) {
    const { events } = parseSse(`${await res.text()}\n\n`);
    yield* handle(events);
    return;
  }
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const { events, rest } = parseSse(done ? `${buffer}\n\n` : buffer);
      buffer = rest;
      if (yield* handle(events)) return;
      if (done) return;
    }
  } finally {
    // Stop the download when the reply ends early (done event, abort or error).
    void reader.cancel().catch(() => undefined);
  }
}

/** One model a connection offers. Prices are US dollars per million tokens. */
export type ModelInfo = { id: string; context?: number; tools?: boolean; priceIn?: number; priceOut?: number };

/** At most this many models are kept from one provider's list. */
export const MAX_MODELS = 500;

/** Not chat models: OpenAI's list also holds speech, image and embedding models. */
const NOT_CHAT = /(embed|whisper|tts|dall-e|moderation|davinci|babbage|transcribe|image|realtime|audio|search-preview|sora|computer-use)/i;

const num = (v: unknown): number | undefined => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined;
};

/** The models in a provider's list response, chat models only, sorted by id. */
export function parseModelList(provider: ProviderId, body: unknown): ModelInfo[] {
  const out: ModelInfo[] = [];
  if (provider === 'gemini') {
    const list = isRecord(body) && Array.isArray(body.models) ? body.models : [];
    for (const m of list) {
      if (!isRecord(m) || typeof m.name !== 'string') continue;
      const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
      if (!methods.includes('generateContent')) continue;
      out.push({ id: m.name.replace(/^models\//, ''), context: num(m.inputTokenLimit), tools: true });
    }
  } else {
    const list = isRecord(body) && Array.isArray(body.data) ? body.data : [];
    for (const m of list) {
      if (!isRecord(m) || typeof m.id !== 'string' || !m.id.trim() || m.id.length > 200) continue;
      if (provider === 'openai' && NOT_CHAT.test(m.id)) continue;
      const info: ModelInfo = { id: m.id };
      if (provider === 'openrouter') {
        info.context = num(m.context_length);
        const params = Array.isArray(m.supported_parameters) ? m.supported_parameters : [];
        info.tools = params.includes('tools');
        const pricing = isRecord(m.pricing) ? m.pricing : {};
        const pin = num(pricing.prompt);
        const pout = num(pricing.completion);
        if (pin !== undefined) info.priceIn = Math.round(pin * 1e6 * 1000) / 1000;
        if (pout !== undefined) info.priceOut = Math.round(pout * 1e6 * 1000) / 1000;
      } else if (provider === 'anthropic') {
        info.tools = true;
      }
      out.push(info);
    }
  }
  const seen = new Set<string>();
  return out
    .filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)))
    .sort((a, b) => a.id.localeCompare(b.id))
    .slice(0, MAX_MODELS);
}

/** The request that lists a connection's models. Keys go in headers, never the URL. */
export function buildModelsRequest(provider: ProviderId, apiKey: string, baseUrl = ''): { url: string; headers: Record<string, string> } {
  switch (provider) {
    case 'anthropic':
      return {
        url: 'https://api.anthropic.com/v1/models?limit=1000',
        headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' }
      };
    case 'gemini':
      return { url: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', headers: { 'x-goog-api-key': apiKey } };
    case 'openrouter':
      // The catalogue is public; no key needed.
      return { url: 'https://openrouter.ai/api/v1/models', headers: {} };
    default: {
      const base = provider === 'openai' ? 'https://api.openai.com/v1' : trimSlash(baseUrl);
      return { url: `${base}/models`, headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {} };
    }
  }
}

/** Ask the provider which models this key can use. Throws AiError with a readable message. */
export async function listModels(
  provider: ProviderId,
  apiKey: string,
  baseUrl = '',
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch
): Promise<ModelInfo[]> {
  const info = providerInfo(provider);
  if (info.keyRequired && provider !== 'openrouter' && !apiKey.trim()) throw new AiError(`Add your ${info.label} key first.`);
  if (provider === 'custom' && !/^https?:\/\//.test(baseUrl)) throw new AiError('Set the server address first.');
  const { url, headers } = buildModelsRequest(provider, apiKey, baseUrl);
  let res: Response;
  try {
    res = await fetchImpl(url, { method: 'GET', headers, signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new AiError(
      provider === 'custom'
        ? `Couldn't reach ${trimSlash(baseUrl)}. Check the server is running and allows requests from this site.`
        : `Couldn't reach ${info.label}. Check your connection.`
    );
  }
  if (!res.ok) throw new AiError(await describeFailure(res, { provider, apiKey }), res.status);
  let body: unknown;
  try {
    body = JSON.parse(await res.text());
  } catch {
    throw new AiError(`${info.label} sent a model list this app can't read. Type the model name instead.`);
  }
  return parseModelList(provider, body);
}
