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

/** How a provider speaks: native Anthropic/Gemini formats, or OpenAI chat completions. */
export type ProviderWire = 'openai-compatible' | 'anthropic' | 'gemini';

/**
 * One descriptor per provider. Everything provider-specific (endpoint, key
 * rules, catalogue quirks, which model families take tools) lives here, so
 * request building is driven by the descriptor instead of conditionals.
 * Fixed endpoints are in code, never taken from saved settings: a preset's
 * key can only ever go to that preset's host. Only `ownEndpoint` providers (the
 * learner's own server, or their own Cloudflare relay) take their address from
 * settings.
 */
/** What it costs to start: nothing and no account, a free account's key, a paid key, or the learner's own computer. */
export type ProviderAccess = 'keyless' | 'free' | 'paid' | 'local';

export type ProviderInfo = {
  id: ProviderId;
  label: string;
  /** Short name for buttons and tiles. */
  short: string;
  wire: ProviderWire;
  access: ProviderAccess;
  /** The learner supplies the address: their own server or relay. */
  ownEndpoint?: boolean;
  defaultModel: string;
  /** More models offered in the picker from the start. */
  alsoOffer?: readonly string[];
  keyRequired: boolean;
  /** Where to create a key. */
  keyUrl?: string;
  keyPlaceholder: string;
  note?: string;
  /** Fixed OpenAI-compatible base URL. Absent for the native wire formats and for `custom`, whose base the learner supplies. */
  baseUrl?: string;
  /** Extra headers on chat requests (OpenRouter's x-title). */
  extraHeaders?: Readonly<Record<string, string>>;
  /** The model catalogue is public: no key is sent when listing models. */
  modelsPublic?: boolean;
  /** The model list carries context size, prices and tool support (OpenRouter, Kilo, Requesty). */
  catalogExtras?: boolean;
  /** Drop non-chat models (embeddings, speech, images…) from the model list. */
  filterNonChat?: boolean;
  /** OpenAI's newer models refuse max_tokens. */
  omitMaxTokens?: boolean;
  /** A fixed text limit for connections that serve a smaller public endpoint. */
  maxPromptChars?: number;
  /** Model families known to accept tools, when the model list doesn't say. */
  toolModels?: RegExp;
  noToolModels?: RegExp;
};

const OPENAI_TOOL_MODELS = /^(gpt-[4-9]|gpt-\d{2}|o\d|chatgpt-)/i;
const OPENAI_NO_TOOLS = /instruct|audio|realtime|search|image/i;

// Fixed endpoints below are the providers' documented OpenAI-compatible base
// URLs, and each one answers browser (CORS) requests. Cloudflare Workers AI
// does not, so its connection goes through a relay the learner runs on their own
// Cloudflare account (cloudflare/ai-relay/). BlankLearn never proxies AI calls.
export const PROVIDERS: readonly ProviderInfo[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    short: 'OpenAI',
    wire: 'openai-compatible',
    access: 'paid',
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
    access: 'paid',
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
    access: 'free',
    defaultModel: 'gemini-3.5-flash-lite',
    keyRequired: true,
    keyUrl: 'https://aistudio.google.com/apikey',
    keyPlaceholder: 'AIza…',
    note: 'On the free tier, Google may use what you send to improve its products.'
  },
  {
    id: 'openrouter',
    label: 'OpenRouter (many models)',
    short: 'OpenRouter',
    wire: 'openai-compatible',
    access: 'free',
    defaultModel: 'openrouter/free',
    keyRequired: true,
    keyUrl: 'https://openrouter.ai/keys',
    keyPlaceholder: 'sk-or-…',
    note: 'Starts on its free models. Some free models keep what you send and may train on it.',
    baseUrl: 'https://openrouter.ai/api/v1',
    extraHeaders: { 'x-title': 'BlankLearn' },
    modelsPublic: true,
    catalogExtras: true
  },
  {
    id: 'groq',
    label: 'Groq',
    short: 'Groq',
    wire: 'openai-compatible',
    access: 'free',
    defaultModel: 'openai/gpt-oss-20b',
    keyRequired: true,
    keyUrl: 'https://console.groq.com/keys',
    keyPlaceholder: 'gsk_…',
    baseUrl: 'https://api.groq.com/openai/v1',
    filterNonChat: true,
    // Groq documents tool calling for these families (and its -tool-use builds).
    toolModels: /^(llama-3\.[13]-|llama3-groq-\d+-tool-use|meta-llama\/llama-4-|mixtral-8x7b|gemma2-9b-it|openai\/gpt-oss-|qwen-qwq-)/i
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    short: 'DeepSeek',
    wire: 'openai-compatible',
    access: 'paid',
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
    access: 'paid',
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
    access: 'paid',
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
    access: 'paid',
    defaultModel: 'Qwen/Qwen3.5-9B',
    keyRequired: true,
    keyUrl: 'https://api.together.ai/settings/projects/~current/api-keys',
    keyPlaceholder: '…',
    baseUrl: 'https://api.together.ai/v1',
    filterNonChat: true,
    // Together documents tool calling for these families.
    toolModels: /(qwen3|kimi-k2|deepseek-v3|gpt-oss-|llama-3[.-][13])/i,
    noToolModels: /embed|rerank|moderation/i
  },
  {
    id: 'fireworks',
    label: 'Fireworks AI',
    short: 'Fireworks',
    wire: 'openai-compatible',
    access: 'paid',
    defaultModel: 'accounts/fireworks/models/gpt-oss-120b',
    keyRequired: true,
    keyUrl: 'https://app.fireworks.ai/settings/users/api-keys',
    keyPlaceholder: 'fw_…',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    filterNonChat: true,
    // Fireworks documents tool calling for these families.
    toolModels: /(llama-v3p1|qwen2p5|qwen3|deepseek-v3|kimi-k2|gpt-oss-)/i,
    noToolModels: /embed|moderation/i
  },
  {
    id: 'cerebras',
    label: 'Cerebras',
    short: 'Cerebras',
    wire: 'openai-compatible',
    access: 'paid',
    defaultModel: 'qwen-3.8-27b',
    keyRequired: true,
    keyUrl: 'https://cloud.cerebras.ai',
    keyPlaceholder: 'csk-…',
    baseUrl: 'https://api.cerebras.ai/v1',
    filterNonChat: true,
    // Cerebras documents tool calling for these families.
    toolModels: /^(llama3\.1|llama-3\.3|llama4|qwen-3)/i
  },
  {
    id: 'cloudflare',
    label: 'Cloudflare Workers AI',
    short: 'Cloudflare',
    wire: 'openai-compatible',
    access: 'free',
    ownEndpoint: true,
    defaultModel: '@cf/openai/gpt-oss-20b',
    keyRequired: true,
    keyUrl: 'https://dash.cloudflare.com/profile/api-tokens',
    keyPlaceholder: 'API token',
    filterNonChat: true,
    // Until the model list is loaded, which reports this per model.
    toolModels: /\/gpt-oss-/i
  },
  {
    id: 'cohere',
    label: 'Cohere',
    short: 'Cohere',
    wire: 'openai-compatible',
    access: 'free',
    defaultModel: 'command-a-plus-05-2026',
    keyRequired: true,
    keyUrl: 'https://dashboard.cohere.com/api-keys',
    keyPlaceholder: 'Trial key',
    note: 'A trial key is free: 1,000 requests a month, not for commercial use.',
    baseUrl: 'https://api.cohere.ai/compatibility/v1',
    filterNonChat: true,
    toolModels: /^command-/i
  },
  {
    id: 'requesty',
    label: 'Requesty (many models)',
    short: 'Requesty',
    wire: 'openai-compatible',
    access: 'free',
    defaultModel: 'google/gemma-4-31b-it',
    keyRequired: true,
    keyUrl: 'https://app.requesty.ai/api-keys',
    keyPlaceholder: 'API key',
    note: 'The free plan covers its free models, 200 requests a day. Requesty may train on what free accounts send.',
    baseUrl: 'https://router.requesty.ai/v1',
    modelsPublic: true,
    catalogExtras: true,
    filterNonChat: true
  },
  // The keyless presets are each operator's own documented no-account service.
  {
    id: 'kilo',
    label: 'Kilo (free models)',
    short: 'Kilo',
    wire: 'openai-compatible',
    access: 'keyless',
    // Lightning completed the browser's flashcard creation check. Ember can
    // use its reply budget on reasoning before returning any study content.
    defaultModel: 'nvidia/nemotron-3.5-lightning:free',
    alsoOffer: ['meta/muse-ember-1.1:free', 'nvidia/nemotron-3-ultra-550b-a55b:free'],
    keyRequired: false,
    keyPlaceholder: 'not needed',
    note: 'Free models with no account, up to 200 requests an hour. A reply can take a minute to start; if so, try another model. They may keep what you send and train on it, so leave out anything private.',
    baseUrl: 'https://ai-gateway.kilo.ai/api/v1',
    modelsPublic: true,
    catalogExtras: true,
    toolModels: /[:/]free$/i
  },
  {
    id: 'pollinations',
    label: 'Pollinations (short questions)',
    short: 'Pollinations',
    wire: 'openai-compatible',
    access: 'keyless',
    defaultModel: 'openai-fast',
    keyRequired: false,
    keyPlaceholder: 'not needed',
    // Answers only from a hosted site: it refuses pages on localhost (403).
    // No toolModels: the tool list alone is over the Classic endpoint’s limit.
    maxPromptChars: 16_000,
    note: 'Quick, short answers: one at a time, 45 seconds apart, 100 a day. Too small for long notes, and it can\'t search or change what you saved. Leave out anything private.',
    baseUrl: 'https://text.pollinations.ai/openai'
  },
  {
    id: 'custom',
    label: 'OpenAI-compatible server',
    short: 'Local server',
    wire: 'openai-compatible',
    access: 'local',
    ownEndpoint: true,
    defaultModel: 'llama3.2',
    keyRequired: false,
    keyPlaceholder: 'optional',
    note: 'Ollama, LM Studio, vLLM and any server not listed above, including your own relay for a provider whose API does not allow browser calls. The server must allow requests from this site (Ollama: set OLLAMA_ORIGINS).'
  }
];

