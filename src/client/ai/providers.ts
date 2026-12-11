/**
 * Bring-your-own-key AI. The browser calls the learner's chosen provider
 * directly: BlankLearn's server never sees the key, the prompt or the reply.
 * This module only builds requests and reads streamed replies; it never
 * stores anything (see keyStore.ts for where the key lives).
 */

export type ProviderId =
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'openrouter'
  | 'kilo'
  | 'cloudflare'
  | 'groq'
  | 'deepseek'
  | 'xai'
  | 'mistral'
  | 'together'
  | 'fireworks'
  | 'cerebras'
  | 'custom';

/** How a provider speaks: native Anthropic/Gemini formats, or OpenAI chat completions. */
export type ProviderWire = 'openai-compatible' | 'anthropic' | 'gemini';

/**
 * One descriptor per provider. Everything provider-specific (endpoint, key
 * rules, catalogue quirks, which model families take tools) lives here, so
 * request building is driven by the descriptor instead of conditionals.
 * Fixed endpoints are in code, never taken from saved settings: a preset's
 * key can only ever go to that preset's host. Only `custom` (the learner's
 * own server) and Cloudflare's account id (not secret) come from settings.
 */
export type ProviderInfo = {
  id: ProviderId;
  label: string;
  /** Short name for buttons and tiles. */
  short: string;
  wire: ProviderWire;
  defaultModel: string;
  keyRequired: boolean;
  /** Where to create a key. */
  keyUrl?: string;
  keyPlaceholder: string;
  note?: string;
  /**
   * Fixed OpenAI-compatible base URL. Cloudflare's is a template holding
   * `{accountId}`. Absent for the native wire formats and for `custom`,
   * whose base the learner supplies.
   */
  baseUrl?: string;
  /** Cloudflare Workers AI only: the account id goes in the URL path. */
  needsAccountId?: boolean;
  /** Extra headers on chat requests (OpenRouter's x-title). */
  extraHeaders?: Readonly<Record<string, string>>;
  /** The model catalogue is public: no key is sent when listing models. */
  modelsPublic?: boolean;
  /** The model list carries context_length, pricing and supported_parameters (OpenRouter, Kilo). */
  catalogExtras?: boolean;
  /** Drop non-chat models (embeddings, speech, images…) from the model list. */
  filterNonChat?: boolean;
  /** OpenAI's newer models refuse max_tokens. */
  omitMaxTokens?: boolean;
  /** Model families known to accept tools, when the model list doesn't say. */
  toolModels?: RegExp;
  noToolModels?: RegExp;
};

const OPENAI_TOOL_MODELS = /^(gpt-[4-9]|gpt-\d{2}|o\d|chatgpt-)/i;
const OPENAI_NO_TOOLS = /instruct|audio|realtime|search|image/i;

