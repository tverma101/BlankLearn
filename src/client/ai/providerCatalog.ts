/**
 * Provider descriptors and fixed endpoints. Kept apart from request building
 * so settings do not load the request and stream code. What reading saved
 * settings needs of a provider (its short name, first model and whether it has
 * its own address) is in aiSettings.ts, which is all the first screen loads.
 */

import { PROVIDER_START, type ProviderId, type ProviderStart } from './aiSettings';

export { MAX_MODELS, type ModelInfo, type ProviderId } from './aiSettings';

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

export type ProviderInfo = ProviderStart & {
  id: ProviderId;
  label: string;
  wire: ProviderWire;
  access: ProviderAccess;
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

/** The part of a descriptor the first screen already has. */
const start = (id: ProviderId) => ({ id, ...PROVIDER_START[id] });

const OPENAI_TOOL_MODELS = /^(gpt-[4-9]|gpt-\d{2}|o\d|chatgpt-)/i;
const OPENAI_NO_TOOLS = /instruct|audio|realtime|search|image/i;

// Fixed endpoints below are the providers' documented OpenAI-compatible base
// URLs, and each one answers browser (CORS) requests. Cloudflare Workers AI
// does not, so its connection goes through a relay the learner runs on their own
// Cloudflare account (cloudflare/ai-relay/). BlankLearn never proxies AI calls.
export const PROVIDERS: readonly ProviderInfo[] = [
  {
    ...start('openai'),
    label: 'OpenAI',
    wire: 'openai-compatible',
    access: 'paid',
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
    ...start('anthropic'),
    label: 'Anthropic (Claude)',
    wire: 'anthropic',
    access: 'paid',
    keyRequired: true,
    keyUrl: 'https://console.anthropic.com/settings/keys',
    keyPlaceholder: 'sk-ant-…'
  },
  {
    ...start('gemini'),
    label: 'Google Gemini',
    wire: 'gemini',
    access: 'free',
    keyRequired: true,
    keyUrl: 'https://aistudio.google.com/apikey',
    keyPlaceholder: 'AIza…',
    note: 'On the free tier, Google may use what you send, and any saved notes it reads, to improve its products.'
  },
  {
    ...start('openrouter'),
    label: 'OpenRouter (many models)',
    wire: 'openai-compatible',
    access: 'free',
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
    ...start('groq'),
    label: 'Groq',
    wire: 'openai-compatible',
    access: 'free',
    keyRequired: true,
    keyUrl: 'https://console.groq.com/keys',
    keyPlaceholder: 'gsk_…',
    baseUrl: 'https://api.groq.com/openai/v1',
    filterNonChat: true,
    // Groq documents tool calling for these families (and its -tool-use builds).
    toolModels: /^(llama-3\.[13]-|llama3-groq-\d+-tool-use|meta-llama\/llama-4-|mixtral-8x7b|gemma2-9b-it|openai\/gpt-oss-|qwen-qwq-)/i
  },
  {
    ...start('deepseek'),
    label: 'DeepSeek',
    wire: 'openai-compatible',
    access: 'paid',
    keyRequired: true,
    keyUrl: 'https://platform.deepseek.com/api_keys',
    keyPlaceholder: 'sk-…',
    baseUrl: 'https://api.deepseek.com',
    filterNonChat: true,
    toolModels: /^deepseek-/i
  },
  {
    ...start('xai'),
    label: 'xAI (Grok)',
    wire: 'openai-compatible',
    access: 'paid',
    keyRequired: true,
    keyUrl: 'https://console.x.ai',
    keyPlaceholder: 'xai-…',
    baseUrl: 'https://api.x.ai/v1',
    filterNonChat: true,
    toolModels: /^grok-/i,
    noToolModels: /imagine|embed/i
  },
  {
    ...start('mistral'),
    label: 'Mistral AI',
    wire: 'openai-compatible',
    access: 'paid',
    keyRequired: true,
    keyUrl: 'https://console.mistral.ai/api-keys',
    keyPlaceholder: '…',
    baseUrl: 'https://api.mistral.ai/v1',
    filterNonChat: true,
    toolModels: /^(mistral-|magistral-|codestral)/i,
    noToolModels: /embed|title|moderation/i
  },
  {
    ...start('together'),
    label: 'Together AI',
    wire: 'openai-compatible',
    access: 'paid',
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
    ...start('fireworks'),
    label: 'Fireworks AI',
    wire: 'openai-compatible',
    access: 'paid',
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
    ...start('cerebras'),
    label: 'Cerebras',
    wire: 'openai-compatible',
    access: 'paid',
    keyRequired: true,
    keyUrl: 'https://cloud.cerebras.ai',
    keyPlaceholder: 'csk-…',
    baseUrl: 'https://api.cerebras.ai/v1',
    filterNonChat: true,
    // Cerebras documents tool calling for these families.
    toolModels: /^(llama3\.1|llama-3\.3|llama4|qwen-3)/i
  },
  {
    ...start('cloudflare'),
    label: 'Cloudflare Workers AI',
    wire: 'openai-compatible',
    access: 'free',
    keyRequired: true,
    keyUrl: 'https://dash.cloudflare.com/profile/api-tokens',
    keyPlaceholder: 'API token',
    filterNonChat: true,
    // Until the model list is loaded, which reports this per model.
    toolModels: /\/gpt-oss-/i
  },
  {
    ...start('cohere'),
    label: 'Cohere',
    wire: 'openai-compatible',
    access: 'free',
    keyRequired: true,
    keyUrl: 'https://dashboard.cohere.com/api-keys',
    keyPlaceholder: 'Trial key',
    note: 'A trial key is free: 1,000 requests a month, not for commercial use.',
    baseUrl: 'https://api.cohere.ai/compatibility/v1',
    filterNonChat: true,
    toolModels: /^command-/i
  },
  {
    ...start('requesty'),
    label: 'Requesty (many models)',
    wire: 'openai-compatible',
    access: 'free',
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
    ...start('kilo'),
    label: 'Kilo (free models)',
    wire: 'openai-compatible',
    access: 'keyless',
    // Lightning completed the browser's flashcard creation check.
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
    ...start('pollinations'),
    label: 'Pollinations (short questions)',
    wire: 'openai-compatible',
    access: 'keyless',
    keyRequired: false,
    keyPlaceholder: 'not needed',
    // Answers only from a hosted site: it refuses pages on localhost (403).
    // No toolModels: the tool list alone is over the Classic endpoint’s limit.
    maxPromptChars: 16_000,
    note: 'Quick, short answers: one at a time, 45 seconds apart, 100 a day. Too small for long notes, and it can\'t search or change what you saved. Leave out anything private.',
    baseUrl: 'https://text.pollinations.ai/openai'
  },
  {
    ...start('custom'),
    label: 'OpenAI-compatible server',
    wire: 'openai-compatible',
    access: 'local',
    keyRequired: false,
    keyPlaceholder: 'optional',
    note: 'Ollama, LM Studio, vLLM and any server not listed above, including your own relay for a provider whose API does not allow browser calls. The server must allow requests from this site (Ollama: set OLLAMA_ORIGINS).'
  }
];

export function providerInfo(id: ProviderId): ProviderInfo {
  return PROVIDERS.find((p) => p.id === id) ?? (PROVIDERS[0] as ProviderInfo);
}