export function providerInfo(id: ProviderId): ProviderInfo {
  return PROVIDERS.find((p) => p.id === id) ?? (PROVIDERS[0] as ProviderInfo);
}

/** Providers/models whose hosted chat API accepts a JSON-schema reply contract. */
export function supportsJsonSchema(provider: ProviderId, model = '', info?: ModelInfo): boolean {
  if (provider === 'openrouter' || provider === 'custom') return info?.structured === true;
  if (provider === 'openai') return !model || /^(gpt-4o|gpt-4\.1|gpt-5|o\d|chatgpt-)/i.test(model);
  if (provider === 'anthropic') return !model || /^claude-(opus|sonnet|haiku)-(?:[4-9]|\d{2})/i.test(model);
  if (provider === 'gemini') return !model || /^gemini-(?:[2-9]|\d{2})/i.test(model);
  return false;
}

/** One image carried by a user turn, as base64 for the provider's wire format (built at send time, never stored). */
export type ChatImagePart = { mime: string; data: string };

/**
 * A user turn's pictures and audio clips (WAV), as base64 parts. Audio goes
 * only to models chatAudio.ts says can hear it; Anthropic never gets audio.
 */
export type ChatTurn = {
  role: 'user' | 'assistant';
  content: string;
  images?: readonly ChatImagePart[];
  audio?: readonly ChatImagePart[];
  /** YouTube links for models that accept a video URL (sources.ts decides); sent as a video part, never fetched by the browser. */
  videoUrls?: readonly string[];
};

const hasMedia = (t: AgentTurn): t is ChatTurn => t.role === 'user' && Boolean(t.images?.length || t.audio?.length || t.videoUrls?.length);
/** OpenAI-style audio format name for a clip ("wav", "mp3"). */
const audioFormat = (mime: string) => (mime === 'audio/mpeg' || mime === 'audio/mp3' ? 'mp3' : 'wav');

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
  | {
      role: 'assistant';
      content: string;
      toolCalls: readonly ToolCall[];
      /** Thinking sent as `reasoning_content`; DeepSeek refuses the tool results unless it comes back. */
      reasoningContent?: string;
    }
  | { role: 'tool'; callId: string; name: string; content: string };

