import { expect, test, type Page } from '@playwright/test';
import { expectOneLine, goStudy } from './helpers';
import { createSetViaHome, openMode, setHash, silence } from './study-helpers';

/**
 * A card missed today is scheduled tomorrow (FSRS minimum interval is one
 * day), so no same-day UI action can make it due. These specs fast-forward
 * the page clock (the app reads Date.now() for its day number) to stand in
 * for the learner returning later, then drive everything through the UI.
 */
const DAY_MS = 86_400_000;

async function missFirstCardInFlashcards(page: Page, setId: string) {
  await openMode(page, setId, 'flashcards');
  await expect(page.locator('button.flash-card')).toBeVisible();
  await page.locator('button.flash-card').click();
  await page.getByRole('button', { name: /Again/ }).click();
}

/** How much of the set is memorized, under its tabs. What is due is on the Review button alone. */
const memorized = (page: Page) => page.locator('.memorized-line');

async function answerReview(page: Page, text: string) {
  const input = page.locator('form.play-answer .play-input');
  await input.fill(text);
  await page.keyboard.press('Enter');
  await expect(page.locator('.play-verdict')).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await silence(page);
});

test('a set not studied yet shows no progress block and no badge in the navigation', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await page.goto(`/${setHash(setId)}`);
  await goStudy(page);
  await expect(page.locator('.study-source-name')).toBeVisible();
  // No row of zeros before there is anything to count.
  await expect(memorized(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /\d+ due/ })).toHaveCount(0);

  // Nothing studied yet: Review explains itself and points to studying, not back to a dashboard.
  await page.goto('/#/review');
  await expect(page.getByRole('heading', { name: 'Nothing to review yet.' })).toBeVisible();
  await page.getByRole('button', { name: 'Start studying' }).click();
  await expect(page).toHaveURL(/#\/study$/);
});

test('a card missed today is due when the learner returns, and clears when reviewed', async ({ page }) => {
  await page.clock.install();
  const { setId } = await createSetViaHome(page);
  await missFirstCardInFlashcards(page, setId);
  await page.goto(`/${setHash(setId)}`);
  await goStudy(page);
  await expect(memorized(page)).toContainText(/^0 of \d+ memorizedNext review /);
  await expect(page.getByRole('button', { name: /^Review \d+ due$/ })).toHaveCount(0);

  // Two days later the missed cloze card is due everywhere it is counted.
  // Reload: a returning learner loads the app fresh (the Study due total
  // is computed when the shell mounts).
  await page.clock.setSystemTime(new Date(Date.now() + 2 * DAY_MS));
  await page.reload();
  await page.goto(`/${setHash(setId)}`);
  await expect(
    page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Study 1 due' })
  ).toBeVisible();
  await goStudy(page);
  await expect(memorized(page)).toHaveText(/^0 of \d+ memorized$/);
  await expect(page.getByRole('button', { name: 'Review 1 due' })).toBeVisible();

  // Review it: the cloze card asks for its term.
  await page.goto('/#/review');
  await expect(page.locator('#review-prompt')).toContainText('Plants use');
  await answerReview(page, 'chlorophyll');
  await expect(page.locator('.play-verdict')).toContainText('Right.');
  await page.getByRole('button', { name: /Continue/ }).click();
  await expect(page.getByRole('heading', { name: 'Review done.' })).toBeVisible();
  await expect(page.getByText('1/1', { exact: true })).toBeVisible();

  await page.reload();
  await page.goto('/#/review');
  await expect(page.getByRole('heading', { name: 'All caught up.' })).toBeVisible();
});

test('a review answered wrong shows the answer and comes back tomorrow, not today', async ({ page }) => {
  await page.clock.install();
  const { setId } = await createSetViaHome(page);
  await missFirstCardInFlashcards(page, setId);

  await page.clock.setSystemTime(new Date(Date.now() + 2 * DAY_MS));
  await page.goto('/#/review');
  await expect(page.locator('#review-prompt')).toContainText('Plants use');
  await answerReview(page, 'banana');
  await expect(page.locator('.play-verdict')).toContainText('chlorophyll');
  await page.getByRole('button', { name: /Continue/ }).click();
  await expect(page.getByRole('heading', { name: 'Review done.' })).toBeVisible();
  await expect(page.getByText('0/1', { exact: true })).toBeVisible();

  await page.reload();
  await page.goto('/#/review');
  await expect(page.getByRole('heading', { name: 'All caught up.' })).toBeVisible();
});

test('the installed app shows how much is due on its icon, until it is reviewed or turned off', async ({ page }) => {
  await page.addInitScript(() => {
    const icon = window as unknown as { __badge: number };
    icon.__badge = 0;
    Object.assign(navigator, {
      setAppBadge: (count: number) => ((icon.__badge = count), Promise.resolve()),
      clearAppBadge: () => ((icon.__badge = 0), Promise.resolve())
    });
    // Installed, on a device that shows the number without asking.
    Object.defineProperty(navigator, 'platform', { get: () => 'Win32' });
    const real = window.matchMedia.bind(window);
    window.matchMedia = (query) => (query === '(display-mode: standalone)' ? { ...real('all'), matches: true } : real(query));
  });
  const badge = () => page.evaluate(() => (window as unknown as { __badge: number }).__badge);
  await page.clock.install();
  const { setId } = await createSetViaHome(page);
  await missFirstCardInFlashcards(page, setId);
  expect(await badge()).toBe(0);

  await page.clock.fastForward(2 * DAY_MS);
  await page.reload();
  await expect.poll(badge).toBe(1);

  await page.goto('/#/settings');
  const toggle = page.getByRole('checkbox', { name: 'Due count on the app icon' });
  await toggle.uncheck();
  await expect.poll(badge).toBe(0);
  await toggle.check();
  await expect.poll(badge).toBe(1);

  await page.goto('/#/review');
  await answerReview(page, 'not the answer');
  await page.keyboard.press('Enter');
  await expect(page.locator('.play-done, .game-done').first()).toBeVisible();
  // Switching away from the results is enough: the learner need not leave Review first.
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect.poll(badge).toBe(0);
});

test('Review, Study and Progress keep their bars on one line at any width, however long the set name', async ({ page }) => {
  await page.goto('/');
  await page.evaluate((examDate) => {
    const sourceMarkdown = '# Organic chemistry: functional groups and their reactions\n\n- **Alcohol**: a carbon bonded to an OH group\n- **Ketone**: a carbonyl between two carbons';
    localStorage.setItem('blanklearn:recent:v1', JSON.stringify([{ id: 'longname1', title: 'Organic chemistry: functional groups and their reactions', sourceMarkdown, difficulty: 45, blankCount: 2, updatedAt: Date.now(), score: null, examDate, examCapacity: 20 }]));
  }, new Date(Date.now() + 30 * DAY_MS).toISOString().slice(0, 10));
  await page.reload();
  await missFirstCardInFlashcards(page, 'longname1');
  await page.clock.install({ time: new Date(Date.now() + 2 * DAY_MS) });
  for (const [hash, ready] of [['review', '#review-prompt'], ['study', '.mode-card'], ['set/longname1', '.card-tile'], ['dashboard', '.prog-tile']] as const) {
    await page.goto(`/#/${hash}`);
    await expect(page.locator(ready).first()).toBeVisible();
    for (const width of [320, 390, 641, 900, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await expectOneLine(page, '.play-bar, .study-head, .study-bar, .prog-tile');
    }
  }
});
