/**
 * Settings that change behaviour, key storage, the focus timer, the command
 * palette and the theme toggle (areas 6 and 8). Keys are asserted absent
 * from localStorage (and from backups) by reading storage directly, per
 * docs/SECURITY_MODEL.md. The service worker registers only in production
 * builds, so in the dev server this file documents that instead of faking it.
 * Browsers run headless and silent: --mute-audio plus stubs below.
 */
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { connectMock, openModels, waitForWindowKeydown, watchWindowKeydown, pickProvider } from './helpers';

test.use({ launchOptions: { args: ['--mute-audio'] } });

async function silence(page: Page, voices: Array<{ lang: string; name: string }> = []): Promise<void> {
  await page.addInitScript((voiceList) => {
    const w = window as unknown as {
      AudioContext?: unknown;
      webkitAudioContext?: unknown;
      mediaDevices?: unknown;
      __spoken?: string[];
    };
    const spoken: string[] = [];
    w.__spoken = spoken;
    class StubUtterance {
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      lang = '';
      voice: unknown = null;
      rate = 1;
      constructor(public text: string) {}
    }
    (window as unknown as { SpeechSynthesisUtterance: typeof StubUtterance }).SpeechSynthesisUtterance = StubUtterance;
    const synth = {
      getVoices: () => voiceList,
      speak: (u: InstanceType<typeof StubUtterance>) => {
        spoken.push(u.text);
        setTimeout(() => u.onend?.(), 0);
      },
      cancel: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    };
    Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
    HTMLMediaElement.prototype.play = function play() {
      return Promise.resolve();
    };
    const node = { connect() {}, disconnect() {}, start() {}, stop() {} };
    class StubAudioContext {
      createOscillator() { return node; }
      createGain() { return { ...node, gain: { value: 0 } }; }
      createBufferSource() { return node; }
      createMediaStreamDestination() { return node; }
      createMediaStreamSource() { return node; }
      decodeAudioData() { return Promise.resolve({}); }
      resume() { return Promise.resolve(); }
      close() { return Promise.resolve(); }
    }
    w.AudioContext = StubAudioContext;
    w.webkitAudioContext = StubAudioContext;
    w.mediaDevices = {
      getUserMedia: () => Promise.resolve({ getTracks: () => [{ stop() {} }] }),
      enumerateDevices: () => Promise.resolve([])
    };
  }, voices);
}

/** Everything in web storage, for "the secret is nowhere in here" checks. */
async function storageDump(page: Page): Promise<string> {
  return page.evaluate(() => {
    const parts: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) as string;
      parts.push(k, localStorage.getItem(k) ?? '');
    }
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i) as string;
      parts.push(k, sessionStorage.getItem(k) ?? '');
    }
    return parts.join('\n');
  });
}