export type ChatRequest = {
  provider: ProviderId;
  model: string;
  apiKey: string;
  /**
   * Endpoint override, honoured only for `ownEndpoint` providers, where the learner owns
   * the address. Fixed presets ignore it and always use their documented
   * host, so a saved or crafted value can never redirect a preset's key.
   */
  baseUrl?: string;
  system: string;
  messages: readonly AgentTurn[];
  /** Tools offered to the model; omitted or empty for a plain chat. */
  tools?: readonly AssistantTool[];
  /** JSON Schema the reply must follow, when the caller knows this model supports structured output. */
  jsonSchema?: { name: string; schema: Record<string, unknown> };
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
        ...('reasoningContent' in t && t.reasoningContent ? { reasoning_content: t.reasoningContent } : {}),
        tool_calls: callsOf(t).map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments || '{}' } }))
      });
    else if (hasMedia(t))
      out.push({
        role: 'user',
        content: [
          { type: 'text', text: t.content },
          ...(t.images ?? []).map((img) => ({ type: 'image_url', image_url: { url: `data:${img.mime};base64,${img.data}` } })),
          ...(t.audio ?? []).map((clip) => ({ type: 'input_audio', input_audio: { data: clip.data, format: audioFormat(clip.mime) } })),
          ...(t.videoUrls ?? []).map((url) => ({ type: 'video_url', video_url: { url } }))
        ]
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
    else if (hasMedia(t) && t.images?.length)
      // Claude has no audio input; a clip reaching here stays out (chatAudio.ts blocks it before sending).
      add('user', [
        ...(t.content ? [{ type: 'text', text: t.content }] : []),
        ...t.images.map((img) => ({ type: 'image', source: { type: 'base64', media_type: img.mime, data: img.data } }))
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
    else if (hasMedia(t))
      add('user', [
        ...(t.content ? [{ text: t.content }] : []),
        ...[...(t.images ?? []), ...(t.audio ?? [])].map((part) => ({ inlineData: { mimeType: part.mime, data: part.data } })),
        // A YouTube link is a fileData part with no mimeType, as Gemini's video docs send it.
        ...(t.videoUrls ?? []).map((url) => ({ fileData: { fileUri: url } }))
      ]);
    else add(t.role === 'assistant' ? 'model' : 'user', [{ text: t.content }]);
  }
  return out;
}

/**
 * The OpenAI-compatible base URL for a request: the learner's own address for
 * `ownEndpoint` providers, else the preset's fixed host.
 */
function compatBase(req: Pick<ChatRequest, 'provider' | 'baseUrl'>): string {
  if (providerInfo(req.provider).ownEndpoint) return trimSlash(req.baseUrl ?? '');
  return trimSlash(providerInfo(req.provider).baseUrl ?? '');
}

/**
 * Connections (endpoint + model) whose server refused `max_tokens` and takes
 * `max_completion_tokens` instead. Learned from a refused request, kept in
 * this tab's memory only, and keyed by endpoint and model — never by key.
 */
const completionTokenModels = new Set<string>();

const tokenParamKey = (req: Pick<ChatRequest, 'provider' | 'model' | 'baseUrl'>): string =>
  `${compatBase(req)}\0${req.model.trim() || providerInfo(req.provider).defaultModel}`;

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
            ...(req.jsonSchema ? { output_config: { format: { type: 'json_schema', schema: req.jsonSchema.schema } } } : {}),
            stream: true
          })
        }
      };
    case 'gemini':
      return {
        url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model.replace(/^models\//, ''))}:streamGenerateContent?alt=sse`,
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
            generationConfig: req.jsonSchema
              ? { responseMimeType: 'application/json', responseJsonSchema: req.jsonSchema.schema }
              : {}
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
            // A server that refused it once (streamEvents) gets the newer name directly from then on.
            ...(info.omitMaxTokens ? {} : { [completionTokenModels.has(tokenParamKey(req)) ? 'max_completion_tokens' : 'max_tokens']: req.maxTokens ?? 8192 }),
            messages: openAiMessages(req.system, req.messages),
            ...(req.jsonSchema
              ? { response_format: { type: 'json_schema', json_schema: { name: req.jsonSchema.name, schema: req.jsonSchema.schema, strict: true } } }
              : {}),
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
    else {
      // A server that replies with one whole JSON body, ignoring the stream
      // request, has no `data:` lines; its body is the event.
      const bare = block.trim();
      if (bare.startsWith('{') || bare.startsWith('[')) events.push({ data: bare });
    }
  }
  return { events, rest };
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** Reply words in a content field: a string, or text/refusal parts some servers send instead. */
function contentText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value
    .map((part) => (isRecord(part) ? (typeof part.text === 'string' ? part.text : typeof part.refusal === 'string' ? part.refusal : '') : ''))
    .join('');
}

/** A streamed error message: an object with a message, or a plain string (some compatible servers send the latter). */
const streamError = (value: Record<string, unknown>): string | undefined =>
  isRecord(value.error) && typeof value.error.message === 'string' ? value.error.message : typeof value.error === 'string' ? value.error : undefined;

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
  const error = streamError(value);
  if (error) return { error };
  const wire = providerInfo(provider).wire;
  if (wire === 'anthropic') {
    if (value.type === 'message') {
      const blocks = Array.isArray(value.content) ? value.content : [];
      const text = blocks.map((b: unknown) => (isRecord(b) && b.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('');
      return text ? { text } : {};
    }
    if (value.type === 'message_stop') return { done: true };
    const delta = value.delta;
    return isRecord(delta) && delta.type === 'text_delta' && typeof delta.text === 'string' ? { text: delta.text } : {};
  }
  if (wire === 'gemini') {
    const feedback = isRecord(value.promptFeedback) ? value.promptFeedback : null;
    if (feedback && typeof feedback.blockReason === 'string' && feedback.blockReason) {
      return { error: typeof feedback.blockReasonMessage === 'string' && feedback.blockReasonMessage ? feedback.blockReasonMessage : `Request blocked by safety settings (${feedback.blockReason})` };
    }
    const candidate = Array.isArray(value.candidates) ? value.candidates[0] : undefined;
    const parts = isRecord(candidate) && isRecord(candidate.content) && Array.isArray(candidate.content.parts) ? candidate.content.parts : [];
    const text = parts.map((p: unknown) => (isRecord(p) && typeof p.text === 'string' && p.thought !== true ? p.text : '')).join('');
    return text ? { text } : {};
  }
  const choice = Array.isArray(value.choices) ? value.choices[0] : undefined;
  const delta = isRecord(choice) ? (isRecord(choice.delta) ? choice.delta : isRecord(choice.message) ? choice.message : null) : null;
  const text = delta ? contentText(delta.content) || contentText(delta.refusal) : '';
  return text ? { text } : {};
}

/** What a streamed reply carries, the same for every provider. */
export type StreamEvent =
  | { type: 'text'; text: string }
  /** The model thinking before it answers. `returned` when the provider wants it back with tool results. */
  | { type: 'reasoning'; text: string; returned?: boolean }
  | { type: 'tool-call-start'; id: string; name: string }
  | { type: 'tool-call-arguments'; id: string; delta: string }
  | { type: 'tool-call-end'; call: ToolCall }
  | { type: 'error'; message: string }
  | { type: 'finish'; reason: string }
  | { type: 'done' }
  /** The body ended with no finish reason and no done marker, but text had arrived. */
  | { type: 'unterminated' };

const THINK_OPEN = '<think>';
const THINK_CLOSE = '</think>';

/**
 * Some models (often on local servers) write their thinking into the reply as
 * a leading `<think>…</think>`. This takes it out; a tag later in the reply is text.
 */
function createThinkSplitter(): { push: (text: string) => StreamEvent[]; flush: () => StreamEvent[] } {
  let state: 'start' | 'inside' | 'after' | 'text' = 'start';
  let held = '';
  const emit = (type: 'text' | 'reasoning', text: string): StreamEvent[] => (text ? [{ type, text }] : []);
  const push = (text: string): StreamEvent[] => {
    if (state === 'text') return emit('text', text);
    held += text;
    if (state === 'start') {
      const lead = held.trimStart();
      if (lead.length < THINK_OPEN.length && THINK_OPEN.startsWith(lead)) return [];
      if (!lead.startsWith(THINK_OPEN)) {
        state = 'text';
        return flush();
      }
      state = 'inside';
      held = lead.slice(THINK_OPEN.length);
    }
    if (state === 'inside') {
      const end = held.indexOf(THINK_CLOSE);
      if (end < 0) {
        // Keep back a tail that could be the start of the closing tag.
        let keep = Math.min(THINK_CLOSE.length - 1, held.length);
        while (keep > 0 && !THINK_CLOSE.startsWith(held.slice(-keep))) keep -= 1;
        const ready = held.slice(0, held.length - keep);
        held = held.slice(held.length - keep);
        return emit('reasoning', ready);
      }
      const thought = held.slice(0, end);
      held = held.slice(end + THINK_CLOSE.length);
      state = 'after';
      return [...emit('reasoning', thought), ...push('')];
    }
    // The blank lines between the closing tag and the reply aren't part of it.
    held = held.trimStart();
    if (!held) return [];
    state = 'text';
    return flush();
  };
  const flush = (): StreamEvent[] => {
    const rest = held;
    held = '';
    return emit(state === 'inside' ? 'reasoning' : 'text', rest);
  };
  return { push, flush };
}

/** Thinking in one OpenAI-style delta: `reasoning_content` (DeepSeek, Moonshot…), or `reasoning` / `reasoning_details` (OpenRouter, Kilo, Groq…). */
function reasoningOf(delta: Record<string, unknown>): StreamEvent[] {
  if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) return [{ type: 'reasoning', text: delta.reasoning_content, returned: true }];
  if (typeof delta.reasoning === 'string' && delta.reasoning) return [{ type: 'reasoning', text: delta.reasoning }];
  const details = Array.isArray(delta.reasoning_details) ? delta.reasoning_details : [];
  const text = details.map((d: unknown) => (isRecord(d) ? (typeof d.text === 'string' ? d.text : typeof d.summary === 'string' ? d.summary : '') : '')).join('');
  return text ? [{ type: 'reasoning', text }] : [];
}

