/**
 * AI connections: the providers a learner registered in Settings, each with
 * its own models. Only non-secret details live here and in saved settings;
 * each connection's key is in keyStore.ts, in tab memory, by connection id.
 */

import { MAX_MODELS, PROVIDERS, providerInfo, type ModelInfo, type ProviderId } from './providerCatalog';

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

/** Short names for buttons and the model picker, from the provider descriptors. */
export const SHORT_NAMES: Record<ProviderId, string> = Object.fromEntries(PROVIDERS.map((p) => [p.id, p.short])) as Record<ProviderId, string>;

export const EMPTY_AI: AiSettings = { connections: [], active: null, explainerEnabled: true, memoryEnabled: true, memoryWriteEnabled: true, memorySearchEnabled: true };

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const modelName = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 200;
const validUrl = (v: unknown): v is string => typeof v === 'string' && v.length <= 300 && /^https?:\/\/\S+$/.test(v);
/**
 * A browser on an https page blocks or restricts calls to an http server as
 * mixed content. Say so before the learner presses Test or Send; never
 * silently accept a downgrade. A plain http page or an https server is fine.
 */
export function insecureEndpointWarning(pageHref: string, baseUrl: string): string | null {
  try {
    const page = new URL(pageHref);
    const endpoint = new URL(baseUrl);
    if (page.protocol !== 'https:' || endpoint.protocol !== 'http:') return null;
    return 'This page is served over HTTPS, so the browser may block calls to an http:// server as mixed content. Use an https:// endpoint or a tunnel; BlankLearn will not silently downgrade.';
  } catch {
    return null;
  }
}

