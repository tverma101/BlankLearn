import { expect, test, type Page } from '@playwright/test';
import { goStudy } from './helpers';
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

/** The Progress panel due count, a dt/dd pair ("Due today" / number). */
const dueToday = (page: Page) => page.locator('dt:has-text("Due today") + dd');

async function answerReview(page: Page, text: string) {
  const input = page.locator('form.learn-written .learn-input');
  await input.fill(text);
  await page.keyboard.press('Enter');
  await expect(page.locator('.learn-feedback')).toBeVisible();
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
  await expect(dueToday(page)).toHaveCount(0);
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
  await expect(dueToday(page)).toHaveText('0');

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
  await expect(dueToday(page)).toHaveText('1');
  await expect(page.getByRole('button', { name: 'Review 1 due' })).toBeVisible();

  // Review it: the cloze card asks for its term.
  await page.goto('/#/review');
  await expect(page.locator('#review-prompt')).toContainText('Plants use');
  await answerReview(page, 'chlorophyll');
  await expect(page.locator('.learn-feedback')).toContainText('Right.');
  await page.getByRole('button', { name: /Continue/ }).click();
  await expect(page.getByRole('heading', { name: 'Review done: 1 of 1 right.' })).toBeVisible();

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
  await expect(page.locator('.learn-feedback')).toContainText('chlorophyll');
  await page.getByRole('button', { name: /Continue/ }).click();
  await expect(page.getByRole('heading', { name: 'Review done: 0 of 1 right.' })).toBeVisible();

  await page.reload();
  await page.goto('/#/review');
  await expect(page.getByRole('heading', { name: 'All caught up.' })).toBeVisible();
});