type OpenCall = { id: string; name: string; args: string; signature?: string };

/**
 * Reads one reply's events in order. Tool-call arguments arrive in pieces
 * (by index for OpenAI-style streams, by content block for Anthropic) and
 * are joined here; Gemini sends each call whole. `finish` closes any call
 * still open when the stream ends.
 */
export function createStreamReader(provider: ProviderId): { read: (event: SseEvent) => StreamEvent[]; finish: () => StreamEvent[] } {
  const open = new Map<number, OpenCall>();
  // Index-less OpenAI-style streams: the call most recently touched, so a
  // fragment with neither index nor id continues it instead of position 0.
  let lastIndex: number | null = null;
  let geminiCount = 0;
  let finished = false;
  let sawReplyText = false;
  const think = createThinkSplitter();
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
    return [...think.flush(), ...endAll()];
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
    const error = streamError(value);
    if (error) return [{ type: 'error', message: error }];
    const out: StreamEvent[] = [];
    const wire = providerInfo(provider).wire;

    if (wire === 'anthropic') {
      // A whole message (the stream request was ignored) carries its blocks at once.
      if (Array.isArray(value.content)) {
        for (const [index, block] of value.content.entries()) {
          if (!isRecord(block)) continue;
          if (block.type === 'text' && typeof block.text === 'string') out.push({ type: 'text', text: block.text });
          if (block.type === 'tool_use' && typeof block.name === 'string') {
            const id = typeof block.id === 'string' ? block.id : `toolu_${index}`;
            const args = JSON.stringify(isRecord(block.input) ? block.input : {});
            out.push(
              { type: 'tool-call-start', id, name: block.name },
              { type: 'tool-call-arguments', id, delta: args },
              { type: 'tool-call-end', call: { id, name: block.name, arguments: args } }
            );
          }
        }
        if (typeof value.stop_reason === 'string') out.push({ type: 'finish', reason: value.stop_reason });
        out.push(...finish(), { type: 'done' });
        return out;
      }
      const index = typeof value.index === 'number' ? value.index : -1;
      if (value.type === 'content_block_start' && isRecord(value.content_block) && value.content_block.type === 'tool_use') {
        const id = typeof value.content_block.id === 'string' ? value.content_block.id : `toolu_${index}`;
        const name = typeof value.content_block.name === 'string' ? value.content_block.name : '';
        open.set(index, { id, name, args: '' });
        out.push({ type: 'tool-call-start', id, name });
      } else if (value.type === 'content_block_delta' && isRecord(value.delta)) {
        const delta = value.delta;
        if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text) out.push({ type: 'text', text: delta.text });
        if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking) out.push({ type: 'reasoning', text: delta.thinking });
        const call = open.get(index);
        if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string' && call && delta.partial_json) {
          call.args += delta.partial_json;
          out.push({ type: 'tool-call-arguments', id: call.id, delta: delta.partial_json });
        }
      } else if (value.type === 'content_block_stop') out.push(...end(index));
      else if (value.type === 'message_delta' && isRecord(value.delta) && typeof value.delta.stop_reason === 'string') {
        out.push({ type: 'finish', reason: value.delta.stop_reason });
      } else if (value.type === 'message_stop') out.push(...finish(), { type: 'done' });
      return out;
    }

    if (wire === 'gemini') {
      const feedback = isRecord(value.promptFeedback) ? value.promptFeedback : null;
      if (feedback && typeof feedback.blockReason === 'string' && feedback.blockReason) {
        const reason = typeof feedback.blockReasonMessage === 'string' && feedback.blockReasonMessage ? feedback.blockReasonMessage : `Request blocked by safety settings (${feedback.blockReason})`;
        return [{ type: 'error', message: reason }];
      }
      const candidate = Array.isArray(value.candidates) ? value.candidates[0] : undefined;
      const parts = isRecord(candidate) && isRecord(candidate.content) && Array.isArray(candidate.content.parts) ? candidate.content.parts : [];
      for (const part of parts) {
        if (!isRecord(part)) continue;
        if (typeof part.text === 'string' && part.text) out.push({ type: part.thought === true ? 'reasoning' : 'text', text: part.text });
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
      if (isRecord(candidate) && typeof candidate.finishReason === 'string' && candidate.finishReason) {
        const blocked = ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII'].includes(candidate.finishReason);
        out.push(
          blocked
            ? { type: 'error', message: candidate.finishReason === 'SAFETY' ? 'Request blocked by safety settings (SAFETY)' : `The reply was blocked (${candidate.finishReason})` }
            : { type: 'finish', reason: candidate.finishReason }
        );
      }
      return out;
    }

    const choices = Array.isArray(value.choices) ? value.choices : [];
    const choice = choices[0];
    if (!isRecord(choice)) return out;
    const delta = isRecord(choice.delta) ? choice.delta : isRecord(choice.message) ? choice.message : {};
    out.push(...reasoningOf(delta));
    const replyText = contentText(delta.content) || contentText(delta.refusal);
    if (replyText) {
      sawReplyText = true;
      out.push(...think.push(replyText));
    }
    const calls = Array.isArray(delta.tool_calls) ? delta.tool_calls : [];
    calls.forEach((raw: unknown, position: number) => {
      if (!isRecord(raw)) return;
      // Some compatible servers omit `index` and stream one call at a time:
      // a fragment with a new id opens a new call, and one with neither index
      // nor id continues the call most recently touched.
      const rawId = typeof raw.id === 'string' && raw.id ? raw.id : undefined;
      let index: number;
      if (typeof raw.index === 'number') index = raw.index;
      else if (rawId && [...open.values()].some((c) => c.id === rawId)) index = [...open.entries()].find(([, c]) => c.id === rawId)![0];
      else if (rawId) {
        index = position;
        while (open.has(index)) index += 1;
      } else if (lastIndex !== null && open.has(lastIndex)) index = lastIndex;
      else index = position;
      lastIndex = index;
      const fn = isRecord(raw.function) ? raw.function : {};
      let call = open.get(index);
      if (!call) {
        call = { id: typeof raw.id === 'string' && raw.id ? raw.id : `call_${index}`, name: typeof fn.name === 'string' ? fn.name : '', args: '' };
        open.set(index, call);
        out.push({ type: 'tool-call-start', id: call.id, name: call.name });
      } else {
        // A later fragment may carry the real id the first one lacked; the
        // finished call (and its tool result) must use that id, not ours.
        if (rawId && call.id === `call_${index}`) call.id = rawId;
        if (!call.name && typeof fn.name === 'string') call.name = fn.name;
      }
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
    if (typeof choice.finish_reason === 'string' && choice.finish_reason) {
      if (choice.finish_reason === 'content_filter' && !sawReplyText) {
        out.push(...think.flush(), ...endAll(), { type: 'error', message: 'Request blocked by content filters' });
      } else {
        out.push(...think.flush(), ...endAll(), { type: 'finish', reason: choice.finish_reason });
      }
    }
    return out;
  };
  return { read, finish };
}

const missingAddress = (info: ProviderInfo): string => (info.id === 'cloudflare' ? 'Add your relay address and account ID' : 'Set the server address');

/** Remove the key from any text that might be shown or kept. A short key (a
 * learner's own word for a local server, say) is only removed where it stands
 * alone, so ordinary words containing it survive. */
export function redact(text: string, apiKey: string): string {
  if (!apiKey) return text;
  if (apiKey.length >= 6) return text.split(apiKey).join('[your key]');
  const escaped = apiKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`, 'g'), '[your key]');
}

function failureLead(label: string, keyless: boolean, status: number): string {
  // Pollinations answers 402, not 429, when its free allowance is used up.
  if (keyless && (status === 402 || status === 429)) return `You've reached ${label}'s free limit (${status}). Wait a minute, or use another AI connection.`;
  if (keyless && (status === 401 || status === 403)) return `${label} needs an account for that model (${status}). Choose a free model.`;
  if (status === 401 || status === 403) return `${label} rejected the key (${status}).`;
  if (status === 404) return `${label} doesn't know that model or address (404).`;
  if (status === 413) return `This is too long for ${label} (413). Remove an attachment or start a new chat.`;
  if (status === 429) return `${label} says you're over your rate limit or credit (429).`;
  return `${label} returned an error (${status}).`;
}

/** "Try again in about N minutes." from a Retry-After delay-seconds header, when present. */
function retryHint(res: Pick<Response, 'headers'>): string {
  const secs = +(res.headers.get('retry-after') ?? '');
  return secs > 0 ? ` Retry in about ${Math.max(1, Math.ceil(secs / 60))} min.` : '';
}

/** A readable reason for a failed provider response. */
export async function describeFailure(
  res: Pick<Response, 'status' | 'text' | 'headers'>,
  req: Pick<ChatRequest, 'provider' | 'apiKey'>
): Promise<string> {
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
        // Cloudflare's own envelope: { errors: [{ message }] }.
        else if (Array.isArray(err.errors) && isRecord(err.errors[0]) && typeof err.errors[0].message === 'string') detail = err.errors[0].message;
      }
    } catch {
      // A gateway or proxy error page is markup, not a message: never show it raw.
      detail = /^\s*</.test(raw) ? '' : raw.slice(0, 200);
    }
  } catch {
    detail = '';
  }
  const { label, access } = providerInfo(req.provider);
  const lead = failureLead(label, access === 'keyless', res.status);
  const hint = res.status === 429 ? retryHint(res) : '';
  return redact(detail ? `${lead} ${detail.slice(0, 300)}${hint}` : `${lead}${hint}`, req.apiKey);
}

