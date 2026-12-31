/**
 * Reading saved AI settings. The first screen needs this to know whether AI is
 * set up, so it holds only that: the rest of each provider is in
 * providerCatalog.ts and everything done with a connection in connections.ts.
 * Only non-secret details live here; each connection's key is in keyStore.ts,
 * by connection id.
 */

export type ProviderId =
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'openrouter'
  | 'groq'
  | 'deepseek'
  | 'xai'
  | 'mistral'
  | 'together'
  | 'fireworks'
  | 'cerebras'
  | 'cloudflare'
  | 'cohere'
  | 'requesty'
  | 'kilo'
  | 'pollinations'
  | 'custom';

export type ProviderStart = {
  /** Short name for buttons and tiles. */
  short: string;
  /** The model a new connection starts with. */
  defaultModel: string;
  /** The learner supplies the address: their own server or relay. */
  ownEndpoint?: boolean;
};

export const PROVIDER_START: Readonly<Record<ProviderId, ProviderStart>> = {
  openai: { short: 'OpenAI', defaultModel: 'gpt-5-mini' },
  anthropic: { short: 'Claude', defaultModel: 'claude-sonnet-5-5' },
  gemini: { short: 'Gemini', defaultModel: 'gemini-3.5-flash-lite' },
  openrouter: { short: 'OpenRouter', defaultModel: 'openrouter/free' },
  groq: { short: 'Groq', defaultModel: 'openai/gpt-oss-20b' },
  deepseek: { short: 'DeepSeek', defaultModel: 'deepseek-flash' },
  xai: { short: 'xAI', defaultModel: 'grok-4.7' },
  mistral: { short: 'Mistral', defaultModel: 'mistral-small-latest' },
  together: { short: 'Together', defaultModel: 'Qwen/Qwen3.5-9B' },
  fireworks: { short: 'Fireworks', defaultModel: 'accounts/fireworks/models/gpt-oss-120b' },
  cerebras: { short: 'Cerebras', defaultModel: 'qwen-3.8-27b' },
  cloudflare: { short: 'Cloudflare', defaultModel: '@cf/openai/gpt-oss-20b', ownEndpoint: true },
  cohere: { short: 'Cohere', defaultModel: 'command-a-plus-05-2026' },
  requesty: { short: 'Requesty', defaultModel: 'google/gemma-4-31b-it' },
  kilo: { short: 'Kilo', defaultModel: 'nvidia/nemotron-3.5-lightning:free' },
  pollinations: { short: 'Pollinations', defaultModel: 'openai-fast' },
  custom: { short: 'Local server', defaultModel: 'llama3.2', ownEndpoint: true }
};

const isProvider = (v: unknown): v is ProviderId => typeof v === 'string' && Object.hasOwn(PROVIDER_START, v);

/** One model a connection offers. Prices are US dollars per million tokens. */
export type ModelInfo = { id: string; context?: number; tools?: boolean; structured?: boolean; priceIn?: number; priceOut?: number };

/** At most this many models are kept from one provider's list. */
export const MAX_MODELS = 500;

export type AiConnection = {
  /** Stable id, also the key store's key. */
  id: string;
  type: ProviderId;
  name: string;
  /**
   * Endpoint details that are not secret: the learner's server for `custom`, their
   * own relay for `cloudflare`, else ''. Fixed presets take their host from providers.ts, never from here.
   */
  baseUrl: string;
  /** Models offered in the chat's picker, in order. */
  picked: string[];
  defaultModel: string;
  /** The provider's last model list, for search, and when it was fetched. */
  models: ModelInfo[];
  fetchedAt: number | null;
  /** Switched off: kept with its models, but nothing sends to it. */
  disabled: boolean;
  /** The last connection test. Never holds the key. */
  test: ConnectionTest | null;
};

export type ConnectionTest = { state: 'ok' | 'bad'; message: string; at: number };

export type AiChoice = { connectionId: string; model: string };

export type AiSettings = {
  connections: AiConnection[];
  /** What a new chat uses. */
  active: AiChoice | null;
  /** Explainer answer style for explanation replies in Ask AI. On unless turned off. */
  explainerEnabled?: boolean;
  /** Persistent memory in Ask AI (see ai/memory.ts). All on unless turned off; effective only with a connection. */
  memoryEnabled?: boolean;
  /** Let the AI update memory with its memory tool. Off: the tool is not offered. */
  memoryWriteEnabled?: boolean;
  /** Let the AI search past chats. */
  memorySearchEnabled?: boolean;
};

export const MAX_CONNECTIONS = 12;
export const MAX_PICKED = 50;
export const DEFAULT_BASE_URL = 'http://localhost:11434/v1';

export const EMPTY_AI: AiSettings = { connections: [], active: null, explainerEnabled: true, memoryEnabled: true, memoryWriteEnabled: true, memorySearchEnabled: true };

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const modelName = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 200;
const validUrl = (v: unknown): v is string => typeof v === 'string' && v.length <= 300 && /^https?:\/\/\S+$/.test(v);

/** A new connection of a type, with an id no other connection uses. */
export function newConnection(type: ProviderId, existing: readonly AiConnection[]): AiConnection {
  const taken = new Set(existing.map((c) => c.id));
  let id: string = type;
  for (let n = 2; taken.has(id); n += 1) id = `${type}-${n}`;
  const count = existing.filter((c) => c.type === type).length;
  const info = PROVIDER_START[type];
  return {
    id,
    type,
    name: count ? `${PROVIDER_START[type].short} ${count + 1}` : PROVIDER_START[type].short,
    baseUrl: type === 'custom' ? DEFAULT_BASE_URL : '',
    picked: [info.defaultModel],
    defaultModel: info.defaultModel,
    models: [],
    fetchedAt: null,
    disabled: false,
    test: null
  };
}

