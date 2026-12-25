import { clientStorage } from './clientStorage';

export const REPO_URL = 'https://github.com/tverma101/BlankLearn';

/** `1` once answered or worn out, else `seen:<last day>:<days shown>`. */
const STAR_ASK_KEY = 'blanklearn:star-ask:v1';

/** Days studied in the last four weeks before Home mentions a GitHub star. */
export const STAR_ASK_AFTER_DAYS = 3;
/** Days it is shown and ignored before it goes for good. */
const STAR_ASK_DAYS_SHOWN = 3;

/**
 * Whether to show the star line today. Unreadable storage counts as answered,
 * so it never nags.
 */
export function starAskDue(day: number): boolean {
  try {
    const stored = clientStorage.getItem(STAR_ASK_KEY);
    if (stored === null) return true;
    const seen = /^seen:(\d+):(\d+)$/.exec(stored);
    return seen !== null && (Number(seen[1]) === day || Number(seen[2]) < STAR_ASK_DAYS_SHOWN);
  } catch {
    return false;
  }
}

/** Count today as a day the line was shown; ignoring it on enough days is an answer. */
export function markStarAskSeen(day: number): void {
  try {
    const seen = /^seen:(\d+):(\d+)$/.exec(clientStorage.getItem(STAR_ASK_KEY) ?? 'seen:0:0');
    if (seen && Number(seen[1]) !== day) clientStorage.setItem(STAR_ASK_KEY, `seen:${day}:${Number(seen[2]) + 1}`);
  } catch {
    // Best effort: at worst the line shows on one more day.
  }
}

export function markStarAskDone(): void {
  try {
    clientStorage.setItem(STAR_ASK_KEY, '1');
  } catch {
    // Best effort: at worst the line shows again on a later visit.
  }
}