function unreachableMessage(info: ProviderInfo, baseUrl = ''): string {
  return info.ownEndpoint
    ? `Couldn't reach ${trimSlash(baseUrl)}. Check the server is running and allows requests from this site.`
    : `Couldn't reach ${info.label}. Check your connection, and that the provider allows direct browser requests.`;
}

/** A transport failure, retryable only before anything was yielded. */
class UnreachableError extends AiError {}

/** Retries before the first byte: a rate limit or a gateway blip should not lose the turn. */
const STREAM_RETRIES = 2;
const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);
const MAX_RETRY_WAIT_MS = 20_000;
const STREAM_INACTIVITY_MS = 120_000;

/** How long to wait before retrying: the Retry-After the provider asked for (capped), else a short backoff. */
function retryDelayMs(attempt: number, res: Response | null): number {
  const header = (res?.headers.get('retry-after') ?? '').trim();
  if (header) {
    const secs = Number(header);
    if (Number.isFinite(secs)) return Math.min(Math.max(secs, 0) * 1000, MAX_RETRY_WAIT_MS);
    const when = Date.parse(header);
    if (Number.isFinite(when)) return Math.min(Math.max(when - Date.now(), 0), MAX_RETRY_WAIT_MS);
  }
  return 500 * 2 ** attempt;
}

const abortReason = (signal?: AbortSignal) => signal?.reason ?? new DOMException('Aborted', 'AbortError');