// Fixed endpoints below are the providers' documented OpenAI-compatible base
// URLs (Groq, DeepSeek, xAI, Mistral, Together, Fireworks and Cerebras each
// publish one; Kilo's is at kilo.ai/docs/gateway; Cloudflare's template at
// developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility).
export const PROVIDERS: readonly ProviderInfo[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    short: 'OpenAI',
    wire: 'openai-compatible',
    defaultModel: 'gpt-5-mini',
    keyRequired: true,
    keyUrl: 'https://platform.openai.com/api-keys',
    keyPlaceholder: 'sk-…',
    baseUrl: 'https://api.openai.com/v1',
    filterNonChat: true,
    omitMaxTokens: true,
    toolModels: OPENAI_TOOL_MODELS,
    noToolModels: OPENAI_NO_TOOLS
  },
  {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    short: 'Claude',
    wire: 'anthropic',
    defaultModel: 'claude-sonnet-5-5',
    keyRequired: true,
    keyUrl: 'https://console.anthropic.com/settings/keys',
    keyPlaceholder: 'sk-ant-…'
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    short: 'Gemini',
    wire: 'gemini',
    defaultModel: 'gemini-2.5-flash',
    keyRequired: true,
    keyUrl: 'https://aistudio.google.com/apikey',
    keyPlaceholder: 'AIza…'
  },
  {
    id: 'openrouter',
    label: 'OpenRouter (many models)',
    short: 'OpenRouter',
    wire: 'openai-compatible',
    defaultModel: 'openrouter/auto',
    keyRequired: true,
    keyUrl: 'https://openrouter.ai/keys',
    keyPlaceholder: 'sk-or-…',
    baseUrl: 'https://openrouter.ai/api/v1',
    extraHeaders: { 'x-title': 'BlankLearn' },
    modelsPublic: true,
    catalogExtras: true
  },
  {
    id: 'kilo',
    label: 'Kilo Gateway',
    short: 'Kilo',
    wire: 'openai-compatible',
    defaultModel: 'anthropic/claude-sonnet-4.6',
    // Kilo's gateway serves free models anonymously; paid models need a key.
    keyRequired: false,
    keyUrl: 'https://app.kilo.ai',
    keyPlaceholder: '…',
    note: 'One key for hundreds of models. Free models work without a key; paid models need one. Model ids look like anthropic/claude-sonnet-4.6.',
    baseUrl: 'https://ai-gateway.kilo.ai/api/v1',
    modelsPublic: true,
    catalogExtras: true,
    filterNonChat: true,
    toolModels: /^(anthropic\/claude|openai\/(gpt-[4-9]|gpt-\d{2}|o\d)|google\/gemini|x-ai\/grok|deepseek\/deepseek|moonshotai\/kimi|mistral\/)/i,
    noToolModels: /(embed|image|audio|video|imagine)/i
  },
  {
    id: 'cloudflare',
    label: 'Cloudflare Workers AI',
    short: 'Cloudflare',
    wire: 'openai-compatible',
    defaultModel: '@cf/meta/llama-3.1-8b-instruct',
    keyRequired: true,
    keyUrl: 'https://dash.cloudflare.com/profile/api-tokens',
    keyPlaceholder: '…',
    note: 'Add your Cloudflare account ID in Settings (it is not secret); the API token is the key. The dashboard Workers AI page shows both.',
    baseUrl: 'https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/v1',
    needsAccountId: true,
    filterNonChat: true
  },
  {
    id: 'groq',
    label: 'Groq',
    short: 'Groq',
    wire: 'openai-compatible',
    defaultModel: 'llama-3.1-8b-instant',
    keyRequired: true,
    keyUrl: 'https://console.groq.com/keys',
    keyPlaceholder: 'gsk_…',
    baseUrl: 'https://api.groq.com/openai/v1',
    filterNonChat: true
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    short: 'DeepSeek',
    wire: 'openai-compatible',
    defaultModel: 'deepseek-flash',
    keyRequired: true,
    keyUrl: 'https://platform.deepseek.com/api_keys',
    keyPlaceholder: 'sk-…',
    baseUrl: 'https://api.deepseek.com',
    filterNonChat: true,
    toolModels: /^deepseek-/i
  },
  {
    id: 'xai',
    label: 'xAI (Grok)',
    short: 'xAI',
    wire: 'openai-compatible',
    defaultModel: 'grok-4.7',
    keyRequired: true,
    keyUrl: 'https://console.x.ai',
    keyPlaceholder: 'xai-…',
    baseUrl: 'https://api.x.ai/v1',
    filterNonChat: true,
    toolModels: /^grok-/i,
    noToolModels: /imagine|embed/i
  },
  {
    id: 'mistral',
    label: 'Mistral AI',
    short: 'Mistral',
    wire: 'openai-compatible',
    defaultModel: 'mistral-small-latest',
    keyRequired: true,
    keyUrl: 'https://console.mistral.ai/api-keys',
    keyPlaceholder: '…',
    baseUrl: 'https://api.mistral.ai/v1',
    filterNonChat: true,
    toolModels: /^(mistral-|magistral-|codestral)/i,
    noToolModels: /embed|title|moderation/i
  },
  {
    id: 'together',
    label: 'Together AI',
    short: 'Together',
    wire: 'openai-compatible',
    defaultModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
    keyRequired: true,
    keyUrl: 'https://api.together.ai/settings/projects/~current/api-keys',
    keyPlaceholder: '…',
    baseUrl: 'https://api.together.ai/v1',
    filterNonChat: true
  },
  {
    id: 'fireworks',
    label: 'Fireworks AI',
    short: 'Fireworks',
    wire: 'openai-compatible',
    defaultModel: 'accounts/fireworks/models/gpt-oss-120b',
    keyRequired: true,
    keyUrl: 'https://app.fireworks.ai/settings/users/api-keys',
    keyPlaceholder: 'fw_…',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    filterNonChat: true
  },
  {
    id: 'cerebras',
    label: 'Cerebras',
    short: 'Cerebras',
    wire: 'openai-compatible',
    defaultModel: 'llama-3.3-70b',
    keyRequired: true,
    keyUrl: 'https://cloud.cerebras.ai',
    keyPlaceholder: 'csk-…',
    baseUrl: 'https://api.cerebras.ai/v1',
    filterNonChat: true
  },
  {
    id: 'custom',
    label: 'OpenAI-compatible server',
    short: 'Local server',
    wire: 'openai-compatible',
    defaultModel: 'llama3.2',
    keyRequired: false,
    keyPlaceholder: 'optional',
    note: 'Ollama, LM Studio, vLLM and any server not listed above. A local server must allow requests from this site (Ollama: set OLLAMA_ORIGINS).'
  }
];