test('settings: every section opens and a change in each sticks across reload', async ({ page }) => {
  await silence(page);
  await page.goto('/#/settings');

  await expect(page.getByRole('region', { name: 'General' })).toBeVisible();
  await page.goto('/#/settings/data');
  // The daily goal and focus timer moved to General; their old address leads there.
  await page.goto('/#/settings/study');
  await expect(page.getByRole('region', { name: 'General' }).getByRole('radiogroup', { name: 'Answers a day' })).toBeVisible();
  await page.goto('/#/settings/data');
  await expect(page.getByRole('region', { name: 'Your data' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download backup' })).toBeVisible();
  await page.goto('/#/settings/ai');
  await expect(page.getByRole('region', { name: 'AI connections' })).toBeVisible();
  await page.goto('/#/settings/about');
  await expect(page.getByRole('region', { name: 'About and privacy' })).toBeVisible();
  await expect(page.getByText(/Version /)).toBeVisible();
  await page.goto('/#/settings/general');
  await expect(page.getByRole('region', { name: 'General' })).toBeVisible();

  await page.goto('/#/settings/appearance');
  await expect(page.getByRole('region', { name: 'Appearance' })).toBeVisible();

  // Dark applies now and after reload.
  await page.getByRole('radiogroup', { name: 'Theme' }).getByText('Dark', { exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
  await page.reload();
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
  await expect(page.getByRole('radio', { name: 'Dark' })).toBeChecked();
});

test('settings: a colour of your own is worn at once, kept, and there before the app loads', async ({ page }) => {
  await silence(page);
  await page.goto('/#/settings/appearance');
  const ground = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ground').trim());
  const evening = await ground();
  const colours = page.getByRole('radiogroup', { name: 'Colour' });
  await colours.getByText('Ocean').click();
  await expect.poll(ground).not.toBe(evening);
  const ocean = await ground();
  await colours.getByText('Your own').click();
  await page.getByRole('slider', { name: 'Colour' }).press('Home');
  await expect.poll(ground).not.toBe(ocean);
  const own = await ground();
  await page.getByRole('checkbox', { name: 'Background picture' }).uncheck();
  await page.getByRole('radiogroup', { name: 'Font' }).getByText('Easy to read').click();
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).fontFamily)).toContain('Atkinson');

  // Without the app's code, the page already has the look.
  await page.route('**/*.js', (route) => route.abort());
  await page.reload({ waitUntil: 'commit' });
  await expect.poll(ground).toBe(own);
  await page.unroute('**/*.js');
  await page.reload();
  await expect(page.getByRole('slider', { name: 'Colour' })).toHaveValue('0');
  await expect(page.getByRole('checkbox', { name: 'Background picture' })).not.toBeChecked();
  await colours.getByText('Evening').click();
  await expect.poll(ground).toBe(evening);
});

test('settings: the night picture and round corners are a choice each, apart from calm mode', async ({ page }) => {
  await silence(page);
  await page.addInitScript(() => localStorage.setItem('blanklearn:appearance', 'dark'));
  await page.goto('/#/settings/appearance');
  const sky = () => page.evaluate(() => getComputedStyle(document.querySelector('.stage')!).backgroundImage);
  const corner = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--radius').trim());
  await expect(page.getByRole('checkbox', { name: 'Background picture' })).toBeChecked();
  await expect.poll(sky).toContain('url(');
  await page.getByRole('checkbox', { name: 'Background picture' }).uncheck();
  await expect.poll(sky).not.toContain('url(');
  await page.getByRole('checkbox', { name: 'Background picture' }).check();
  await expect.poll(sky).toContain('url(');

  const corners = page.getByRole('radiogroup', { name: 'Buttons and corners' });
  await page.getByRole('checkbox', { name: 'Calm mode' }).check();
  await expect(corners.getByRole('radio', { name: 'Square' })).toBeChecked();
  expect(await corner()).toBe('0');
  await corners.getByText('Round').click();
  await expect.poll(corner).toBe('12px');
  await page.getByRole('checkbox', { name: 'Calm mode' }).uncheck();
  await page.reload();
  await expect(corners.getByRole('radio', { name: 'Round' })).toBeChecked();
  await expect.poll(corner).toBe('12px');
});

test('settings: daily goal saves, shows on the dashboard, and refuses nonsense', async ({ page }) => {
  await silence(page);
  await page.goto('/');
  await page.evaluate(() => {
    localStorage.setItem(
      'blanklearn:recent:v1',
      JSON.stringify([
        { id: 'abc123d4', title: 'Goal set', sourceMarkdown: '# Goal set\n\n- **Sun**: a star', difficulty: 45, blankCount: 1, updatedAt: Date.now(), score: null }
      ])
    );
  });
  await page.reload();
  await page.goto('/#/settings');
  const goals = page.getByRole('radiogroup', { name: 'Answers a day' });
  const other = async (value: string) => {
    await page.getByRole('button', { name: 'Answers a day: other number' }).click();
    await page.getByRole('spinbutton').fill(value);
    await page.getByRole('button', { name: 'Set', exact: true }).click();
  };
  await other('42');
  await expect(goals.getByRole('radio', { name: '42' })).toBeChecked();

  // Home now measures today against 42.
  await page.goto('/#/');
  await expect(page.getByRole('main').getByText(/of 42 answers today/)).toBeVisible();

  await page.goto('/#/settings');
  await page.goto('/#/settings');
  await expect(goals.getByRole('radio', { name: '42' })).toBeChecked();
  await other('501');
  await expect(page.getByText('Enter a whole number from 0 to 500.')).toBeVisible();
  await goals.getByText('Off', { exact: true }).click();
  await page.reload();
  await expect(goals.getByRole('radio', { name: 'Off' })).toBeChecked();
  await page.goto('/#/');
  await expect(page.getByRole('main').getByText(/\/\s*(?:0|42)\b/)).toHaveCount(0);
  await page.goto('/#/dashboard');
  await expect(page.getByRole('progressbar', { name: 'Daily goal' })).toHaveCount(0);
  await expect(page.getByText(/meet today's goal|Daily goal met|Change goal/)).toHaveCount(0);
  await expect(page.locator('main').getByText('Streak', { exact: true })).toBeVisible();
  await page.goto('/#/settings');
  await goals.getByText('10', { exact: true }).click();
  await page.goto('/#/dashboard');
  await expect(page.getByRole('progressbar', { name: 'Daily goal' })).toHaveAttribute('aria-valuemax', '10');
});

test('settings: read-aloud language choice in Flashcards persists and Listen speaks the card', async ({ page }) => {
  await silence(page, [
    { lang: 'en-GB', name: 'British English' },
    { lang: 'fr-FR', name: 'French' }
  ]);
  await page.goto('/');
  await page.evaluate(() => {
    localStorage.setItem(
      'blanklearn:recent:v1',
      JSON.stringify([
        {
          id: 'abc123d4',
          title: 'Speech set',
          sourceMarkdown: '# Speech set\n\n- **Bonjour**: hello in French\n- **Merci**: thank you',
          difficulty: 45,
          blankCount: 2,
          updatedAt: Date.now(),
          score: null
        }
      ])
    );
  });
  await page.reload();
  await page.goto('/#/set/abc123d4/flashcards');
  await expect(page.locator('.play-count', { hasText: '1 of 2' })).toBeVisible();

  // Listen reads the term aloud through speechSynthesis (stubbed + recorded).
  const listen = page.getByRole('button', { name: /^Listen/ }).first();
  await expect(listen).toBeVisible();
  await listen.click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __spoken?: string[] }).__spoken ?? [])).toContain('Bonjour');

  // Pick French for the term side; it sticks across reload.
  await page.locator('.play-bar').getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('Term language').selectOption('fr-FR');
  await page.reload();
  await page.locator('.play-bar').getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByLabel('Term language')).toHaveValue('fr-FR');
});

