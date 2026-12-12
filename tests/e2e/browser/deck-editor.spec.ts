import { expect, test } from '@playwright/test';
import { expectNoHorizontalScroll, libraryRegion } from './helpers';

test.use({ launchOptions: { args: ['--mute-audio'] } });

test('deck editor: create a blank presentation, edit it, and find the edits after a reload', async ({ page }) => {
  // No browser run in this repo makes noise: stub speech and media playback.
  await page.addInitScript(() => {
    try {
      Object.defineProperty(window, 'speechSynthesis', {
        value: { speak: () => undefined, cancel: () => undefined, getVoices: () => [] },
        configurable: true
      });
    } catch {
      // The property may already be set.
    }
    HTMLMediaElement.prototype.play = () => Promise.resolve();
  });

  await page.goto('/#/library');
  const library = libraryRegion(page);
  await library.locator('.lib-new-button').click();
  await library.getByRole('menuitem', { name: 'Presentation' }).click();

  // A blank presentation opens in edit mode on its one title slide.
  await expect(page.getByRole('heading', { name: 'Edit slides' })).toBeVisible();
  await page.waitForURL(/\/deck\//);
  const deckUrl = page.url();
  const status = page.locator('.deck-edit-bar').getByRole('status');

  await page.getByLabel('Title for slide 1', { exact: true }).fill('Photosynthesis basics');
  await page.getByLabel('Subtitle for slide 1', { exact: true }).fill('How plants make food');
  await page.getByLabel('Layout for slide 1', { exact: true }).selectOption('points');
  await page.getByLabel('Points for slide 1', { exact: true }).fill('Chlorophyll absorbs sunlight\nGlucose stores energy');

  // Add a slide after this one, name it, and move it to the front.
  await page.getByRole('button', { name: 'Add a slide after slide 1' }).click();
  await page.getByLabel('Title for slide 2', { exact: true }).fill('Leaves');
  await page.getByRole('button', { name: 'Move slide 2 up' }).click();
  await expect(page.getByRole('button', { name: 'Slide 1: Leaves' })).toBeVisible();

  // Delete it and undo from the toast.
  await page.getByRole('button', { name: 'Delete slide 1' }).click();
  await expect(page.getByText('Slide deleted.')).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('button', { name: 'Slide 1: Leaves' })).toBeVisible();

  // The autosave settles, Done returns to the reader.
  await expect(status).toContainText('Saved');
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('button', { name: 'Edit slides' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Slide 1 of 2: Leaves' })).toBeVisible();

  // After a reload the edits are still there.
  await page.goto(deckUrl);
  await page.getByRole('button', { name: 'Edit slides' }).click();
  await expect(page.getByLabel('Title for slide 1', { exact: true })).toHaveValue('Leaves');
  await page.getByRole('button', { name: 'Slide 2: Photosynthesis basics' }).click();
  await expect(page.getByLabel('Title for slide 2', { exact: true })).toHaveValue('Photosynthesis basics');
  await expect(page.getByLabel('Points for slide 2', { exact: true })).toHaveValue('Chlorophyll absorbs sunlight\nGlucose stores energy');

  // Phone width: the editor stacks with no sideways page scroll.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('heading', { name: 'Edit slides' })).toBeVisible();
  await expectNoHorizontalScroll(page, 'Deck editor at phone width');
});