/** Wait `ms`, unless the learner stops first. */
function waitMs(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReason(signal));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReason(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Stream one reply as events: text, and any tool calls with their arguments
 * joined. Throws AiError with a readable message; an abort ends with an
 * AbortError. A stream that stops mid-call still closes that call.
 *
 * A 429/502/503/504 or a network failure is retried (at most twice) only
 * while nothing has been yielded yet — once the learner has seen part of a
 * reply, retrying would repeat it, so the failure stands. `retrySleep`
 * overrides the wait between attempts (tests pass an instant one).
 *
 * A 400 that refuses `max_tokens` before anything arrives is retried once,
 * at once, with `max_completion_tokens`; that endpoint and model then keep
 * the newer name for this tab session (see buildRequest).
 */
export async function* streamEvents(
  req: ChatRequest,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
  retrySleep?: (ms: number) => Promise<void>
): AsyncGenerator<StreamEvent> {
  const controller = new AbortController();
  const abort = () => controller.abort(abortReason(signal));
  if (signal?.aborted) throw abortReason(signal);
  signal?.addEventListener('abort', abort, { once: true });
  const timeout = new AiError(`${providerInfo(req.provider).short} hasn’t sent any new output for two minutes. Try again or choose another model.`);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const keepAlive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(timeout), STREAM_INACTIVITY_MS);
  };
  keepAlive();
  try {
    yield* streamEventsWithRetry(req, controller.signal, fetchImpl, retrySleep, keepAlive);
  } catch (error) {
    if (controller.signal.reason === timeout) throw timeout;
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

async function* streamEventsWithRetry(
  req: ChatRequest,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
  retrySleep: ((ms: number) => Promise<void>) | undefined,
  keepAlive: () => void
): AsyncGenerator<StreamEvent> {
  const info = providerInfo(req.provider);
  if (info.keyRequired && !req.apiKey.trim()) throw new AiError(`Add your ${info.label} key in Settings first.`);
  if (info.ownEndpoint && !/^https?:\/\//.test(req.baseUrl ?? '')) throw new AiError(`${missingAddress(info)} in Settings first.`);
  if (info.maxPromptChars !== undefined) {
    const toolChars = req.tools?.length ? JSON.stringify(req.tools).length : 0;
    const promptChars = req.messages.reduce((size, turn) => size + turn.content.length, req.system.length + toolChars);
    if (promptChars > info.maxPromptChars) {
      throw new AiError(`This is too long for ${info.short}. Shorten the text, remove an attachment, or choose another model.`);
    }
  }
  let { url, init } = buildRequest(req);
  let tokenRetried = false;
  const unreachable = unreachableMessage(info, req.baseUrl);
  const sleep = retrySleep ?? ((ms: number) => waitMs(ms, signal));
  let yielded = false;
  const noteYield = () => {
    yielded = true;
    keepAlive();
  };
  for (let attempt = 0; ; attempt += 1) {
    let res: Response;
    try {
      res = await fetchImpl(url, { ...init, signal });
    } catch (err) {
      if (signal?.aborted || (err as { name?: string } | null)?.name === 'AbortError') throw err;
      if (attempt < STREAM_RETRIES) {
        await sleep(retryDelayMs(attempt, null));
        continue;
      }
      throw new UnreachableError(unreachable);
    }
    if (!res.ok) {
      if (attempt < STREAM_RETRIES && RETRYABLE_STATUS.has(res.status)) {
        void res.body?.cancel().catch(() => undefined);
        await sleep(retryDelayMs(attempt, res));
        continue;
      }
      // Before any reply bytes: a server that refuses the `max_tokens` this
      // request sent (the newer name is already sent once it is remembered,
      // and some presets send neither) gets one immediate retry under that
      // newer name, and keeps it this session. Only the readable, redacted
      // error text is matched against.
      if (!tokenRetried && res.status === 400 && info.wire === 'openai-compatible' && init.body.includes('"max_tokens"')) {
        const message = await describeFailure(res, req);
        if (/max_completion_tokens/.test(message) || (/max_tokens/.test(message) && /(unsupported|not supported|unknown parameter)/i.test(message))) {
          tokenRetried = true;
          completionTokenModels.add(tokenParamKey(req));
          ({ url, init } = buildRequest(req));
          attempt -= 1;
          continue;
        }
        throw new AiError(message, res.status);
      }
      throw new AiError(await describeFailure(res, req), res.status);
    }
    try {
      yield* streamResponse(res, req, info, unreachable, signal, noteYield);
      return;
    } catch (err) {
      // A drop before the first event is a reply that never started; give it
      // the same bounded retry as a failed fetch. Don't replay a stream
      // that already yielded output.
      if (!yielded && attempt < STREAM_RETRIES && err instanceof UnreachableError) {
        await sleep(retryDelayMs(attempt, null));
        continue;
      }
      throw err;
    }
  }
}

/** The events of one accepted response, calling `noteYield` as each event goes out. */
async function* streamResponse(
  res: Response,
  req: ChatRequest,
  info: ProviderInfo,
  unreachable: string,
  signal: AbortSignal | undefined,
  noteYield: () => void
): AsyncGenerator<StreamEvent> {
  const reader = createStreamReader(req.provider);
  const decoder = new TextDecoder();
  let buffer = '';
  let finished = false;
  /** What arrived: 1 for reply text, 2 for a started tool call. */
  let arrived = 0;
  /** Yields the events; true once the reply has said it is done. */
  const handle = function* (events: readonly StreamEvent[]): Generator<StreamEvent, boolean> {
    for (const event of events) {
      if (event.type === 'error') throw new AiError(redact(`${info.label}: ${event.message}`, req.apiKey));
      if (event.type === 'finish') finished = true;
      if (event.type === 'text' && event.text) arrived |= 1;
      else if (event.type === 'tool-call-start') arrived |= 2;
      if (event.type === 'done') return true;
      noteYield();
      yield event;
    }
    return false;
  };
  const drain = (sse: readonly SseEvent[]) => sse.flatMap((e) => reader.read(e));
  /**
   * The body ended. Said it was finished: nothing more. A started tool call
   * or no text at all still fails mid-reply; text alone is kept and marked
   * `unterminated`, so the caller can say it may be cut off.
   */
  const endOfBody = function* (): Generator<StreamEvent> {
    if (finished) return;
    if (arrived !== 1) throw new AiError(`${info.label} stopped mid-reply.`);
    yield* handle([{ type: 'unterminated' }]);
  };

  if (!res.body) {
    let bodyText: string;
    try {
      bodyText = await res.text();
    } catch (err) {
      if (signal?.aborted || (err as { name?: string } | null)?.name === 'AbortError') throw err;
      throw new UnreachableError(unreachable);
    }
    const { events } = parseSse(`${bodyText}\n\n`);
    if (yield* handle([...drain(events), ...reader.finish()])) return;
    yield* endOfBody();
    return;
  }
  const body = res.body.getReader();
  try {
    for (;;) {
      let value: Uint8Array | undefined;
      let done: boolean;
      try {
        ({ value, done } = await body.read());
      } catch (err) {
        if (signal?.aborted || (err as { name?: string } | null)?.name === 'AbortError') throw err;
        // A finish event already confirmed the reply, even if the transport
        // didn't close cleanly afterward.
        if (finished) return;
        throw new UnreachableError(arrived ? 'Connection dropped mid-reply.' : unreachable);
      }
      buffer += decoder.decode(value, { stream: !done });
      const { events, rest } = parseSse(done ? `${buffer}\n\n` : buffer);
      buffer = rest;
      if (yield* handle(drain(events))) return;
      if (done) {
        if (yield* handle(reader.finish())) return;
        // No finish reason and no done marker: what arrived has been yielded.
        // Text alone is kept, marked unterminated; a started tool call or an
        // empty reply still fails rather than passing off as complete.
        yield* endOfBody();
        return;
      }
    }
  } finally {
    // Stop the download when the reply ends early (done event, abort or error).
    void body.cancel().catch(() => undefined);
  }
}

/** Whether a reply stopped because it ran out of room, not because it was finished. */
export const lengthLimited = (reason: string): boolean => ['length', 'maxtokens', 'maxoutputtokens'].includes(reason.toLowerCase().replace(/[_-]/g, ''));

/** The part of a continuation that is genuinely new, when a model repeats its tail or restarts. */
export function continuationAddition(before: string, next: string): string {
  if (next.startsWith(before)) return next.slice(before.length);
  // A restart that stopped before reaching the cut-off point adds nothing new.
  if (next.length >= 8 && before.startsWith(next)) return '';
  const longest = Math.min(before.length, next.length);
  for (let size = longest; size >= 8; size -= 1) {
    if (before.endsWith(next.slice(0, size))) return next.slice(size);
  }
  return next;
}

/** Stream one reply's text, continuing a length-limited reply before failing clearly. */
export async function* streamChat(
  req: ChatRequest,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
  retrySleep?: (ms: number) => Promise<void>
): AsyncGenerator<string> {
  const maxContinuations = 2;
  let continued = '';
  let baseReq = req;
  let schemaRetried = false;
  for (let attempt = 0; ; attempt += 1) {
    const continuation = continued
      ? [
          { role: 'assistant' as const, content: continued },
          {
            role: 'user' as const,
            content: 'Continue exactly where the reply stopped. Do not repeat anything, restart, add an introduction, or wrap the remainder in Markdown.'
          }
        ]
      : [];
    // A schema constrains each whole response. A continuation must be allowed
    // to be the naked remainder of the first JSON response, not a new object.
    const continuedReq: ChatRequest = { ...baseReq, messages: [...baseReq.messages, ...continuation] };
    if (continued) delete continuedReq.jsonSchema;
    const continuing = continued.length > 0;
    let part = '';
    let finishReason = '';
    try {
      for await (const event of streamEvents(continuedReq, signal, fetchImpl, retrySleep)) {
        if (event.type === 'text') {
          part += event.text;
          // Continuations are buffered so a repeated tail can be removed before
          // it becomes part of the visible reply.
          if (!continuing) yield event.text;
        } else if (event.type === 'finish') finishReason = event.reason;
      }
    } catch (error) {
      // Some compatible models reject a schema parameter they do not know.
      // Before any bytes arrive, retry the same prompt without enforcement;
      // its Markdown and loose-JSON readers remain the fallback.
      if (!continuing && !schemaRetried && !part && baseReq.jsonSchema && error instanceof AiError && (error.status === 400 || error.status === 422)) {
        schemaRetried = true;
        baseReq = { ...baseReq };
        delete baseReq.jsonSchema;
        attempt -= 1;
        continue;
      }
      throw error;
    }
    if (!continuing && !part.trim() && lengthLimited(finishReason)) {
      throw new AiError('This reply hit the provider\'s length limit before writing an answer. Try a model with a larger output limit.');
    }
    const addition = continuing ? continuationAddition(continued, part) : part;
    if (continuing && addition) yield addition;
    // An empty continuation means the model repeated the partial reply and
    // stopped. Treating that as finished would save the cut-off half as whole.
    if (!lengthLimited(finishReason) && (!continuing || addition)) return;
    continued += addition;
    if (attempt >= maxContinuations) {
      throw new AiError('This reply was cut off by the provider\'s length limit after several attempts. Try fewer cards or a model with a larger output limit.');
    }
  }
}

/** One model a connection offers. Prices are US dollars per million tokens. */
export type ModelInfo = { id: string; context?: number; tools?: boolean; structured?: boolean; priceIn?: number; priceOut?: number };

/** At most this many models are kept from one provider's list. */
export const MAX_MODELS = 500;

/** Not chat models: provider lists also hold speech, image and embedding models. */
/** Chat models that hear audio despite "audio" in their name (gpt-audio, gpt-4o-audio-preview…). Realtime ones stay out. */
const AUDIO_CHAT = /^(gpt-audio|gpt-4o(-mini)?-audio)(?!.*realtime)/i;
const NOT_CHAT = /(embed|whisper|tts|dall-e|moderation|davinci|babbage|transcribe|image|realtime|audio|search-preview|sora|computer-use|video|imagine|voice)/i;

const num = (v: unknown): number | undefined => {
  const n = typeof v === 'string' && /^\d+(?:\.\d*)?(?:e[+-]?\d+)?$/i.test(v.trim()) ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return undefined;
  // A nonzero decimal string can underflow to zero in JavaScript. Do not
  // turn that invalid price into a confirmed free token rate.
  if (n === 0 && typeof v === 'string' && /[1-9]/.test(v.split(/e/i)[0]!)) return undefined;
  return n;
};

/** Convert a provider's per-token rate to a representable per-million rate. */
const perMillion = (v: number | undefined): number | undefined => {
  const price = v === undefined ? NaN : Number((v * 1e6).toPrecision(12));
  return Number.isFinite(price) ? price : undefined;
};

/** Accept real model identifiers, including valid entries filtered out of chat. */
const modelId = (row: unknown, gemini: boolean): string | undefined => {
  if (!isRecord(row)) return undefined;
  const raw = gemini ? row.name : row.id;
  if (typeof raw !== 'string') return undefined;
  const id = gemini ? raw.replace(/^models\//, '') : raw;
  return id.trim() && id.length <= 200 ? id : undefined;
};

/** The models in a provider's list response, chat models only, sorted by id. */
export function parseModelList(provider: ProviderId, body: unknown): ModelInfo[] {
  const desc = providerInfo(provider);
  const out: ModelInfo[] = [];
  if (desc.wire === 'gemini') {
    const list = isRecord(body) && Array.isArray(body.models) ? body.models : [];
    for (const m of list) {
      if (!isRecord(m)) continue;
      const id = modelId(m, true);
      if (!id) continue;
      const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
      if (!methods.includes('generateContent')) continue;
      out.push({ id, context: num(m.inputTokenLimit), tools: true });
    }
  } else {
    const list = isRecord(body) && Array.isArray(body.data) ? body.data : [];
    for (const m of list) {
      if (!isRecord(m)) continue;
      const id = modelId(m, false);
      if (!id) continue;
      if (desc.filterNonChat && NOT_CHAT.test(id) && !AUDIO_CHAT.test(id)) continue;
      // Router lists can include audio/image-only models (sometimes with zero token
      // prices but a per-request charge). The chat route needs text output.
      const architecture = isRecord(m.architecture) ? m.architecture : {};
      if (Array.isArray(architecture.output_modalities) && !architecture.output_modalities.includes('text')) continue;
      if (Array.isArray(architecture.input_modalities) && !architecture.input_modalities.includes('text')) continue;
      if (provider === 'requesty' && typeof m.api === 'string' && m.api !== 'chat') continue;
      const info: ModelInfo = { id };
      // Some OpenAI-compatible servers state whether a model accepts tools;
      // OpenAI's own list does not, so this stays optional.
      if (typeof m.tools === 'boolean') info.tools = m.tools;
      if (m.structured === true || m.structured_outputs === true) info.structured = true;
      if (desc.catalogExtras) {
        info.context = num(m.context_length) ?? num(m.context_window);
        if (typeof m.supports_tool_calling === 'boolean') info.tools = m.supports_tool_calling;
        if (Array.isArray(m.supported_parameters)) {
          info.tools = m.supported_parameters.includes('tools');
          if (m.supported_parameters.includes('structured_outputs')) info.structured = true;
        }
        const pricing = isRecord(m.pricing) ? m.pricing : {};
        const pin = num(pricing.prompt) ?? num(m.input_price);
        const pout = num(pricing.completion) ?? num(m.output_price);
        // Do not round a tiny charge to zero, or infer free from a blank string.
        const priceIn = perMillion(pin);
        const priceOut = perMillion(pout);
        if (priceIn !== undefined) info.priceIn = priceIn;
        if (priceOut !== undefined) info.priceOut = priceOut;
        // A zero token rate alone does not establish free access if other
        // costs are listed or the provider explicitly says a model is paid.
        const otherCharges = Object.entries(pricing).some(([k, v]) => k !== 'prompt' && k !== 'completion' && num(v) !== undefined && num(v)! > 0);
        const chargedTier = Array.isArray(m.pricing) && m.pricing.some((tier) =>
          isRecord(tier) && ['input_price', 'output_price', 'cached_price', 'caching_price'].some((k) => (num(tier[k]) ?? 0) > 0));
        const extraCharge = otherCharges || chargedTier || (num(m.cached_price) ?? 0) > 0 || (num(m.caching_price) ?? 0) > 0;
        const zeroTokens = pin === 0 && pout === 0;
        // Kilo's keyless connection can use only the live free catalogue.
        // Prefer its explicit access flag, not names ending in :free.
        if (provider === 'kilo' && (m.isFree === false || !zeroTokens || extraCharge)) continue;
        if (zeroTokens && (extraCharge || m.isFree === false)) {
          delete info.priceIn;
          delete info.priceOut;
        }
      } else {
        const context = num(m.context_length) ?? num(m.max_context_length);
        if (context !== undefined) info.context = context;
        if (desc.wire === 'anthropic') info.tools = true;
      }
      out.push(info);
    }
  }
  const seen = new Set<string>();
  const paid = (m: ModelInfo) => (m.priceIn === 0 && m.priceOut === 0 ? 0 : 1);
  return out
    .filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)))
    // A list over the cap keeps its free models: a free key can't use the rest.
    .sort((a, b) => paid(a) - paid(b) || a.id.localeCompare(b.id))
    .slice(0, MAX_MODELS)
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** The request that lists a connection's models. Keys go in headers, never the URL. */
export function buildModelsRequest(provider: ProviderId, apiKey: string, baseUrl = ''): { url: string; headers: Record<string, string> } {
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
      if (info.modelsPublic) {
        // The catalogue is public; no key needed.
        return { url: `${trimSlash(info.baseUrl ?? '')}/models`, headers: {} };
      }
      const base = info.ownEndpoint ? trimSlash(baseUrl) : trimSlash(info.baseUrl ?? '');
      return { url: `${base}/models`, headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {} };
    }
  }
}