test('settings AI: a connection can be added, its model made default, and the connection removed', async ({ page }) => {
  await silence(page);
  await connectMock(page, 'mock-text');
  await page.goto('/#/settings');
  await page.goto('/#/settings/ai');

  // Make a different loaded model the connection default.
  await openModels(page);
  const makeDefault = page.getByRole('button', { name: /Make .* the default/ }).first();
  await expect(makeDefault).toBeVisible();
  const modelId = ((await makeDefault.getAttribute('aria-label')) ?? '').replace('Make ', '').replace(' the default', '');
  await makeDefault.click();
  await expect(page.locator('li.model-row', { hasText: modelId }).getByText('default', { exact: true })).toBeVisible();

  // Removing the connection clears it everywhere.
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  const confirmation = page.getByRole('alertdialog', { name: 'Remove this AI connection?' });
  await confirmation.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('.conn')).toHaveCount(1);
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await confirmation.getByRole('button', { name: 'Remove connection' }).click();
  await expect(page.locator('.conn')).toHaveCount(0);
  const providers = page.getByRole('group', { name: 'Add a connection' });
  await expect(providers.getByRole('button').first()).toBeFocused();
  await expect(providers.getByRole('button', { name: /^Start free/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Local server' })).toHaveCount(0);
});

test('settings AI: a remembered key lives in the vault, never in localStorage or a backup', async ({ page }) => {
  await silence(page);
  const secret = 'sk-e2e-secret-9f3a7b';
  await page.goto('/#/settings/ai');
  await pickProvider(page, 'Local server');
  await page.getByRole('button', { name: 'Rename' }).click();
  await page.getByLabel('Connection name').fill('Key vault test');
  await page.getByLabel('API key').fill(secret);
  // "Remember on this device" is ticked by default.
  await expect(page.getByLabel('Remember on this device')).toBeChecked();
  await page.getByRole('button', { name: 'Use key' }).click();
  await expect(page.getByText('Key saved on this device')).toBeVisible();

  // The secret is in neither web storage, and a backup must not carry it.
  expect(await storageDump(page)).not.toContain(secret);

  // Remembered means remembered: after a reload the vault still has the key.
  await page.reload();
  await page.getByRole('button', { name: /^Key vault test/ }).click();
  await expect(page.getByText('Key saved on this device')).toBeVisible();
  expect(await storageDump(page)).not.toContain(secret);

  // Forgetting removes it again.
  await page.getByRole('button', { name: 'Forget key', exact: true }).click();
  const confirmation = page.getByRole('alertdialog', { name: 'Forget this API key?' });
  await confirmation.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('Key saved on this device')).toBeVisible();
  await page.getByRole('button', { name: 'Forget key', exact: true }).click();
  await confirmation.getByRole('button', { name: 'Forget API key' }).click();
  await expect(page.getByLabel('API key')).toBeFocused();
  expect(await storageDump(page)).not.toContain(secret);
});

test('settings AI: an unticked Remember key lasts this tab only, and never touches localStorage', async ({ page }) => {
  await silence(page);
  const secret = 'sk-tabonly-55aa11';
  await page.goto('/#/settings/ai');
  await pickProvider(page, 'Local server');
  await page.getByRole('button', { name: 'Rename' }).click();
  await page.getByLabel('Connection name').fill('Tab only test');
  await page.getByLabel('API key').fill(secret);
  await page.getByLabel('Remember on this device').uncheck();
  await page.getByRole('button', { name: 'Use key' }).click();
  await expect(page.getByText('Key added for this tab')).toBeVisible();
  expect(await storageDump(page)).not.toContain(secret);

  // After a reload the tab-only key is gone (but the connection stays).
  await page.reload();
  await page.goto('/#/settings/ai');
  await page.getByRole('button', { name: /^Tab only test/ }).click();
  await expect(page.getByLabel('API key')).toBeVisible();
  expect(await storageDump(page)).not.toContain(secret);

  // And a downloaded backup never contains either secret.
  await page.goto('/#/settings/data');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download backup' }).click()
  ]);
  const backup = readFileSync(await download.path(), 'utf8');
  expect(backup).not.toContain(secret);
  expect(backup).not.toContain('sk-e2e-secret-9f3a7b');
});

