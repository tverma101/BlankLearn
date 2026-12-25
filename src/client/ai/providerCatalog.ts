/**
 * Provider descriptors and fixed endpoints. Kept apart from request building
 * so startup settings parsing does not load the request and stream code.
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
    note: 'On the free tier, Google may use what you send, and any saved notes it reads, to improve its products.'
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
    note: 'Starts on its free models. Some free models keep what you send, and any saved notes they read, and may train on it.',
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
    note: 'The free plan covers its free models, 200 requests a day. Requesty may train on what free accounts send, including any saved notes the AI reads.',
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
    // Lightning completed the browser's flashcard creation check.
    defaultModel: 'nvidia/nemotron-3.5-lightning:free',
    alsoOffer: ['nvidia/nemotron-3-ultra-550b-a55b:free'],
    keyRequired: false,
    keyPlaceholder: 'not needed',
    note: 'Free models with no account, up to 200 requests an hour. A reply can take a minute to start; if so, try another model. They may keep and train on what you send and any saved notes they read, so leave out anything private.',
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

/** One model a connection offers. Prices are US dollars per million tokens. */
export type ModelInfo = { id: string; context?: number; tools?: boolean; structured?: boolean; priceIn?: number; priceOut?: number };

/** At most this many models are kept from one provider's list. */
export const MAX_MODELS = 500;
