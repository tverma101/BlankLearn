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

/** A named attachment that can be removed to make a request fit. */
export type ContextSection = {
  kind: 'notes' | 'reference' | 'context';
  label: string;
  text: string;
};

/** One exact item an overage plan would remove, with its approximate cost. */
export type OverageDrop = {
  kind: ContextSection['kind'] | 'turn';
  label: string;
  tokens: number;
};

export type OveragePlan = {
  /** Items to remove, in the order shown to the learner. */
  drops: OverageDrop[];
  /** Tokens still over after those drops; zero when the plan fits. */
  remaining: number;
  /** A max-output cap that fits after the drops, when one exists. */
  outputMax?: number;
};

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
  /** Exact removable items, present only while the request is over. */
  overage?: OveragePlan;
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
  /** Named attachments included in `system` or `messages`, used only to plan an overage. */
  sections?: readonly ContextSection[];
};

export function clampOutputTokens(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_OUTPUT_TOKENS;
  return Math.min(MAX_OUTPUT_TOKENS, Math.max(MIN_OUTPUT_TOKENS, Math.round(value)));
}

/** About four characters a token, the same estimate the rest of the client uses. */
const tokens = (text: string) => Math.ceil(text.length / 4);

const preview = (text: string): string => {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > 32 ? `${one.slice(0, 31)}…` : one || '(empty)';
};

const turnLabel = (turn: ChatTurn): string => `${turn.role === 'user' ? 'You' : turn.role === 'assistant' ? 'AI' : 'System'} “${preview(turn.content)}”`;

const sectionOrder: Record<ContextSection['kind'], number> = { context: 0, reference: 1, notes: 2 };

/**
 * A deterministic fit plan: oldest conversation turns first, then the context
 * chip, references, and finally the attached notes. The last message is the
 * current question or creation prompt, so it is never in the drop plan.
 */
export function planOverage(input: {
  overBy: number;
  messages: readonly ChatTurn[];
  sections: readonly ContextSection[];
  inputTokens: number;
  outputTokens: number;
  contextWindow: number;
}): OveragePlan {
  let remaining = input.overBy;
  const drops: OverageDrop[] = [];
  for (const turn of input.messages.slice(0, -1)) {
    if (remaining <= 0) break;
    const cost = tokens(turn.content);
    drops.push({ kind: 'turn', label: turnLabel(turn), tokens: cost });
    remaining -= cost;
  }
  for (const section of [...input.sections].sort((a, b) => sectionOrder[a.kind] - sectionOrder[b.kind])) {
    if (remaining <= 0) break;
    const cost = tokens(section.text);
    drops.push({ kind: section.kind, label: section.label, tokens: cost });
    remaining -= cost;
  }
  const outputMax =
    remaining > 0 && input.inputTokens + MIN_OUTPUT_TOKENS <= input.contextWindow
      ? Math.max(MIN_OUTPUT_TOKENS, input.outputTokens - remaining)
      : undefined;
  return { drops, remaining: Math.max(0, remaining), ...(outputMax !== undefined ? { outputMax } : {}) };
}

export function estimateContext({ system, messages, draft = '', tools, maxOutputTokens, info, sections = [] }: EstimateInput): ContextEstimate {
  const outputTokens = clampOutputTokens(maxOutputTokens);
  const turnChars = messages.reduce((n, m) => n + m.content.length, 0);
  const toolChars = tools === undefined ? 0 : JSON.stringify(tools).length;
  const inputTokens = tokens(system) + tokens(draft) + Math.ceil(turnChars / 4) + Math.ceil(toolChars / 4);
  const totalTokens = inputTokens + outputTokens;
  const contextWindow = typeof info?.context === 'number' && info.context > 0 ? info.context : undefined;
  const over = contextWindow !== undefined && totalTokens > contextWindow;
  const overage =
    over && contextWindow !== undefined
      ? planOverage({ overBy: totalTokens - contextWindow, messages, sections, inputTokens, outputTokens, contextWindow })
      : undefined;
  const priceKnown = typeof info?.priceIn === 'number' && typeof info?.priceOut === 'number';
  const cost = priceKnown ? (inputTokens * info.priceIn!) / 1_000_000 + (outputTokens * info.priceOut!) / 1_000_000 : undefined;
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    over,
    overBy: over ? totalTokens - contextWindow : 0,
    ...(overage ? { overage } : {}),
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

/** What the overage warning says: the exact sections/turns a fitting request leaves out. */
export function overageMessage(estimate: ContextEstimate): string {
  const budget = estimate.contextWindow !== undefined ? `~${formatTokens(estimate.contextWindow)} token` : 'the model';
  let message = `This request is about ${formatTokens(estimate.totalTokens)} tokens, over ${budget} window by ~${formatTokens(estimate.overBy)}.`;
  const plan = estimate.overage;
  const drops = plan?.drops ?? [];
  if (drops.length) {
    const turns = drops.filter((drop) => drop.kind === 'turn');
    const sections = drops.filter((drop) => drop.kind !== 'turn');
    const parts = [
      ...(turns.length
        ? [`${turns.length === 1 ? 'the oldest turn' : `the ${turns.length} oldest turns`} (${turns.map((drop) => drop.label).join(', ')})`]
        : []),
      ...sections.map(
        (drop) => `${drop.kind === 'notes' ? 'notes' : drop.kind === 'reference' ? 'reference' : 'context chip'} “${drop.label}” (~${formatTokens(drop.tokens)})`
      )
    ];
    message += ` To fit, remove ${parts.join('; ')}.`;
  } else {
    message += ' No notes, references, or earlier turns can be removed.';
  }
  if (plan && plan.remaining > 0) {
    message +=
      plan.outputMax !== undefined
        ? ` That still leaves ~${formatTokens(plan.remaining)} over; lower max output to at most ~${formatTokens(plan.outputMax)}.`
        : ' The instructions and draft alone exceed this window; shorten the draft or use a larger-window model.';
  }
  return `${message} Nothing is removed or sent automatically.`;
}

/** An extra confirmation is needed when a known cost exceeds the learner's threshold. */
export function costNeedsConfirmation(estimate: ContextEstimate, thresholdUsd: number): boolean {
  return typeof estimate.cost === 'number' && thresholdUsd > 0 && estimate.cost > thresholdUsd;
}
