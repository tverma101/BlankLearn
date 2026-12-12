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

  // A blank presentation opens ready to type, and takes its name from its first slide.
  const editor = page.getByRole('region', { name: 'Slide editor' });
  const slides = editor.getByRole('listbox', { name: 'Slides' });
  const names = () => slides.getByRole('option').evaluateAll((items) => items.map((el) => el.getAttribute('aria-label')));
  const tool = (name: string) => editor.getByRole('button', { name, exact: true });
  await expect(page.getByLabel('Title on slide 1', { exact: true })).toBeFocused();
  const deckUrl = page.url();
  await page.keyboard.type('Photosynthesis');
  await expect(page.getByLabel('Presentation title', { exact: true })).toHaveValue('Photosynthesis');

  // Bullets: Return makes the next one.
  await tool('New slide').click();
  await expect(page.getByLabel('Title on slide 2', { exact: true })).toBeFocused();
  await page.keyboard.type('Leaves');
  await page.getByLabel('Point 1 on slide 2').click();
  await page.keyboard.type('Chlorophyll absorbs sunlight');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Glucose stores energy');
  await expect(page.getByLabel('Point 2 on slide 2')).toHaveValue('Glucose stores energy');

  // A chart, edited as a table and drawn on the slide.
  await tool('New slide with a layout').click();
  await editor.getByRole('menuitem', { name: 'Points and visual' }).click();
  await page.getByLabel('Title on slide 3', { exact: true }).fill('Where it happens');
  await tool('Add a chart').click();
  await page.getByLabel('Label 1').fill('Leaf');
  await page.getByLabel('Number 1').fill('90');
  await expect(editor.locator('.deck-canvas .vis-body :is(svg, canvas)').first()).toBeVisible();

  // Drag the last slide above the second, then undo and redo it.
  await slides.getByRole('option').nth(2).dragTo(slides.getByRole('option').nth(1), { targetPosition: { x: 60, y: 8 } });
  const moved = ['Slide 1: Photosynthesis', 'Slide 2: Where it happens', 'Slide 3: Leaves'];
  await expect.poll(names).toEqual(moved);
  await tool('Undo').click();
  await expect.poll(names).toEqual(['Slide 1: Photosynthesis', 'Slide 2: Leaves', 'Slide 3: Where it happens']);
  await tool('Redo').click();
  await expect.poll(names).toEqual(moved);

  // Delete it and undo from the toast.
  await tool('Delete slide').click();
  await expect(page.getByText('Slide deleted.')).toBeVisible();
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(names).toEqual(moved);

  // The autosave settles, Done returns to the reader.
  await expect(editor.locator('.deck-status')).toHaveText('Saved');
  await tool('Done').click();
  await expect(page.getByRole('group', { name: 'Slide 1 of 3: Photosynthesis' })).toBeVisible();

  // After a reload the edits are still there.
  await page.goto(deckUrl);
  await page.reload();
  await page.getByRole('button', { name: 'Edit slides' }).click();
  await expect.poll(names).toEqual(moved);
  await slides.getByRole('option').nth(2).click();
  await expect(page.getByLabel('Point 2 on slide 3')).toHaveValue('Glucose stores energy');

  // Phone width: no sideways page scroll.
  await page.setViewportSize({ width: 390, height: 844 });
  // The labelled desktop rail (1100px and up) becomes the phone bars once the width change lands.
  await expect(page.locator('.stage')).toHaveClass(/is-icon-rail/);
  await expect(page.getByLabel('Title on slide 3', { exact: true })).toBeVisible();
  await expectNoHorizontalScroll(page, 'Deck editor at phone width');
});
