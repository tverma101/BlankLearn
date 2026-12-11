/**
 * Whether a request fits the selected model's known context window. The
 * count is deliberately approximate (characters divided by four) and is
 * only ever used to stop a send that cannot fit a window the provider
 * actually reported; an unknown window never blocks anything. No prices,
 * token readouts or cost warnings: the learner never sees these numbers.
 */

import type { ChatTurn, ModelInfo } from './providers';

/** The most a reply may use, sent with every AI request. There is no setting for it. */
export const MAX_REPLY_TOKENS = 8192;

/** Kept for the settings parser until it stops clamping a saved cap. */
export const MIN_OUTPUT_TOKENS = 256;
export const MAX_OUTPUT_TOKENS = MAX_REPLY_TOKENS;
export const DEFAULT_OUTPUT_TOKENS = MAX_REPLY_TOKENS;

export function clampOutputTokens(value: number): number {
  if (!Number.isFinite(value)) return MAX_REPLY_TOKENS;
  return Math.min(MAX_REPLY_TOKENS, Math.max(MIN_OUTPUT_TOKENS, Math.round(value)));
}

/** A named attachment that can be removed to make a request fit. */
export type ContextSection = {
  kind: 'notes' | 'reference' | 'context';
  label: string;
  text: string;
};

export type ContextEstimate = {
  /** Approximate tokens sent: system prompt, tools and turns. Never shown. */
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  contextWindow?: number;
  /** The model's name, when the provider reported one. */
  model?: string;
  /** True only when a known context window is smaller than the request. */
  over: boolean;
  overBy: number;
};

export type EstimateInput = {
  system: string;
  messages: readonly ChatTurn[];
  draft?: string;
  tools?: unknown;
  maxOutputTokens?: number;
  info?: ModelInfo;
  /** Named attachments; accepted for callers that list them, not needed to decide fit. */
  sections?: readonly ContextSection[];
};

/** About four characters a token, the same estimate the rest of the client uses. */
const tokens = (text: string) => Math.ceil(text.length / 4);

export function estimateContext({ system, messages, draft = '', tools, maxOutputTokens = MAX_REPLY_TOKENS, info }: EstimateInput): ContextEstimate {
  const outputTokens = Math.min(MAX_REPLY_TOKENS, Math.max(1, Math.round(maxOutputTokens) || MAX_REPLY_TOKENS));
  const turnChars = messages.reduce((n, m) => n + m.content.length, 0);
  const toolChars = tools === undefined ? 0 : JSON.stringify(tools).length;
  const inputTokens = tokens(system) + tokens(draft) + Math.ceil(turnChars / 4) + Math.ceil(toolChars / 4);
  const totalTokens = inputTokens + outputTokens;
  const contextWindow = typeof info?.context === 'number' && info.context > 0 ? info.context : undefined;
  const over = contextWindow !== undefined && totalTokens > contextWindow;
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(info?.id ? { model: info.id } : {}),
    over,
    overBy: over ? totalTokens - contextWindow : 0
  };
}

/** The short human reason a send is stopped. Numbers stay out of it. */
export function overageMessage(estimate: ContextEstimate): string {
  return `This is too long for ${estimate.model ?? 'this model'}. Remove an attachment or start a new chat.`;
}