const CLOUDFLARE_BASE = /^(https?:\/\/[^\s/?#]+)\/([0-9a-f]{32})\/v1$/;

/** The saved address of a Cloudflare relay, or '' until both parts are usable. */
export function cloudflareBaseUrl(relay: string, accountId: string): string {
  const account = accountId.trim().toLowerCase();
  try {
    const url = new URL(/^https?:\/\//i.test(relay.trim()) ? relay.trim() : `https://${relay.trim()}`);
    // The key travels to this address, so plain http is only for a relay on this computer.
    if (url.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1)$/.test(url.hostname)) return '';
    const base = `${url.origin}/${account}/v1`;
    return CLOUDFLARE_BASE.test(base) && url.hostname !== 'api.cloudflare.com' ? base : '';
  } catch {
    return '';
  }
}

/** The relay address and account ID inside a saved Cloudflare address. */
export function cloudflareParts(baseUrl: string): { relay: string; accountId: string } {
  const match = CLOUDFLARE_BASE.exec(baseUrl);
  return { relay: match?.[1] ?? '', accountId: match?.[2] ?? '' };
}

/** A new connection of a type, with an id no other connection uses. */
export function newConnection(type: ProviderId, existing: readonly AiConnection[]): AiConnection {
  const taken = new Set(existing.map((c) => c.id));
  let id: string = type;
  for (let n = 2; taken.has(id); n += 1) id = `${type}-${n}`;
  const count = existing.filter((c) => c.type === type).length;
  const info = providerInfo(type);
  return {
    id,
    type,
    name: count ? `${SHORT_NAMES[type]} ${count + 1}` : SHORT_NAMES[type],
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
  if (!PROVIDERS.some((p) => p.id === v.type)) return null;
  const type = v.type as ProviderId;
  const picked = Array.isArray(v.picked) ? [...new Set(v.picked.filter(modelName).map((m) => m.trim()))].slice(0, MAX_PICKED) : [];
  const fallback = picked[0] ?? providerInfo(type).defaultModel;
  // A stored baseUrl for a fixed preset is dropped: providers.ts owns those hosts.
  return {
    id: v.id,
    type,
    name: typeof v.name === 'string' && v.name.trim() ? v.name.trim().slice(0, 60) : SHORT_NAMES[type],
    baseUrl: providerInfo(type).ownEndpoint && validUrl(v.baseUrl) ? v.baseUrl : type === 'custom' ? DEFAULT_BASE_URL : '',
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
    const provider = PROVIDERS.find((p) => p.id === v.provider)?.id;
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

/**
 * The connection and model to use: the asked-for one if it still exists and is
 * on, else the saved choice, else the first connection that is on.
 */
export function resolveChoice(ai: AiSettings, wanted?: AiChoice | null): { connection: AiConnection; model: string } | null {
  const on = enabledConnections(ai);
  for (const choice of [wanted, ai.active]) {
    const connection = choice && on.find((c) => c.id === choice.connectionId);
    if (connection && choice) {
      // Preserve explicit chat choices, but recover stale saved picks for new chats.
      const model = choice === wanted || connection.picked.includes(choice.model) ? choice.model : connection.defaultModel;
      return { connection, model };
    }
  }
  const first = on[0];
  return first ? { connection: first, model: first.defaultModel } : null;
}

export function updateConnection(ai: AiSettings, id: string, change: (c: AiConnection) => AiConnection): AiSettings {
  const connections = ai.connections.map((c) => (c.id === id ? change(c) : c));
  const updated = connections.find((c) => c.id === id);
  const active = ai.active;
  if (updated && active?.connectionId === id && !updated.picked.includes(active.model)) {
    return { ...ai, connections, active: { connectionId: id, model: updated.defaultModel } };
  }
  return { ...ai, connections };
}

export function removeConnection(ai: AiSettings, id: string): AiSettings {
  const connections = ai.connections.filter((c) => c.id !== id);
  const next = { ...ai, connections };
  if (ai.active?.connectionId !== id) return next;
  // Make the implicit Ask AI fallback visible without changing which model it uses.
  const fallback = resolveChoice({ ...next, active: null });
  return { ...next, active: fallback ? { connectionId: fallback.connection.id, model: fallback.model } : null };
}

/** Add a model to the picker (and make it the default when asked). */
export function pickModel(c: AiConnection, model: string, makeDefault = false): AiConnection {
  const id = model.trim();
  if (!id) return c;
  // At the cap, refuse rather than evict the oldest pick: that is often the
  // default model, and dropping it silently leaves the picker without it.
  if (!c.picked.includes(id) && c.picked.length >= MAX_PICKED) return c;
  const picked = c.picked.includes(id) ? c.picked : [...c.picked, id].slice(-MAX_PICKED);
  return { ...c, picked, defaultModel: makeDefault ? id : c.defaultModel };
}

/** Remove a model from the picker; the default moves to the next one. Keeps at least one. */
export function unpickModel(c: AiConnection, model: string): AiConnection {
  const picked = c.picked.filter((m) => m !== model);
  if (!picked.length) return c;
  return { ...c, picked, defaultModel: c.defaultModel === model ? (picked[0] as string) : c.defaultModel };
}

/** What the provider said about a model, if its list was fetched. */
export function modelInfo(c: AiConnection, model: string): ModelInfo | undefined {
  return c.models.find((m) => m.id === model);
}

/**
 * Whether BlankLearn offers tools to this model (AI-4). What the provider's
 * model list reported wins; without it, the native Anthropic and Gemini
 * formats take tools, and each OpenAI-compatible preset names the model
 * families known to accept them (see its descriptor). Everything else —
 * OpenRouter, custom servers, and presets without a family list — must
 * report support, so models that can't use tools are never sent them.
 */
export function toolSupport(c: AiConnection, model: string): boolean {
  const reported = modelInfo(c, model)?.tools;
  if (reported !== undefined) return reported;
  const info = providerInfo(c.type);
  if (info.wire === 'anthropic' || info.wire === 'gemini') return true;
  if (!info.toolModels) return false;
  return info.toolModels.test(model) && !(info.noToolModels?.test(model) ?? false);
}

/** A recently fetched catalogue is evidence of listed models, never account entitlement. */
export const MODEL_LIST_MAX_AGE = 24 * 60 * 60 * 1000;
export function modelListFresh(c: AiConnection, now = Date.now()): boolean {
  return c.fetchedAt !== null && c.fetchedAt <= now && now - c.fetchedAt < MODEL_LIST_MAX_AGE;
}

/** Explicitly zero input and output token prices; unknown is not free. */
export function zeroTokenPrice(m: ModelInfo | undefined): boolean {
  return m?.priceIn === 0 && m.priceOut === 0;
}

/** Badges for a model, from what the provider reported: "128k ctx", "tools", "$0.15/$0.60 per M" (or "free"). */
export function modelBadges(m: ModelInfo | undefined): string[] {
  if (!m) return [];
  const parts: string[] = [];
  if (m.context) parts.push(`${m.context >= 1000 ? `${Math.round(m.context / 1000)}k` : m.context} ctx`);
  if (m.tools) parts.push('tools');
  if (m.priceIn !== undefined && m.priceOut !== undefined) parts.push(m.priceIn === 0 && m.priceOut === 0 ? 'free' : `$${m.priceIn}/$${m.priceOut} per M`);
  return parts;
}

/** "128k ctx · tools · $0.15/$0.60 per M" for a model, from what the provider reported. */
export function describeModel(m: ModelInfo | undefined): string {
  return modelBadges(m).join(' · ');
}