const MAX_TEST_MESSAGE = 200;

/** A test result to save: the message is already free of the key (provider errors are redacted), and capped. */
export function testResult(state: ConnectionTest['state'], message: string, at: number): ConnectionTest {
  return { state, message: message.slice(0, MAX_TEST_MESSAGE), at };
}

function parseTest(v: unknown): ConnectionTest | null {
  if (!isRecord(v) || (v.state !== 'ok' && v.state !== 'bad')) return null;
  if (typeof v.message !== 'string' || typeof v.at !== 'number' || !Number.isFinite(v.at)) return null;
  return testResult(v.state, v.message, v.at);
}

function parseModels(v: unknown): ModelInfo[] {
  if (!Array.isArray(v)) return [];
  const out: ModelInfo[] = [];
  for (const m of v.slice(0, MAX_MODELS)) {
    if (!isRecord(m) || !modelName(m.id)) continue;
    const info: ModelInfo = { id: m.id };
    if (typeof m.context === 'number' && m.context > 0) info.context = m.context;
    if (typeof m.tools === 'boolean') info.tools = m.tools;
    if (typeof m.structured === 'boolean') info.structured = m.structured;
    if (typeof m.priceIn === 'number' && m.priceIn >= 0) info.priceIn = m.priceIn;
    if (typeof m.priceOut === 'number' && m.priceOut >= 0) info.priceOut = m.priceOut;
    out.push(info);
  }
  return out;
}

export function parseConnection(v: unknown): AiConnection | null {
  if (!isRecord(v) || typeof v.id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(v.id)) return null;
  if (!isProvider(v.type)) return null;
  const type = v.type;
  const picked = Array.isArray(v.picked) ? [...new Set(v.picked.filter(modelName).map((m) => m.trim()))].slice(0, MAX_PICKED) : [];
  const fallback = picked[0] ?? PROVIDER_START[type].defaultModel;
  // A stored baseUrl for a fixed preset is dropped: providers.ts owns those hosts.
  return {
    id: v.id,
    type,
    name: typeof v.name === 'string' && v.name.trim() ? v.name.trim().slice(0, 60) : PROVIDER_START[type].short,
    baseUrl: PROVIDER_START[type].ownEndpoint && validUrl(v.baseUrl) ? v.baseUrl : type === 'custom' ? DEFAULT_BASE_URL : '',
    picked: picked.length ? picked : [fallback],
    defaultModel: modelName(v.defaultModel) ? v.defaultModel.trim() : fallback,
    models: parseModels(v.models),
    fetchedAt: typeof v.fetchedAt === 'number' && Number.isFinite(v.fetchedAt) ? v.fetchedAt : null,
    disabled: v.disabled === true,
    test: parseTest(v.test)
  };
}

/** The three memory switches of a saved settings value; each is on unless explicitly false. */
const memoryFlags = (v: unknown): Pick<AiSettings, 'memoryEnabled' | 'memoryWriteEnabled' | 'memorySearchEnabled'> => {
  const r = isRecord(v) ? v : {};
  return { memoryEnabled: r.memoryEnabled !== false, memoryWriteEnabled: r.memoryWriteEnabled !== false, memorySearchEnabled: r.memorySearchEnabled !== false };
};

/**
 * Saved AI settings. Settings from before connections existed (one provider,
 * a model per provider) become one connection, if the learner had set one up.
 */
export function parseAiSettings(v: unknown): AiSettings {
  if (!isRecord(v)) return { connections: [], active: null, explainerEnabled: true, ...memoryFlags(v) };
  if (!Array.isArray(v.connections)) {
    const provider = isProvider(v.provider) ? v.provider : null;
    const models = isRecord(v.models) ? v.models : {};
    const touched = provider && (provider !== 'openai' || Object.keys(models).length > 0);
    if (!provider || !touched) return { connections: [], active: null, explainerEnabled: v.explainerEnabled !== false, ...memoryFlags(v) };
    const conn = newConnection(provider, []);
    const model = models[provider];
    if (modelName(model)) conn.picked = [(conn.defaultModel = model.trim())];
    if (provider === 'custom' && validUrl(v.customBaseUrl)) conn.baseUrl = v.customBaseUrl;
    return { connections: [conn], active: { connectionId: conn.id, model: conn.defaultModel }, explainerEnabled: v.explainerEnabled !== false, ...memoryFlags(v) };
  }
  const connections: AiConnection[] = [];
  for (const raw of v.connections.slice(0, MAX_CONNECTIONS)) {
    const conn = parseConnection(raw);
    if (conn && !connections.some((c) => c.id === conn.id)) connections.push(conn);
  }
  const a = isRecord(v.active) ? v.active : null;
  const active =
    a && typeof a.connectionId === 'string' && modelName(a.model) && connections.some((c) => c.id === a.connectionId)
      ? { connectionId: a.connectionId, model: a.model.trim() }
      : null;
  return { connections, active, explainerEnabled: v.explainerEnabled !== false, ...memoryFlags(v) };
}

/** Connections that are switched on. */
export function enabledConnections(ai: AiSettings): AiConnection[] {
  return ai.connections.filter((c) => !c.disabled);
}