export function providerInfo(id: ProviderId): ProviderInfo {
  return PROVIDERS.find((p) => p.id === id) ?? (PROVIDERS[0] as ProviderInfo);
}

/** A Cloudflare account id: letters, digits and dashes, as the dashboard shows it. Not secret. */
const ACCOUNT_ID = /^[A-Za-z0-9-]{1,64}$/;

export const isAccountId = (v: unknown): v is string => typeof v === 'string' && ACCOUNT_ID.test(v.trim());

/** The resolved Workers AI base URL for an account id, or '' when the id is not usable. */
export function cloudflareBaseUrl(accountId: string): string {
  const id = accountId.trim();
  return ACCOUNT_ID.test(id) ? `https://api.cloudflare.com/client/v4/accounts/${id}/ai/v1` : '';
}

const CLOUDFLARE_BASE = /^https:\/\/api\.cloudflare\.com\/client\/v4\/accounts\/([A-Za-z0-9-]{1,64})\/ai\/v1$/;

/** The account id inside a resolved Cloudflare base URL, or '' when it is not one. */
export function cloudflareAccountId(baseUrl: string): string {
  return CLOUDFLARE_BASE.exec(baseUrl.replace(/\/+$/, ''))?.[1] ?? '';
}

export type ChatTurn = { role: 'user' | 'assistant'; content: string };

/** A tool the model may call, described once and mapped to each provider's wire format. */
export type AssistantTool = {
  name: string;
  description: string;
  /** JSON Schema for the arguments: type, properties, required, items, enum and bounds only, so every provider accepts it. */
  parameters: Record<string, unknown>;
};

/** One tool call the model made. `arguments` is the raw JSON text, parsed once by the caller. */
export type ToolCall = {
  id: string;
  name: string;
  arguments: string;
  /** Gemini's thought signature for this call, sent back unchanged. */
  signature?: string;
};

/** A turn in a tool-using conversation: plain turns, a reply that called tools, or one tool's result. */
export type AgentTurn =
  | ChatTurn
  | { role: 'assistant'; content: string; toolCalls: readonly ToolCall[] }
  | { role: 'tool'; callId: string; name: string; content: string };

export type ChatRequest = {
  provider: ProviderId;
  model: string;
  apiKey: string;
  /**
   * Endpoint override, honoured only where the learner owns the address:
   * `custom` (their server) and Cloudflare (the resolved account URL).
   * Fixed presets ignore it and always use their documented host, so a
   * saved or crafted value can never redirect a preset's key elsewhere.
   */
  baseUrl?: string;
  /** Cloudflare Workers AI account id (not secret). Used when baseUrl is not a resolved Cloudflare URL. */
  accountId?: string;
  system: string;
  messages: readonly AgentTurn[];
  /** Tools offered to the model; omitted or empty for a plain chat. */
  tools?: readonly AssistantTool[];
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

const callsOf = (turn: AgentTurn): readonly ToolCall[] => ('toolCalls' in turn ? turn.toolCalls : []);

/** A call's arguments as an object for providers that want one; malformed JSON becomes {}. */
function argsObject(raw: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw || '{}');
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
}

