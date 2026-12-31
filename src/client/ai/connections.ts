/**
 * AI connections: the providers a learner registered in Settings, each with
 * its own models. Only non-secret details live here and in saved settings;
 * each connection's key is in keyStore.ts, in tab memory, by connection id.
 */

import { enabledConnections, MAX_PICKED, type AiChoice, type AiConnection, type AiSettings } from './aiSettings';
import { PROVIDERS, providerInfo, type ModelInfo, type ProviderId } from './providerCatalog';

export * from './aiSettings';

/** Short names for buttons and the model picker, from the provider descriptors. */
export const SHORT_NAMES: Record<ProviderId, string> = Object.fromEntries(PROVIDERS.map((p) => [p.id, p.short])) as Record<ProviderId, string>;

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
