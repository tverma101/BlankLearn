/**
 * Learner preferences, kept in this browser. Nothing here is secret: the AI
 * key is never part of settings (see ai/keyStore.ts).
 */

import { clientStorage } from './clientStorage';
import { EMPTY_AI, parseAiSettings, type AiSettings } from './ai/connections';
import { persist } from './saveHealth';

export type { AiSettings } from './ai/connections';

export const SETTINGS_KEY = 'blanklearn:settings:v1';
export const DEFAULT_GOAL = 20;

/** Dark, light, or follow the device (the default). Saved apart from Settings under blanklearn:appearance. */
export type Appearance = 'system' | 'dark' | 'light';

/** The sidebar: labels on wide screens and icons below 1440px (auto), or always one or the other. */
export type NavStyle = 'auto' | 'labels' | 'icons';
export const NAV_STYLES: readonly NavStyle[] = ['auto', 'labels', 'icons'];

export type Settings = {
  /** Answers checked per day that count as "goal met". */
  dailyGoal: number;
  /** The first-visit note about where work is saved was dismissed. */
  welcomeDismissed: boolean;
  nav: NavStyle;
  ai: AiSettings;
  /** Ask AI shows a card to confirm before it saves anything (AI-6). Off: it saves, with Undo. */
  confirmSaves: boolean;
};

export const DEFAULT_SETTINGS: Settings = {
  dailyGoal: DEFAULT_GOAL,
  welcomeDismissed: false,
  nav: 'auto',
  ai: EMPTY_AI,
  confirmSaves: false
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
  if (!isRecord(value)) return { ...DEFAULT_SETTINGS, ai: { connections: [], active: null } };
  const goal = typeof value.dailyGoal === 'number' && Number.isFinite(value.dailyGoal) ? Math.round(value.dailyGoal) : DEFAULT_GOAL;
  return {
    dailyGoal: Math.min(500, Math.max(1, goal)),
    welcomeDismissed: value.welcomeDismissed === true,
    nav: NAV_STYLES.find((n) => n === value.nav) ?? 'auto',
    ai: parseAiSettings(value.ai),
    confirmSaves: value.confirmSaves === true
  };
}

export function loadSettings(): Settings {
  try {
    return parseSettings(clientStorage.getItem(SETTINGS_KEY) ?? null);
  } catch {
    return parseSettings(null);
  }
}

export function saveSettings(settings: Settings): void {
  // Through persist, like every other collection: a refused write raises
  // the save banner, joins the next backup, and can be retried, instead
  // of vanishing with only this visit keeping the choice.
  persist(SETTINGS_KEY, () => JSON.stringify(settings));
}