/** Gemini ids this app made up (Gemini sent none), which are not sent back. */
const GEMINI_LOCAL_ID = 'gc-';

function openAiMessages(system: string, turns: readonly AgentTurn[]): unknown[] {
  const out: unknown[] = [{ role: 'system', content: system }];
  for (const t of turns) {
    if (t.role === 'tool') out.push({ role: 'tool', tool_call_id: t.callId, content: t.content });
    else if (callsOf(t).length)
      out.push({
        role: 'assistant',
        content: t.content || null,
        tool_calls: callsOf(t).map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments || '{}' } }))
      });
    else out.push({ role: t.role, content: t.content });
  }
  return out;
}

type Block = Record<string, unknown>;
type AnthropicMessage = { role: 'user' | 'assistant'; content: string | Block[] };

/** Anthropic: tool calls are tool_use blocks; results are tool_result blocks in the next user turn. */
function anthropicMessages(turns: readonly AgentTurn[]): AnthropicMessage[] {
  const out: AnthropicMessage[] = [];
  const add = (role: 'user' | 'assistant', blocks: Block[]) => {
    const last = out[out.length - 1];
    if (last && last.role === role) {
      const before = typeof last.content === 'string' ? (last.content ? [{ type: 'text', text: last.content }] : []) : last.content;
      last.content = [...before, ...blocks];
    } else out.push({ role, content: blocks });
  };
  for (const t of turns) {
    if (t.role === 'tool') add('user', [{ type: 'tool_result', tool_use_id: t.callId, content: t.content }]);
    else if (callsOf(t).length)
      add('assistant', [
        ...(t.content ? [{ type: 'text', text: t.content }] : []),
        ...callsOf(t).map((c) => ({ type: 'tool_use', id: c.id, name: c.name, input: argsObject(c.arguments) }))
      ]);
    else if (out[out.length - 1]?.role === t.role) add(t.role, [{ type: 'text', text: t.content }]);
    else out.push({ role: t.role, content: t.content });
  }
  return out;
}

type GeminiContent = { role: 'user' | 'model'; parts: Block[] };

/** Gemini: calls are functionCall parts of a model turn; results are functionResponse parts of a user turn. */
function geminiContents(turns: readonly AgentTurn[]): GeminiContent[] {
  const out: GeminiContent[] = [];
  const add = (role: 'user' | 'model', parts: Block[]) => {
    const last = out[out.length - 1];
    if (last && last.role === role && parts.some((p) => 'functionResponse' in p) && last.parts.every((p) => 'functionResponse' in p)) last.parts.push(...parts);
    else out.push({ role, parts });
  };
  for (const t of turns) {
    if (t.role === 'tool') {
      const id = t.callId.startsWith(GEMINI_LOCAL_ID) ? {} : { id: t.callId };
      add('user', [{ functionResponse: { ...id, name: t.name, response: { result: t.content } } }]);
    } else if (callsOf(t).length)
      add('model', [
        ...(t.content ? [{ text: t.content }] : []),
        ...callsOf(t).map((c) => ({
          functionCall: { ...(c.id.startsWith(GEMINI_LOCAL_ID) ? {} : { id: c.id }), name: c.name, args: argsObject(c.arguments) },
          ...(c.signature ? { thoughtSignature: c.signature } : {})
        }))
      ]);
    else add(t.role === 'assistant' ? 'model' : 'user', [{ text: t.content }]);
  }
  return out;
}

/**
 * The OpenAI-compatible base URL for a request: the learner's server for
 * `custom`, the account URL for Cloudflare, else the preset's fixed host.
 * '' when the address is missing or unusable (callers say why).
 */
function compatBase(req: Pick<ChatRequest, 'provider' | 'baseUrl' | 'accountId'>): string {
  if (req.provider === 'custom') return trimSlash(req.baseUrl ?? '');
  const info = providerInfo(req.provider);
  if (info.needsAccountId) {
    const given = trimSlash(req.baseUrl ?? '');
    if (CLOUDFLARE_BASE.test(given)) return given;
    return cloudflareBaseUrl(req.accountId ?? cloudflareAccountId(given));
  }
  return trimSlash(info.baseUrl ?? '');
}

