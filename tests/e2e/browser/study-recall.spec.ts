import { expect, test } from '@playwright/test';
import { goStudy } from './helpers';
import { createSetViaHome, openMode, setHash, silence } from './study-helpers';

test.beforeEach(async ({ page }) => {
  await silence(page);
});

test('write what you remember, see what you left out, then recall it all', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await openMode(page, setId, 'recall');
  await expect(page.getByRole('heading', { name: 'Read it through' })).toBeVisible();

  await page.getByRole('button', { name: 'Skip to writing from memory' }).click();
  await expect(page.getByRole('heading', { name: 'Write what you remember' })).toBeVisible();
  const box = page.getByLabel('Everything you remember');
  const check = page.getByRole('button', { name: 'Check what I recalled' });
  await expect(check).toBeDisabled();

  await box.fill('Chlorophyll absorbs sunlight. Glucose stores energy. Oxygen is released from water.');
  await expect(check).toBeEnabled();
  await check.click();

  // Score straight away; the left-out terms are named on the re-read step.
  await expect(page.getByRole('heading', { name: 'You recalled 60% of the terms.' })).toBeVisible();
  await expect(page.locator('.display-num')).toHaveText('3 / 5');
  await expect(page.locator('main')).toContainText('2 terms still to recall');

  // Re-read just the missing two, hide them, write them.
  await page.getByRole('button', { name: "Show what's left" }).click();
  await expect(page.getByRole('heading', { name: 'Re-read the 2 you left out' })).toBeVisible();
  await expect(page.locator('.recall-left')).toContainText('Stomata');
  await expect(page.locator('.recall-left')).toContainText('Chloroplast');
  await page.getByRole('button', { name: 'Hide it and rewrite' }).click();
  await expect(page.getByRole('heading', { name: 'Write the 2 you left out' })).toBeVisible();
  await page.getByLabel('Everything you remember').fill('Stomata are pores. The chloroplast is the organelle.');
  await page.getByRole('button', { name: 'Check what I recalled' }).click();

  await expect(page.getByRole('heading', { name: 'Everything recalled, in 2 rounds.' })).toBeVisible();
  await expect(page.locator('.display-num')).toHaveText('5 / 5');

  // The recorded score is the first-write recall (60%); later rounds are
  // practice after re-reading, so the best stays at the first check.
  await page.goto(`/${setHash(setId)}`);
  await goStudy(page);
  await expect(page.locator('.mode-card-stat').filter({ hasText: 'best 60%' })).toBeVisible();
});

test('a one-term recall scores honestly and offers flashcards for the rest', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await openMode(page, setId, 'recall');
  await expect(page.getByRole('heading', { name: 'Read it through' })).toBeVisible();
  await page.getByRole('button', { name: 'Skip to writing from memory' }).click();
  await page.getByLabel('Everything you remember').fill('Glucose');
  await page.getByRole('button', { name: 'Check what I recalled' }).click();

  await expect(page.getByRole('heading', { name: 'You recalled 20% of the terms.' })).toBeVisible();
  await page.getByRole('button', { name: 'Study them as flashcards' }).click();
  await expect(page.locator('button.flash-card')).toBeVisible();
  await expect(page.locator('.flash-count')).toHaveText('1 / 4');
});
