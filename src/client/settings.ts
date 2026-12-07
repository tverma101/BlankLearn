/**
 * Learner preferences, kept in this browser. Nothing here is secret: the AI
 * key is never part of settings (see ai/keyStore.ts).
 */

import { PROVIDERS, type ProviderId } from './ai/providers';

export const SETTINGS_KEY = 'blanklearn:settings:v1';
export const DEFAULT_GOAL = 20;

export type AiSettings = {
  provider: ProviderId;
  /** Model per provider, so switching back keeps the learner's choice. */
  models: Partial<Record<ProviderId, string>>;
  /** Base URL for an OpenAI-compatible server (Ollama, LM Studio, Groq…). */
  customBaseUrl: string;
};

export type Settings = {
  /** Answers checked per day that count as "goal met". */
  dailyGoal: number;
  /** The first-visit note about where work is saved was dismissed. */
  welcomeDismissed: boolean;
  ai: AiSettings;
};

export const DEFAULT_SETTINGS: Settings = {
  dailyGoal: DEFAULT_GOAL,
  welcomeDismissed: false,
  ai: { provider: 'openai', models: {}, customBaseUrl: 'http://localhost:11434/v1' }
};

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** Parse stored settings, falling back to defaults field by field. */
export function parseSettings(raw: string | null): Settings {
  let value: unknown = null;
  try {
    value = raw ? JSON.parse(raw) : null;
  } catch {
    value = null;
  }
  if (!isRecord(value)) return { ...DEFAULT_SETTINGS, ai: { ...DEFAULT_SETTINGS.ai } };
  const goal = typeof value.dailyGoal === 'number' && Number.isFinite(value.dailyGoal) ? Math.round(value.dailyGoal) : DEFAULT_GOAL;
  const ai = isRecord(value.ai) ? value.ai : {};
  const provider = PROVIDERS.some((p) => p.id === ai.provider) ? (ai.provider as ProviderId) : DEFAULT_SETTINGS.ai.provider;
  const models: AiSettings['models'] = {};
  if (isRecord(ai.models)) {
    for (const p of PROVIDERS) {
      const m = ai.models[p.id];
      if (typeof m === 'string' && m.trim() && m.length <= 200) models[p.id] = m.trim();
    }
  }
  const customBaseUrl =
    typeof ai.customBaseUrl === 'string' && /^https?:\/\/\S+$/.test(ai.customBaseUrl) ? ai.customBaseUrl : DEFAULT_SETTINGS.ai.customBaseUrl;
  return {
    dailyGoal: Math.min(500, Math.max(1, goal)),
    welcomeDismissed: value.welcomeDismissed === true,
    ai: { provider, models, customBaseUrl }
  };
}

export function loadSettings(): Settings {
  try {
    return parseSettings(globalThis.localStorage?.getItem(SETTINGS_KEY) ?? null);
  } catch {
    return parseSettings(null);
  }
}

export function saveSettings(settings: Settings): void {
  try {
    globalThis.localStorage?.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Storage blocked: the choice applies for this visit only.
  }
}
