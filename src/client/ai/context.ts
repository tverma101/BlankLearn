/**
 * Context and cost estimates for an AI request. These are deliberately
 * approximate: characters divided by four, labelled as an estimate, and never
 * used to silently cut text. A known model window can block a send; an unknown
 * one never pretends to be a hard limit.
 */

import type { ChatTurn, ModelInfo } from './providers';

export const MIN_OUTPUT_TOKENS = 256;
export const MAX_OUTPUT_TOKENS = 8_192;
export const DEFAULT_OUTPUT_TOKENS = 4_096;
export const DEFAULT_COST_WARN_USD = 0.25;

export type ContextEstimate = {
  /** Approximate tokens sent: system prompt, tools, notes/context, turns and draft. */
  inputTokens: number;
  /** The most the reply may use. */
  outputTokens: number;
  totalTokens: number;
  /** The selected model's known window, when its provider reported one. */
  contextWindow?: number;
  /** True only when a known context window is smaller than totalTokens. */
  over: boolean;
  /** How many tokens over a known window; zero when none. */
  overBy: number;
  /** Approximate maximum cost in US dollars, from cached per-million prices. */
  cost?: number;
  /** Pricing is absent or only partly known. */
  priceKnown: boolean;
};

export type EstimateInput = {
  system: string;
  messages: readonly ChatTurn[];
  /** What the learner has typed but not yet sent. */
  draft?: string;
  /** Tool definitions, counted as sent context when the model can call tools. */
  tools?: unknown;
  maxOutputTokens: number;
  info?: ModelInfo;
};

export function clampOutputTokens(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_OUTPUT_TOKENS;
  return Math.min(MAX_OUTPUT_TOKENS, Math.max(MIN_OUTPUT_TOKENS, Math.round(value)));
}

/** About four characters a token, the same estimate the rest of the client uses. */
const tokens = (text: string) => Math.ceil(text.length / 4);

export function estimateContext({ system, messages, draft = '', tools, maxOutputTokens, info }: EstimateInput): ContextEstimate {
  const outputTokens = clampOutputTokens(maxOutputTokens);
  const turnChars = messages.reduce((n, m) => n + m.content.length, 0);
  const toolChars = tools === undefined ? 0 : JSON.stringify(tools).length;
  const inputTokens = tokens(system) + tokens(draft) + Math.ceil(turnChars / 4) + Math.ceil(toolChars / 4);
  const totalTokens = inputTokens + outputTokens;
  const contextWindow = typeof info?.context === 'number' && info.context > 0 ? info.context : undefined;
  const over = contextWindow !== undefined && totalTokens > contextWindow;
  const priceKnown = typeof info?.priceIn === 'number' && typeof info?.priceOut === 'number';
  const cost = priceKnown ? (inputTokens * info.priceIn!) / 1_000_000 + (outputTokens * info.priceOut!) / 1_000_000 : undefined;
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    over,
    overBy: over ? totalTokens - contextWindow : 0,
    ...(cost !== undefined ? { cost } : {}),
    priceKnown
  };
}

export function formatTokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n);
}

export function formatCost(cost: number | undefined): string | null {
  if (cost === undefined || !Number.isFinite(cost)) return null;
  return cost < 0.01 ? '<$0.01' : `$${cost.toFixed(cost >= 1 ? 2 : 3)}`;
}

/** A readable line for the composer, always saying the numbers are approximate. */
export function estimateLine(estimate: ContextEstimate): string {
  const parts = [`~${formatTokens(estimate.inputTokens)} input + ${formatTokens(estimate.outputTokens)} max output tokens`];
  const cost = formatCost(estimate.cost);
  if (cost) parts.push(`~${cost} max cost`);
  else if (!estimate.priceKnown) parts.push('cost unknown');
  if (estimate.contextWindow !== undefined) parts.push(`${formatTokens(estimate.contextWindow)} context`);
  return parts.join(' · ');
}

/** What the overage warning says: what is sent and that nothing is cut automatically. */
export function overageMessage(estimate: ContextEstimate): string {
  const budget = estimate.contextWindow !== undefined ? `~${formatTokens(estimate.contextWindow)} token` : 'the model';
  return `This request is about ${formatTokens(estimate.totalTokens)} tokens, over ${budget} window by ~${formatTokens(
    estimate.overBy
  )}. Nothing is being removed automatically: remove attached notes or a context chip, lower max output, or start a new chat.`;
}

/** An extra confirmation is needed when a known cost exceeds the learner's threshold. */
export function costNeedsConfirmation(estimate: ContextEstimate, thresholdUsd: number): boolean {
  return typeof estimate.cost === 'number' && thresholdUsd > 0 && estimate.cost > thresholdUsd;
}
