import { expect, type Locator, type Page } from '@playwright/test';

/**
 * Shared helpers for the study-mode E2E specs. Content is always created the
 * way a learner would (Home paste → Create set, sample, import), and answers
 * are derived from the learner's own notes: the fixture pairs below, or the
 * /api/generate blank ranges sliced out of the exact notes text that was
 * pasted. Audio is stubbed silent in every spec: speechSynthesis.speak calls
 * are recorded on window.__spoken, media play() resolves immediately and
 * AudioContext is a no-op fake, so nothing audible ever plays.
 */

export const NOTES = `# Photosynthesis basics

Plants use **chlorophyll** to capture sunlight and make **glucose** for energy.

- **Chlorophyll**: absorbs sunlight in the chloroplast
- **Glucose**: stores energy made by photosynthesis
- **Oxygen**: released from water during photosynthesis
- **Stomata**: pores that open to let carbon dioxide in
- **Chloroplast**: the organelle where photosynthesis happens

Run \`chlorophyll = pigment\` in code and see $H_2O$ for water.
`;

export const PAIRS = [
  { term: 'Chlorophyll', definition: 'absorbs sunlight in the chloroplast' },
  { term: 'Glucose', definition: 'stores energy made by photosynthesis' },
  { term: 'Oxygen', definition: 'released from water during photosynthesis' },
  { term: 'Stomata', definition: 'pores that open to let carbon dioxide in' },
  { term: 'Chloroplast', definition: 'the organelle where photosynthesis happens' },
] as const;

/** The term a prompt asks for, from the fixture pairs (case-insensitive). */
export function expectedForPrompt(prompt: string): string {
  const p = prompt.trim().toLowerCase();
  for (const { term, definition } of PAIRS) {
    if (p === definition.toLowerCase()) return term;
  }
  if (prompt.includes('Plants use')) return 'chlorophyll';
  throw new Error(`No fixture answer for prompt: ${prompt}`);
}

/** The definition a prompt shows (inverse of expectedForPrompt). */
export function definitionForTerm(term: string): string {
  const t = term.trim().toLowerCase();
  for (const pair of PAIRS) {
    if (pair.term.toLowerCase() === t) return pair.definition;
  }
  throw new Error(`No fixture definition for term: ${term}`);
}

/** Stub every audible output and record read-aloud calls. Call before goto. */
export async function silence(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const spoken: string[] = [];
    w.__spoken = spoken;
    // window.speechSynthesis is getter-only in Chromium: a plain assignment
    // silently fails and the real engine stays. defineProperty replaces it.
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {
        speak(utterance: unknown) {
          const text = (utterance as { text?: unknown })?.text;
          spoken.push(typeof text === 'string' ? text : String(utterance ?? ''));
        },
        cancel() {},
        getVoices() {
          // No voices: the app stays "not loaded yet" so its speech controls
          // show, and speakText leaves utterance.voice null. A plain-object
          // fake voice throws when assigned to a real utterance's voice.
          return [];
        },
        speaking: false,
        pending: false,
        paused: false,
        addEventListener() {},
        removeEventListener() {}
      }
    });
    HTMLMediaElement.prototype.play = function play() {
      return Promise.resolve();
    };
    class FakeAudioContext {
      createOscillator() {
        return { connect() {}, start() {}, stop() {}, frequency: { value: 0 }, type: 'sine' };
      }
      createGain() {
        return { gain: { value: 1 }, connect() {} };
      }
      createMediaStreamDestination() {
        return { stream: new MediaStream(), connect() {} };
      }
      connect() {}
      resume() {
        return Promise.resolve();
      }
      close() {
        return Promise.resolve();
      }
      decodeAudioData() {
        return Promise.resolve(null);
      }
    }
    Object.defineProperty(window, 'AudioContext', { configurable: true, value: FakeAudioContext });
    Object.defineProperty(window, 'webkitAudioContext', { configurable: true, value: FakeAudioContext });
  });
}

export async function spokenTexts(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    const arr = w.__spoken;
    return Array.isArray(arr) ? (arr as string[]) : [];
  });
}

export type GeneratedBlank = { blankId: string; answer: string };

type GenerateBody = {
  blanks?: Array<{ blankId: string; range: { start: number; end: number } }>;
  [key: string]: unknown;
};

/**
 * Create a set the learner's way (paste notes on Home, Create set) and return
 * its id plus the blank answers sliced from the pasted notes by range.
 */
export async function createSetViaHome(
  page: Page,
  notes: string = NOTES
): Promise<{ setId: string; blankAnswers: GeneratedBlank[]; generateBody: GenerateBody }> {
  const generatePromise = page.waitForResponse(
    (r) => r.url().includes('/api/generate') && r.request().method() === 'POST',
    { timeout: 25_000 }
  );
  await page.goto('/');
  await page.getByLabel('Your notes').fill(notes);
  await page.getByRole('button', { name: 'Create set' }).click();
  const body = (await (await generatePromise).json()) as GenerateBody;
  await page.waitForURL(/#\/set\/[0-9a-z]+/, { timeout: 25_000 });
  const setId = page.url().match(/#\/set\/([0-9a-z]+)/)?.[1] ?? '';
  expect(setId, 'set id in URL after Create set').not.toBe('');
  const blankAnswers = (body.blanks ?? []).map((b) => ({
    blankId: b.blankId,
    answer: notes.slice(b.range.start, b.range.end)
  }));
  return { setId, blankAnswers, generateBody: body };
}

export const setHash = (setId: string, mode?: string) => (mode ? `#/set/${setId}/${mode}` : `#/set/${setId}`);

export async function openMode(page: Page, setId: string, mode: string): Promise<void> {
  await page.goto(`/${setHash(setId, mode)}`);
}

export function blankInput(page: Page, blankId: string) {
  return page.locator(`[data-blank-id="${blankId}"] .blank-input`);
}

/** Collect every key name in a JSON value (for answer-leak assertions). */
export function jsonKeys(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) jsonKeys(item, into);
  } else if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      into.add(key);
      jsonKeys(child, into);
    }
  }
  return into;
}

/** Where a study mode stands, as its bar says it: "1 of 5". */
export const playCount = (page: Page): Locator => page.locator('.play-count');

/** Open the settings behind a study mode's gear, and return their sheet. */
export async function openModeSettings(page: Page): Promise<Locator> {
  await page.locator('.play-bar').getByRole('button', { name: 'Settings', exact: true }).click();
  return page.getByRole('region', { name: 'Settings', exact: true });
}

/** Pick one value of a study mode's setting, then close the settings. */
export async function setModeOption(page: Page, group: string, value: string): Promise<void> {
  const panel = await openModeSettings(page);
  await panel.getByRole('group', { name: group, exact: true }).getByRole('button', { name: value }).click();
  await panel.getByRole('button', { name: 'Done', exact: true }).click();
}