/** The HTTP request for one streamed chat reply. Keys go in headers, never in the URL. */
export function buildRequest(req: ChatRequest): { url: string; init: { method: 'POST'; headers: Record<string, string>; body: string } } {
  const model = req.model.trim() || providerInfo(req.provider).defaultModel;
  const tools = req.tools ?? [];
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
          body: JSON.stringify({
            model,
            max_tokens: req.maxTokens ?? 8192,
            system: req.system,
            messages: anthropicMessages(req.messages),
            ...(tools.length ? { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) } : {}),
            stream: true
          })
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
            contents: geminiContents(req.messages),
            ...(tools.length
              ? { tools: [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })) }] }
              : {}),
            // No reply cap: thinking models would spend it before writing anything.
            generationConfig: {}
          })
        }
      };
    default: {
      const info = providerInfo(req.provider);
      const headers: Record<string, string> = { ...json, ...info.extraHeaders };
      if (req.apiKey) headers.authorization = `Bearer ${req.apiKey}`;
      return {
        url: `${compatBase(req)}/chat/completions`,
        init: {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model,
            stream: true,
            // OpenAI's newer models refuse max_tokens; elsewhere it keeps OpenRouter from reserving a model's whole limit.
            ...(info.omitMaxTokens ? {} : { max_tokens: req.maxTokens ?? 8192 }),
            messages: openAiMessages(req.system, req.messages),
            ...(tools.length
              ? { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) }
              : {})
          })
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
  const wire = providerInfo(provider).wire;
  if (wire === 'anthropic') {
    if (value.type === 'message_stop') return { done: true };
    const delta = value.delta;
    return isRecord(delta) && delta.type === 'text_delta' && typeof delta.text === 'string' ? { text: delta.text } : {};
  }
  if (wire === 'gemini') {
    const candidate = Array.isArray(value.candidates) ? value.candidates[0] : undefined;
    const parts = isRecord(candidate) && isRecord(candidate.content) && Array.isArray(candidate.content.parts) ? candidate.content.parts : [];
    const text = parts.map((p: unknown) => (isRecord(p) && typeof p.text === 'string' && p.thought !== true ? p.text : '')).join('');
    return text ? { text } : {};
  }
  const choice = Array.isArray(value.choices) ? value.choices[0] : undefined;
  const content = isRecord(choice) && isRecord(choice.delta) ? choice.delta.content : undefined;
  return typeof content === 'string' && content ? { text: content } : {};
}

/** What a streamed reply carries, the same for every provider. */
export type StreamEvent =
  | { type: 'text'; text: string }
  | { type: 'tool-call-start'; id: string; name: string }
  | { type: 'tool-call-arguments'; id: string; delta: string }
  | { type: 'tool-call-end'; call: ToolCall }
  | { type: 'error'; message: string }
  | { type: 'done' };

type OpenCall = { id: string; name: string; args: string; signature?: string };

/**
 * Reads one reply's events in order. Tool-call arguments arrive in pieces
 * (by index for OpenAI-style streams, by content block for Anthropic) and
 * are joined here; Gemini sends each call whole. `finish` closes any call
 * still open when the stream ends.
 */
