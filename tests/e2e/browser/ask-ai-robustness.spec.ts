/**
 * Ask AI robustness against the behaviour spec, driven through the real UI
 * against the local mock provider (tests/e2e/mock-ai-server.ts):
 *
 * 1. Lenient argument shapes: a create_quiz whose questions arrive as one
 *    JSON string (each choices also a string, each answer numeric text)
 *    saves all 10 questions on the first call; the whole arguments object
 *    double-encoded as one string does the same.
 * 2. Still-invalid arguments: the model gets a per-field message naming the
 *    shape to send, resends the same 10 questions, and the save succeeds.
 * 3. Work log: no raw validation text or raw tool ids are shown; a failure
 *    reads as a retried step once the retry succeeds, with the raw error
 *    behind a collapsed Details.
 * 4. Navigation mid-reply: clicking Open on a saved-item card while the
 *    reply streams must not stop it — the item opens, the docked panel
 *    keeps streaming into the same conversation. Stop, the dock close
 *    button, and Esc still stop it. The full Ask AI page keeps working
 *    (to another page and back, expand to page), the dock sits beside pages
 *    at 1400x900 and sheets at 390x844, with no sideways scroll at 390px.
 *
 * Cross-tool coercion breadth is covered cheaply in
 * tests/client/askRobustness.test.ts. Browsers run headless and silent:
 * --mute-audio (config) plus stubs for speech, media playback and
 * AudioContext below.
 */
import { expect, test, type Page } from '@playwright/test';
import { MOCK_ORIGIN, connectMock, expectNoHorizontalScroll, openActivity } from './helpers';

/** Silence every audible path before any app code runs in this page. */
async function silence(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as {
      speechSynthesis?: { speak: () => void; cancel: () => void };
      AudioContext?: unknown;
      webkitAudioContext?: unknown;
    };
    if (w.speechSynthesis) {
      w.speechSynthesis.speak = () => {};
      w.speechSynthesis.cancel = () => {};
    }
    HTMLMediaElement.prototype.play = function play() {
      return Promise.resolve();
    };
    const stubNode = { connect() {}, disconnect() {}, start() {}, stop() {} };
    class StubAudioContext {
      createOscillator() { return stubNode; }
      createGain() { return { ...stubNode, gain: { value: 0 } }; }
      createBufferSource() { return stubNode; }
      createMediaStreamDestination() { return stubNode; }
      createMediaStreamSource() { return stubNode; }
      decodeAudioData() { return Promise.resolve({}); }
      resume() { return Promise.resolve(); }
      close() { return Promise.resolve(); }
    }
    w.AudioContext = StubAudioContext;
    w.webkitAudioContext = StubAudioContext;
  });
}

async function resetMock(page: Page): Promise<void> {
  await silence(page);
  await page.request.post(`${MOCK_ORIGIN}/__reset`);
}

async function send(page: Page, text: string): Promise<void> {
  await page.getByLabel('Message').fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}

/** The finished turn's one-line work-log summary button. */
const workSummary = (page: Page) => page.getByRole('button', { name: /Worked for/ });

/** Open the finished turn's activity sheet, so its step rows can be read. */
async function expandWorkLog(page: Page): Promise<void> {
  await openActivity(page);
  await expect(page.locator('.worklog-step').first()).toBeVisible();
}

