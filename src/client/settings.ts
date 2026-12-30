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

export const APPEARANCE_KEY = 'blanklearn:appearance';
/** Before "system" existed every visit saved its theme here, so only an explicit "light" carries over. */
const LEGACY_THEME_KEY = 'blanklearn:theme';

/** Mirror the choice to localStorage: the pre-paint script in index.html reads only there, synchronously, while the library lives in IndexedDB. The choice is not secret. */
function mirrorAppearance(value: Appearance): void {
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem(APPEARANCE_KEY) !== value) {
      localStorage.setItem(APPEARANCE_KEY, value);
    }
  } catch {
    // Storage can be unavailable (private mode); the choice still applies for this visit.
  }
}

export function loadAppearance(): Appearance {
  try {
    const saved = clientStorage.getItem(APPEARANCE_KEY);
    if (saved === 'dark' || saved === 'light' || saved === 'system') {
      mirrorAppearance(saved);
      return saved;
    }
    const legacy = clientStorage.getItem(LEGACY_THEME_KEY);
    if (legacy !== null && legacy !== undefined) {
      clientStorage.removeItem(LEGACY_THEME_KEY);
      if (legacy === 'light') {
        clientStorage.setItem(APPEARANCE_KEY, 'light');
        mirrorAppearance('light');
        return 'light';
      }
    }
  } catch {
    // Storage can be unavailable (private mode); use the default.
  }
  return 'light';
}

export function saveAppearance(next: Appearance): void {
  try {
    clientStorage.setItem(APPEARANCE_KEY, next);
  } catch {
    // Storage can be unavailable (private mode); the choice still applies for this visit.
  }
  mirrorAppearance(next);
}

export type FocusTimerSettings = { focusMinutes: number; breakMinutes: number; visible: boolean };
export const DEFAULT_FOCUS_TIMER: FocusTimerSettings = { focusMinutes: 25, breakMinutes: 5, visible: true };
export const FOCUS_MAX_MINUTES = 120;
export const BREAK_MAX_MINUTES = 60;

export type Settings = {
  /** Answers checked per day that count as "goal met"; 0 turns off the target. */
  dailyGoal: number;
  focusTimer?: FocusTimerSettings;
  /** Off: the installed app's icon does not show how much is due. */
  dueBadge?: false;
  /** On: pages and modes open without movement, and corners are rounded (styles/calm.css). */
  calm?: true;
  /** The first-visit note about where work is saved was dismissed. */
  welcomeDismissed: boolean;
  ai: AiSettings;
  /** Ask AI shows a card to confirm before it saves anything (AI-6). Off: it saves, with Undo. */
  confirmSaves: boolean;
  /** Ask AI asks before each look at saved work, or change to it. Off: it looks when it needs to. */
  confirmReads: boolean;
};

export const DEFAULT_SETTINGS: Settings = {
  dailyGoal: DEFAULT_GOAL,
  welcomeDismissed: false,
  ai: EMPTY_AI,
  confirmSaves: false,
  confirmReads: false
};

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function timerMinutes(value: unknown, fallback: number, max: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max ? value : fallback;
}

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
    dailyGoal: value.dailyGoal === 0 ? 0 : Math.min(500, Math.max(1, goal)),
    ...(isRecord(value.focusTimer) ? { focusTimer: {
      focusMinutes: timerMinutes(value.focusTimer.focusMinutes, DEFAULT_FOCUS_TIMER.focusMinutes, FOCUS_MAX_MINUTES),
      breakMinutes: timerMinutes(value.focusTimer.breakMinutes, DEFAULT_FOCUS_TIMER.breakMinutes, BREAK_MAX_MINUTES),
      visible: value.focusTimer.visible !== false
    } } : {}),
    ...(value.dueBadge === false ? { dueBadge: false as const } : {}),
    ...(value.calm === true ? { calm: true as const } : {}),
    welcomeDismissed: value.welcomeDismissed === true,
    ai: parseAiSettings(value.ai),
    confirmSaves: value.confirmSaves === true,
    confirmReads: value.confirmReads === true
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