export function createStreamReader(provider: ProviderId): { read: (event: SseEvent) => StreamEvent[]; finish: () => StreamEvent[] } {
  const open = new Map<number, OpenCall>();
  let geminiCount = 0;
  let finished = false;
  const end = (key: number): StreamEvent[] => {
    const call = open.get(key);
    if (!call) return [];
    open.delete(key);
    return [{ type: 'tool-call-end', call: { id: call.id, name: call.name, arguments: call.args || '{}', ...(call.signature ? { signature: call.signature } : {}) } }];
  };
  const endAll = (): StreamEvent[] => [...open.keys()].sort((a, b) => a - b).flatMap(end);
  const finish = (): StreamEvent[] => {
    if (finished) return [];
    finished = true;
    return endAll();
  };

  const read = (event: SseEvent): StreamEvent[] => {
    if (event.data === '[DONE]') return [...finish(), { type: 'done' }];
    let value: unknown;
    try {
      value = JSON.parse(event.data);
    } catch {
      return [];
    }
    if (!isRecord(value)) return [];
    const error = isRecord(value.error) && typeof value.error.message === 'string' ? value.error.message : undefined;
    if (error) return [{ type: 'error', message: error }];
    const out: StreamEvent[] = [];
    const wire = providerInfo(provider).wire;

    if (wire === 'anthropic') {
      const index = typeof value.index === 'number' ? value.index : -1;
      if (value.type === 'content_block_start' && isRecord(value.content_block) && value.content_block.type === 'tool_use') {
        const id = typeof value.content_block.id === 'string' ? value.content_block.id : `toolu_${index}`;
        const name = typeof value.content_block.name === 'string' ? value.content_block.name : '';
        open.set(index, { id, name, args: '' });
        out.push({ type: 'tool-call-start', id, name });
      } else if (value.type === 'content_block_delta' && isRecord(value.delta)) {
        const delta = value.delta;
        if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text) out.push({ type: 'text', text: delta.text });
        const call = open.get(index);
        if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string' && call && delta.partial_json) {
          call.args += delta.partial_json;
          out.push({ type: 'tool-call-arguments', id: call.id, delta: delta.partial_json });
        }
      } else if (value.type === 'content_block_stop') out.push(...end(index));
      else if (value.type === 'message_stop') out.push(...finish(), { type: 'done' });
      return out;
    }

    if (wire === 'gemini') {
      const candidate = Array.isArray(value.candidates) ? value.candidates[0] : undefined;
      const parts = isRecord(candidate) && isRecord(candidate.content) && Array.isArray(candidate.content.parts) ? candidate.content.parts : [];
      for (const part of parts) {
        if (!isRecord(part)) continue;
        if (typeof part.text === 'string' && part.text && part.thought !== true) out.push({ type: 'text', text: part.text });
        const fc = part.functionCall;
        if (isRecord(fc) && typeof fc.name === 'string') {
          const id = typeof fc.id === 'string' && fc.id ? fc.id : `${GEMINI_LOCAL_ID}${geminiCount}`;
          geminiCount += 1;
          const args = JSON.stringify(isRecord(fc.args) ? fc.args : {});
          const signature = typeof part.thoughtSignature === 'string' ? part.thoughtSignature : undefined;
          out.push(
            { type: 'tool-call-start', id, name: fc.name },
            { type: 'tool-call-arguments', id, delta: args },
            { type: 'tool-call-end', call: { id, name: fc.name, arguments: args, ...(signature ? { signature } : {}) } }
          );
        }
      }
      return out;
    }

    const choices = Array.isArray(value.choices) ? value.choices : [];
    const choice = choices[0];
    if (!isRecord(choice)) return out;
    const delta = isRecord(choice.delta) ? choice.delta : isRecord(choice.message) ? choice.message : {};
    if (typeof delta.content === 'string' && delta.content) out.push({ type: 'text', text: delta.content });
    const calls = Array.isArray(delta.tool_calls) ? delta.tool_calls : [];
    calls.forEach((raw: unknown, position: number) => {
      if (!isRecord(raw)) return;
      const index = typeof raw.index === 'number' ? raw.index : position;
      const fn = isRecord(raw.function) ? raw.function : {};
      let call = open.get(index);
      if (!call) {
        call = { id: typeof raw.id === 'string' && raw.id ? raw.id : `call_${index}`, name: typeof fn.name === 'string' ? fn.name : '', args: '' };
        open.set(index, call);
        out.push({ type: 'tool-call-start', id: call.id, name: call.name });
      } else if (!call.name && typeof fn.name === 'string') call.name = fn.name;
      if (typeof fn.arguments === 'string' && fn.arguments) {
        call.args += fn.arguments;
        out.push({ type: 'tool-call-arguments', id: call.id, delta: fn.arguments });
      } else if (isRecord(fn.arguments)) {
        // Some compatible servers send the arguments as an object, whole.
        const whole = JSON.stringify(fn.arguments);
        call.args += whole;
        out.push({ type: 'tool-call-arguments', id: call.id, delta: whole });
      }
    });
    if (typeof choice.finish_reason === 'string' && choice.finish_reason) out.push(...endAll());
    return out;
  };
  return { read, finish };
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
 * Stream one reply as events: text, and any tool calls with their arguments
 * joined. Throws AiError with a readable message; an abort ends with an
 * AbortError. A stream that stops mid-call still closes that call.
 */