/** Open the saved quiz a card made and check it really holds 10 questions. */
async function expectSavedQuiz(page: Page, title: string): Promise<void> {
  const card = page.getByRole('group', { name: new RegExp(`^Done: Create quiz “${title}” with 10 questions$`) });
  await expandWorkLog(page);
  await expect(card).toBeVisible();
  await card.getByRole('link', { name: 'Open' }).click();
  await expect(page).toHaveURL(/#\/quiz\/[a-z0-9]+$/);
  await expect(page.getByText('10 questions', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Ready', exact: true }).click();
  await expect(page.getByText('Question 1 of 10')).toBeVisible();
}

test('a create_quiz with stringified questions saves all 10 on the first call', async ({ page }) => {
  await resetMock(page);
  await connectMock(page, 'mock-robust-stringified');

  await page.goto('/#/ask');
  await send(page, 'Make a spelling quiz with 10 questions');

  await expect(page.getByText('Saved your spelling quiz with 10 questions.')).toBeVisible();
  const summary = workSummary(page);
  await expect(summary).toBeVisible();
  await expect(summary).toContainText('used 1 tool');
  await expect(summary).not.toContainText('failed');
  await expandWorkLog(page);
  await expect(page.getByText(/was not saved|did not run/)).toHaveCount(0);
  await expectSavedQuiz(page, 'Spelling check');
});

test('a create_quiz sent as one double-encoded arguments string saves all 10', async ({ page }) => {
  await resetMock(page);
  await connectMock(page, 'mock-robust-whole');

  await page.goto('/#/ask');
  await send(page, 'Make a spelling quiz with 10 questions');

  await expect(page.getByText('Saved your whole-args quiz with 10 questions.')).toBeVisible();
  await expect(workSummary(page)).toContainText('used 1 tool');
  await expectSavedQuiz(page, 'Whole args quiz');
});

test('an invalid call gets a per-field shape message, resends the same 10, and reads as retried', async ({ page, request }) => {
  await resetMock(page);
  await connectMock(page, 'mock-robust-retry');

  await page.goto('/#/ask');
  await send(page, 'Make a spelling quiz with 10 questions');

  await expect(page.getByText('Fixed the shape and saved all 10 questions.')).toBeVisible();
  const summary = workSummary(page);
  await expect(summary).toBeVisible();
  await expect(summary).toContainText('used 2 tools');
  await expect(summary).not.toContainText('failed');
  await expandWorkLog(page);

  // The learner reads friendly words only: no raw tool id, no raw validation
  // inline, and the failed first try reads as retried now the retry worked.
  await expect(page.getByText(/Use create_quiz/)).toHaveCount(0);
  await expect(page.getByText(/was not saved/)).toHaveCount(0);
  const firstRow = page.locator('.worklog-step').filter({ hasText: 'Make a quiz' }).first();
  await expect(firstRow).toContainText('Didn’t work first time, so the AI tried again.');

  // The raw error is one click away, collapsed by default.
  const details = firstRow.locator('details.worklog-tech');
  await expect(details.locator('summary')).toHaveText('Details');
  await expect(details.locator('p')).toBeHidden();
  await details.locator('summary').click();
  await expect(details.locator('p')).toContainText('Invalid arguments for create_quiz');
  await expect(details.locator('p')).toContainText('questions must be a JSON array of objects, not a string');

  await expectSavedQuiz(page, 'Spelling retry quiz');

  // The model really was told the shape, per field, with the resend-same-
  // content instruction in the prompt it received.
  const seen = (await (await request.get(`${MOCK_ORIGIN}/__requests`)).json()) as Array<{ body?: unknown }>;
  const bodies = JSON.stringify(seen.map((entry) => entry.body ?? {}));
  expect(bodies).toContain('Invalid arguments for create_quiz: questions must be a JSON array of objects, not a string');
  expect(bodies).toContain('resend the same content');
  expect(bodies).toContain('never shrink or drop items');
});

test('opening a saved set mid-reply does not stop the reply; a small status line follows it instead of the chat', async ({ page }) => {
  await resetMock(page);
  await page.setViewportSize({ width: 1400, height: 900 });
  await connectMock(page, 'mock-robust-slow');

  await page.goto('/#/ask');
  await send(page, 'Save a set and explain it slowly');

  // Stop is in the box while it runs; the save is in the activity sheet.
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  const card = (await openActivity(page)).getByRole('group', { name: /^Done: Create set “Slow reply set”/ });
  await expect(card).toBeVisible();

  // Open the saved set while the explanation is still streaming.
  await card.getByRole('link', { name: 'Open' }).click();
  await expect(page).toHaveURL(/#\/set\/[a-z0-9]+/);
  await expect(page.getByRole('heading', { name: 'Slow reply set' })).toBeVisible();

  // The chat keeps running out of sight: no panel over the set, just one
  // line saying what it is doing, which stays once the reply is done.
  const status = page.locator('.ask-status');
  await expect(status).toBeVisible();
  await expect(status.getByRole('button', { name: /^View Ask AI: / })).toBeVisible();
  await expect(page.locator('.assistant-dock')).toBeHidden();
  await page.screenshot({ path: 'test-results/ask-robustness/status-beside-set-1400x900.png' });

  await expect(status.getByRole('button', { name: 'View Ask AI reply' })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.assistant-dock')).toBeHidden();

  // View goes back to the chat, with the whole reply there.
  await status.getByRole('button', { name: 'View Ask AI reply' }).click();
  await expect(page).toHaveURL(/#\/ask$/);
  await expect(page.locator('.ask-status')).toHaveCount(0);
  await expect(page.getByText('All done now.')).toBeVisible();
  await expect(page.getByText('Stopped', { exact: true })).toHaveCount(0);
});

test('the finished status line can be dismissed', async ({ page }) => {
  await resetMock(page);
  await connectMock(page, 'mock-robust-slow');

  await page.goto('/#/ask');
  await send(page, 'Save a set and explain it slowly');
  await expect(page.getByText(/Still writing/)).toBeVisible();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Notes' }).click();

  const status = page.locator('.ask-status');
  await expect(status.getByRole('button', { name: 'View Ask AI reply' })).toBeVisible({ timeout: 15_000 });
  await status.getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.locator('.ask-status')).toHaveCount(0);
});

test('Stop still stops a running reply on the Ask AI page', async ({ page }) => {
  await resetMock(page);
  await connectMock(page, 'mock-robust-slow');

  await page.goto('/#/ask');
  await send(page, 'Save a set and explain it slowly');
  await expect(page.getByText(/Still writing/)).toBeVisible();

  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByText('Stopped', { exact: true })).toBeVisible();
  // Give the remaining spaced chunks time to have arrived if Stop had failed.
  await page.waitForTimeout(3_500);
  await expect(page.getByText('All done now.')).toHaveCount(0);
});

test('Stop gives a waiting message back to the box and sends nothing', async ({ page }) => {
  await resetMock(page);
  await connectMock(page, 'mock-robust-slow');

  await page.goto('/#/ask');
  await send(page, 'Save a set and explain it slowly');
  await expect(page.getByText(/Still writing/)).toBeVisible();
  const box = page.getByLabel('Message');
  await box.fill('Now make cards');
  await page.getByRole('button', { name: 'Send next' }).click();
  await box.fill('and a quiz');

  // Stop turns into Send during its own press, which must not send what is in the box.
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByText('Stopped', { exact: true })).toBeVisible();
  await expect(box).toHaveValue(/Now make cards\s+and a quiz/);
  await expect(page.locator('.chat-msg.is-user')).toHaveCount(1);
});

test('closing the dock with its close button, and with Escape, still stops a running reply', async ({ page }) => {
  await resetMock(page);
  await connectMock(page, 'mock-robust-slow');

  await page.goto('/#/notes');
  await page.keyboard.press('Control+j');
  const dock = page.locator('.assistant-dock');
  await expect(dock).toBeVisible();
  await send(page, 'Save a set and explain it slowly');
  await expect(dock.getByText(/Still writing/)).toBeVisible();

  await dock.getByRole('button', { name: 'Close Ask AI' }).click();
  await expect(page.locator('.assistant-dock')).toHaveCount(0);

  await page.keyboard.press('Control+j');
  await expect(page.locator('.assistant-dock').getByText('Stopped', { exact: true })).toBeVisible();
  await expect(page.locator('.assistant-dock').getByText('All done now.')).toHaveCount(0);

  // Escape closes the dock the same way (focus is in the dock composer,
  // so the keypress targets the panel).
  await send(page, 'And again, slowly');
  await expect(page.locator('.assistant-dock').getByRole('button', { name: 'Stop' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.assistant-dock')).toHaveCount(0);
  await page.keyboard.press('Control+j');
  await expect(page.locator('.assistant-dock').getByText('Stopped', { exact: true }).first()).toBeVisible();
});

test('the Ask AI page and dock keep working across navigation, at desktop and phone sizes', async ({ page }) => {
  await resetMock(page);
  await page.setViewportSize({ width: 1400, height: 900 });
  await connectMock(page, 'mock-text');

  await page.goto('/#/notes');
  await expect(page.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible();
  await page.keyboard.press('Control+j');
  const dock = page.locator('.assistant-dock');
  await expect(dock).toBeVisible();
  await expect(dock.getByLabel('Message')).toBeVisible();
  await page.screenshot({ path: 'test-results/ask-robustness/dock-beside-notes-1400x900.png' });

  // Expand the dock to the full page, same conversation.
  await dock.getByRole('button', { name: 'Open full page' }).click();
  await expect(page).toHaveURL(/#\/ask$/);
  await expect(page.locator('.assistant.is-page')).toBeVisible();
  await expect(page.getByLabel('Message')).toBeVisible();
  await page.screenshot({ path: 'test-results/ask-robustness/ask-page-1400x900.png' });

  // The page's own way back still works: the bar to Notes, the bar to Ask AI.
  const nav = page.getByRole('navigation', { name: 'Main' });
  await nav.getByRole('button', { name: 'Notes' }).click();
  await expect(page.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible();
  await expect(page.locator('.assistant.is-page')).toHaveCount(0);
  await nav.getByRole('button', { name: 'Ask AI' }).click();
  await expect(page.locator('.assistant.is-page')).toBeVisible();

  // Phone: the page and the dock sheet, neither scrolling sideways.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.assistant.is-page')).toBeVisible();
  await expectNoHorizontalScroll(page, 'Ask AI page at 390px');
  await page.screenshot({ path: 'test-results/ask-robustness/ask-page-390x844.png' });

  await page.goto('/#/notes');
  await page.keyboard.press('Control+j');
  const sheet = page.locator('.assistant-dock');
  await expect(sheet).toBeVisible();
  await expectNoHorizontalScroll(page, 'Ask AI dock at 390px');
  await page.screenshot({ path: 'test-results/ask-robustness/ask-dock-sheet-390x844.png' });
});