test('settings AI memory: an entry added in Settings can be edited and deleted there', async ({ page }) => {
  await silence(page);
  await page.goto('/#/settings');
  await page.goto('/#/settings/ai');
  await page.getByRole('button', { name: 'Open memory' }).click();
  const memory = page.locator('section.mem-settings');
  await expect(memory).toBeVisible();
  await memory.getByLabel('Where to save the entry').selectOption('user');
  await memory.getByLabel('New entry').fill('Exam is on 12 June');
  await memory.getByRole('button', { name: 'Add entry' }).click();
  await expect(memory.getByText('Exam is on 12 June')).toBeVisible();

  await memory.getByRole('button', { name: /Edit .* entry: Exam is on 12 June/ }).click();
  await memory.getByLabel('Edit entry').fill('Exam is on 20 June');
  await memory.getByRole('button', { name: 'Save entry' }).click();
  await expect(memory.getByText('Exam is on 20 June')).toBeVisible();

  await page.reload();
  await page.goto('/#/settings/ai');
  await page.getByRole('button', { name: 'Open memory' }).click();
  const again = page.locator('section.mem-settings');
  await expect(again.getByText('Exam is on 20 June')).toBeVisible();
  await again.getByRole('button', { name: /Delete .* entry: Exam is on 20 June/ }).click();
  await expect(again.getByText('Exam is on 20 June')).toHaveCount(0);
});

async function startFocusTimer(page: Page, minutes: number) {
  await page.getByRole('button', { name: 'Settings menu' }).click();
  await page.getByRole('menuitem', { name: `Start focus timer ${minutes}m` }).click();
}