export async function* streamEvents(req: ChatRequest, signal?: AbortSignal, fetchImpl: typeof fetch = fetch): AsyncGenerator<StreamEvent> {
  const info = providerInfo(req.provider);
  if (info.keyRequired && !req.apiKey.trim()) throw new AiError(`Add your ${info.label} key in Settings first.`);
  if (req.provider === 'custom' && !/^https?:\/\//.test(req.baseUrl ?? '')) throw new AiError('Set the server address in Settings first.');
  if (info.needsAccountId && !compatBase(req)) throw new AiError('Add your Cloudflare account ID in Settings first.');
  const { url, init } = buildRequest(req);
  let res: Response;
  try {
    res = await fetchImpl(url, { ...init, signal });
  } catch (err) {
    if (signal?.aborted || (err as { name?: string } | null)?.name === 'AbortError') throw err;
    throw new AiError(
      req.provider === 'custom'
        ? `Couldn't reach ${trimSlash(req.baseUrl ?? '')}. Check the server is running and allows requests from this site.`
        : `Couldn't reach ${info.label}. Check your connection.`
    );
  }
  if (!res.ok) throw new AiError(await describeFailure(res, req), res.status);

  const reader = createStreamReader(req.provider);
  const decoder = new TextDecoder();
  let buffer = '';
  /** Yields the events; true once the reply has said it is done. */
  const handle = function* (events: readonly StreamEvent[]): Generator<StreamEvent, boolean> {
    for (const event of events) {
      if (event.type === 'error') throw new AiError(redact(`${info.label}: ${event.message}`, req.apiKey));
      if (event.type === 'done') return true;
      yield event;
    }
    return false;
  };
  const drain = (sse: readonly SseEvent[]) => sse.flatMap((e) => reader.read(e));

  if (!res.body) {
    const { events } = parseSse(`${await res.text()}\n\n`);
    yield* handle([...drain(events), ...reader.finish()]);
    return;
  }
  const body = res.body.getReader();
  try {
    for (;;) {
      const { value, done } = await body.read();
      buffer += decoder.decode(value, { stream: !done });
      const { events, rest } = parseSse(done ? `${buffer}\n\n` : buffer);
      buffer = rest;
      if (yield* handle(drain(events))) return;
      if (done) {
        yield* handle(reader.finish());
        return;
      }
    }
  } finally {
    // Stop the download when the reply ends early (done event, abort or error).
    void body.cancel().catch(() => undefined);
  }
}

/** Stream one reply's text, for callers that offer no tools. */
export async function* streamChat(req: ChatRequest, signal?: AbortSignal, fetchImpl: typeof fetch = fetch): AsyncGenerator<string> {
  for await (const event of streamEvents(req, signal, fetchImpl)) if (event.type === 'text') yield event.text;
}

/** One model a connection offers. Prices are US dollars per million tokens. */
export type ModelInfo = { id: string; context?: number; tools?: boolean; priceIn?: number; priceOut?: number };

/** At most this many models are kept from one provider's list. */
export const MAX_MODELS = 500;

/** Not chat models: provider lists also hold speech, image and embedding models. */
const NOT_CHAT = /(embed|whisper|tts|dall-e|moderation|davinci|babbage|transcribe|image|realtime|audio|search-preview|sora|computer-use|video|imagine|voice)/i;

const num = (v: unknown): number | undefined => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined;
};

/** Workers AI model search: `{ result: [{ name: '@cf/…', task, properties: [{ property_id: 'context_window', value }] }] }`. */
function parseCloudflareModels(body: unknown): ModelInfo[] {
  const out: ModelInfo[] = [];
  const list = isRecord(body) && Array.isArray(body.result) ? body.result : [];
  for (const m of list) {
    if (!isRecord(m)) continue;
    const id = typeof m.name === 'string' ? m.name : typeof m.id === 'string' ? m.id : '';
    if (!id.trim() || id.length > 200 || NOT_CHAT.test(id)) continue;
    const task = typeof m.task === 'string' ? m.task : isRecord(m.task) && typeof m.task.name === 'string' ? m.task.name : '';
    if (task && !/text generation/i.test(task)) continue;
    const info: ModelInfo = { id };
    let context: number | undefined = num(m.context_window) ?? num(m.context_length);
    if (context === undefined && Array.isArray(m.properties)) {
      for (const p of m.properties) {
        if (isRecord(p) && p.property_id === 'context_window') context = num(p.value);
      }
    }
    if (context !== undefined) info.context = context;
    out.push(info);
  }
  return out;
}

