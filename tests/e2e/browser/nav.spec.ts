import { expect, test, type Page } from '@playwright/test';
import { SEED, seedLibrary } from './helpers';

/**
 * Navigation for humans: labelled rail on common laptop widths, tooltips in
 * the icon rail, set and quiz chips with counts, five phone tabs with the AI
 * and More sheets, and breadcrumbs on item pages.
 * Browsers run headless and silent: no audio, no speech.
 */

test.use({ launchOptions: { args: ['--mute-audio'] } });

async function stubAudio(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as {
      speechSynthesis?: unknown;
      HTMLMediaElement: typeof HTMLMediaElement;
    };
    w.speechSynthesis = {
      speak() {},
      cancel() {},
      getVoices: () => [],
      speaking: false,
      pending: false,
      paused: false,
      addEventListener() {},
      removeEventListener() {}
    };
    w.HTMLMediaElement.prototype.play = function play() {
      return Promise.resolve();
    };
  });
}

test('the rail shows labels at 1280px and icons with tooltips below 1100px', async ({ page }) => {
  await stubAudio(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await seedLibrary(page);
  await page.goto('/#/notes');

  // At 1280px the rail is labelled: words visible, full-width rail, no icon-rail class.
  const stage = page.locator('.stage');
  await expect(stage).not.toHaveClass(/is-icon-rail/);
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Home' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Notes' })).toContainText('Notes');
  const railBox = await page.locator('.rail').boundingBox();
  expect(railBox?.width ?? 0).toBeGreaterThan(150);

  // Below 1100px (but above the phone bar) it collapses to icons with a tooltip.
  await page.setViewportSize({ width: 1024, height: 800 });
  await expect(stage).toHaveClass(/is-icon-rail/);
  const railBox2 = await page.locator('.rail').boundingBox();
  expect(railBox2?.width ?? 0).toBeLessThan(100);
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Notes' }).hover();
  const tip = page.locator('.rail-tip');
  await expect(tip).toBeVisible();
  await expect(tip).toHaveText('Notes');
  const tipBox = await tip.boundingBox();
  expect(tipBox).not.toBeNull();
  expect(tipBox!.x).toBeGreaterThan((railBox2?.x ?? 0) + (railBox2?.width ?? 0) - 4);
});

test('set and quiz chips carry counts and filter by keyboard', async ({ page }) => {
  await stubAudio(page);
  await seedLibrary(page);
  await page.goto('/#/sets');

  const tabs = page.getByRole('group', { name: 'Filter by type' });
  await expect(tabs.getByRole('button', { name: /All 2/ })).toBeVisible();
  await expect(tabs.getByRole('button', { name: /Study sets 1/ })).toBeVisible();
  await expect(tabs.getByRole('button', { name: /Quizzes 1/ })).toBeVisible();

  // Keyboard: focus the Quizzes chip and press Enter.
  await tabs.getByRole('button', { name: /Quizzes 1/ }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main').getByText('Photosynthesis quiz', { exact: true })).toBeVisible();
  await expect(page.getByRole('main').getByText('Photosynthesis set', { exact: true })).toHaveCount(0);
});

test('the phone bar has Home, Study, Notes and Ask AI tabs plus a More sheet', async ({ page }) => {
  await stubAudio(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await seedLibrary(page);
  await page.goto('/#/');

  const nav = page.getByRole('navigation', { name: 'Main' });
  for (const name of ['Home', 'Study', 'Notes', 'Ask AI', 'More']) {
    await expect(nav.getByRole('button', { name, exact: true })).toBeVisible();
  }
  // Games and Review live on Study; there is no tab of their own.
  await expect(nav.getByRole('button', { name: 'Games', exact: true })).toHaveCount(0);
  await expect(nav.getByRole('button', { name: 'Review', exact: true })).toHaveCount(0);
  await expect(nav.getByRole('button', { name: 'Make with AI' })).toHaveCount(0);
  await expect(nav.getByRole('button', { name: 'Progress' })).toHaveCount(0);

  // The More sheet carries the rest; Escape closes it and focus returns.
  const moreTab = nav.getByRole('button', { name: 'More', exact: true });
  await moreTab.click();
  const moreSheet = page.getByRole('dialog', { name: 'More' });
  await expect(moreSheet).toBeVisible();
  await expect(moreSheet.getByRole('button', { name: 'Progress' })).toBeVisible();
  await expect(moreSheet.getByRole('button', { name: 'Settings' })).toBeVisible();
  await expect(moreSheet.getByRole('button', { name: /^(Dark|Light) theme$/ })).toBeVisible();
  await expect(moreSheet.getByRole('button', { name: /^Focus 25m/ })).toBeVisible();
  await expect(moreSheet.getByRole('button', { name: 'Review' })).toHaveCount(0);
  await expect(moreTab).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(moreSheet).toBeHidden();
  await expect(moreTab).toBeFocused();

  // Choosing from the sheet navigates.
  await moreTab.click();
  await page.getByRole('dialog', { name: 'More' }).getByRole('button', { name: 'Progress' }).click();
  await expect(page).toHaveURL(/#\/dashboard$/);
  await expect(page.getByRole('heading', { name: 'Progress', exact: true })).toBeVisible();
});;

test('a note shows Notes, its folder and itself as breadcrumbs, a quiz shows Study; Back still works', async ({ page }) => {
  await stubAudio(page);
  await seedLibrary(page, { withFolder: true });
  const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' });

  await page.goto(`/#/note/${SEED.noteId}`);
  await page.getByLabel('Folder', { exact: true }).selectOption(SEED.folderId);
  await expect(crumbs.getByRole('button', { name: 'Notes' })).toBeVisible();
  await expect(crumbs).toContainText(SEED.noteTitle);
  await crumbs.getByRole('button', { name: SEED.folderName }).click();
  await expect(page).toHaveURL(/#\/folder\/folder001$/);
  await expect(crumbs).toContainText(SEED.folderName);

  // The browser's Back returns to the note, as before.
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`#/note/${SEED.noteId}$`));
  await expect(crumbs).toContainText(SEED.noteTitle);

  await page.goto(`/#/quiz/${SEED.quizId}`);
  await expect(crumbs.getByRole('button', { name: 'Study', exact: true })).toBeVisible();
  await expect(crumbs).toContainText(SEED.quizTitle);
  await crumbs.getByRole('button', { name: 'Sets and quizzes' }).click();
  await expect(page).toHaveURL(/#\/sets$/);
});