/** Ask for the provider's current model catalogue (public when supported, not account entitlement). */
export async function listModels(provider: ProviderId, apiKey: string, baseUrl = '', signal?: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<ModelInfo[]> {
  const info = providerInfo(provider);
  if (info.keyRequired && !info.modelsPublic && !apiKey.trim()) throw new AiError(`Add your ${info.label} key first.`);
  if (info.ownEndpoint && !/^https?:\/\//.test(baseUrl)) throw new AiError(`${missingAddress(info)} first.`);
  const { url, headers } = buildModelsRequest(provider, apiKey, baseUrl);
  const rows: unknown[] = [];
  const field = info.wire === 'gemini' ? 'models' : 'data';
  const seen = new Set<string>();
  let nextUrl = url;
  // Follow only documented cursor fields at the same pinned provider URL.
  // Never follow a catalogue's arbitrary "next" URL with a user's key.
  for (let page = 0; page < 8; page++) {
    let res: Response;
    try {
      // Explicit loading must bypass the browser's previous HTTP cache.
      // The provider can still serve a cached catalogue from its own CDN.
      res = await fetchImpl(nextUrl, { method: 'GET', headers, signal, cache: 'no-store' });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      throw new AiError(unreachableMessage(info, baseUrl));
    }
    if (!res.ok) throw new AiError(await describeFailure(res, { provider, apiKey }), res.status);
    let body: unknown;
    try {
      body = JSON.parse(await res.text());
    } catch {
      throw new AiError(`${info.label} sent a model list this app can't read. Type the model name instead.`);
    }
    if (!isRecord(body) || !Array.isArray(body[field])) {
      throw new AiError(`${info.label} sent a model list this app can't read. Type the model name instead.`);
    }
    for (const row of body[field]) rows.push(row);
    const cursor = provider === 'gemini' ? body.nextPageToken :
      provider === 'anthropic' && body.has_more === true ? body.last_id : undefined;
    if (cursor === undefined || cursor === null || cursor === '') {
      if (provider === 'anthropic' && body.has_more === true) break;
      // A genuine empty list (or valid models which are not chat/free)
      // is different from a successful response containing only garbage.
      if (rows.length && !rows.some((row) => modelId(row, field === 'models'))) {
        throw new AiError(`${info.label} sent a model list this app can't read. Type the model name instead.`);
      }
      return parseModelList(provider, { [field]: rows });
    }
    if (typeof cursor !== 'string' || seen.has(cursor) || cursor.length > 2000) break;
    seen.add(cursor);
    const next = new URL(url);
    next.searchParams.set(provider === 'gemini' ? 'pageToken' : 'after_id', cursor);
    nextUrl = next.toString();
  }
  throw new AiError(`${info.label} did not finish its model list. Try loading again, or type a model name.`);
}