/** The models in a provider's list response, chat models only, sorted by id. */
export function parseModelList(provider: ProviderId, body: unknown): ModelInfo[] {
  const desc = providerInfo(provider);
  const out: ModelInfo[] = [];
  if (desc.wire === 'gemini') {
    const list = isRecord(body) && Array.isArray(body.models) ? body.models : [];
    for (const m of list) {
      if (!isRecord(m) || typeof m.name !== 'string') continue;
      const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
      if (!methods.includes('generateContent')) continue;
      out.push({ id: m.name.replace(/^models\//, ''), context: num(m.inputTokenLimit), tools: true });
    }
  } else if (desc.needsAccountId) {
    out.push(...parseCloudflareModels(body));
  } else {
    const list = isRecord(body) && Array.isArray(body.data) ? body.data : [];
    for (const m of list) {
      if (!isRecord(m) || typeof m.id !== 'string' || !m.id.trim() || m.id.length > 200) continue;
      if (desc.filterNonChat && NOT_CHAT.test(m.id)) continue;
      const info: ModelInfo = { id: m.id };
      // Some OpenAI-compatible servers state whether a model accepts tools;
      // OpenAI's own list does not, so this stays optional.
      if (typeof m.tools === 'boolean') info.tools = m.tools;
      if (desc.catalogExtras) {
        info.context = num(m.context_length);
        if (Array.isArray(m.supported_parameters)) info.tools = m.supported_parameters.includes('tools');
        const pricing = isRecord(m.pricing) ? m.pricing : {};
        const pin = num(pricing.prompt);
        const pout = num(pricing.completion);
        if (pin !== undefined) info.priceIn = Math.round(pin * 1e6 * 1000) / 1000;
        if (pout !== undefined) info.priceOut = Math.round(pout * 1e6 * 1000) / 1000;
      } else {
        const context = num(m.context_length) ?? num(m.max_context_length);
        if (context !== undefined) info.context = context;
        if (desc.wire === 'anthropic') info.tools = true;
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

/**
 * The request that lists a connection's models. Keys go in headers, never
 * the URL. For Cloudflare, `baseUrl` is the resolved account URL (or pass
 * `accountId`): its OpenAI-compatible `/models` answers 405, so the
 * documented model-search endpoint is used instead.
 */
export function buildModelsRequest(provider: ProviderId, apiKey: string, baseUrl = '', accountId = ''): { url: string; headers: Record<string, string> } {
  const info = providerInfo(provider);
  switch (provider) {
    case 'anthropic':
      return {
        url: 'https://api.anthropic.com/v1/models?limit=1000',
        headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' }
      };
    case 'gemini':
      return { url: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', headers: { 'x-goog-api-key': apiKey } };
    default: {
      if (info.needsAccountId) {
        const id = cloudflareAccountId(baseUrl) || (isAccountId(accountId) ? accountId.trim() : '');
        const url = `https://api.cloudflare.com/client/v4/accounts/${id}/ai/models/search?task=Text%20Generation`;
        return { url, headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {} };
      }
      if (info.modelsPublic) {
        // The catalogue is public; no key needed.
        return { url: `${trimSlash(info.baseUrl ?? '')}/models`, headers: {} };
      }
      const base = provider === 'custom' ? trimSlash(baseUrl) : trimSlash(info.baseUrl ?? '');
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
  fetchImpl: typeof fetch = fetch,
  accountId = ''
): Promise<ModelInfo[]> {
  const info = providerInfo(provider);
  if (info.keyRequired && !info.modelsPublic && !apiKey.trim()) throw new AiError(`Add your ${info.label} key first.`);
  if (provider === 'custom' && !/^https?:\/\//.test(baseUrl)) throw new AiError('Set the server address first.');
  if (info.needsAccountId && !cloudflareAccountId(baseUrl) && !isAccountId(accountId)) throw new AiError('Add your Cloudflare account ID first.');
  const { url, headers } = buildModelsRequest(provider, apiKey, baseUrl, accountId);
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