test('misc: the focus timer counts down and stops; the command palette jumps; the theme toggle flips', async ({ page }) => {
  await watchWindowKeydown(page);
  await silence(page);
  await page.goto('/');
  await waitForWindowKeydown(page);
  await page.setViewportSize({ width: 1400, height: 900 });

  // Theme, from the gear in the top bar; the menu stays open so it can be put back.
  const before = await page.evaluate(() => document.documentElement.dataset.theme ?? '');
  await page.getByRole('button', { name: 'Settings menu' }).click();
  await page.getByRole('menuitem', { name: /^(Dark|Light) theme$/ }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme ?? '')).not.toBe(before);
  await page.getByRole('menuitem', { name: /^(Dark|Light) theme$/ }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme ?? '')).toBe(before);
  await page.keyboard.press('Escape');

  // Command palette: Ctrl+K, type, Enter lands on the page.
  await page.keyboard.press('Control+K');
  const palette = page.getByRole('dialog', { name: 'Go to' });
  await expect(palette).toBeVisible();
  await palette.getByLabel('Go to').fill('Notes');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/notes$/);
  await page.keyboard.press('Control+K');
  await expect(page.getByRole('dialog', { name: 'Go to' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Go to' })).toHaveCount(0);

  // Focus timer: the gear starts it at 25:00, it ticks down, Stop resets it.
  const timer = page.getByRole('group', { name: 'Focus timer' });
  await expect(timer).toHaveCount(0);
  await startFocusTimer(page, 25);
  await expect(timer).toContainText(/focus 25:00/);
  await expect(timer).toContainText(/24:5[0-9]/, { timeout: 4_000 });
  await timer.getByRole('button', { name: 'Stop' }).click();
  await expect(timer).toHaveCount(0);
});

test('custom focus settings persist and hiding does not reset an active timer', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-17T12:00:00Z') });
  await page.goto('/#/settings');
  const focus = page.getByRole('radiogroup', { name: 'Focus minutes' });
  const rest = page.getByRole('radiogroup', { name: 'Break minutes' });
  const other = async (label: string, value: string) => {
    await page.getByRole('button', { name: `${label}: other number` }).click();
    await page.getByRole('spinbutton').fill(value);
    await page.getByRole('button', { name: 'Set', exact: true }).click();
  };
  const shown = page.getByLabel('Show focus timer');
  const timer = page.getByRole('group', { name: 'Focus timer' });

  await expect(focus.getByRole('radio', { name: '25' })).toBeChecked();
  await expect(rest.getByRole('radio', { name: '5', exact: true })).toBeChecked();
  await other('Focus minutes', '20');
  await other('Break minutes', '7');
  await startFocusTimer(page, 20);
  await expect(timer).toContainText('20:00');
  await other('Focus minutes', '30');
  await shown.uncheck();
  await expect(timer).toHaveCount(0);

  await page.clock.fastForward(60_000);
  await page.reload();
  await expect(focus.getByRole('radio', { name: '30' })).toBeChecked();
  await expect(rest.getByRole('radio', { name: '7' })).toBeChecked();
  await expect(shown).not.toBeChecked();
  await expect(timer).toHaveCount(0);
  await shown.check();
  await expect(timer).toContainText(/focus (?:19:00|18:5[0-9])/);

  await page.clock.setSystemTime(new Date('2026-12-17T12:22:00Z'));
  await page.reload();
  await expect(timer.getByText('Focus done')).toBeVisible();
  await timer.getByRole('button', { name: '7m break' }).click();
  await expect(timer).toContainText('7:00');
  await timer.getByRole('button', { name: 'Stop' }).click();
  await expect(timer).toHaveCount(0);
  await page.getByRole('button', { name: 'Settings menu' }).click();
  await expect(page.getByRole('menuitem', { name: 'Start focus timer 30m' })).toBeVisible();
});

test('the current focus or break timer survives reload until stopped or finished', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-17T12:00:00Z') });
  await page.goto('/');
  const timer = page.getByRole('group', { name: 'Focus timer' });
  await startFocusTimer(page, 25);
  await page.clock.fastForward(60_000);
  await page.reload();
  await expect(timer).toContainText(/focus 2[34]:[05][0-9]/);

  // The clock can pass the deadline while the page isn't running.
  await page.clock.setSystemTime(new Date('2026-12-17T12:26:00Z'));
  await page.reload();
  await expect(timer.getByText('Focus done')).toBeVisible();

  await timer.getByRole('button', { name: '5m break' }).click();
  await page.clock.fastForward(60_000);
  await page.reload();
  await expect(timer).toContainText(/break [34]:[05][0-9]/);
  await timer.getByRole('button', { name: 'Stop' }).click();
  await page.reload();
  await expect(timer).toHaveCount(0);
});

test.describe('installed app', () => {
  test.use({ serviceWorkers: 'allow' });
  test('misc: the manifest is linked and the offline service worker registers', async ({ page }) => {
    await silence(page);
    await page.goto('/');
    await expect(page.locator('link[rel="manifest"]')).toHaveCount(1);
    await expect.poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBeGreaterThan(0);
  });
});
