import { expect, test, type Page } from '@playwright/test';
import { seedLibrary } from './helpers';

/**
 * Navigation for humans: labelled rail on common laptop widths, tooltips in
 * the icon rail, library type chips with counts, five phone tabs with the AI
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
  await page.goto('/#/library');

  // At 1280px the rail is labelled: words visible, full-width rail, no icon-rail class.
  const stage = page.locator('.stage');
  await expect(stage).not.toHaveClass(/is-icon-rail/);
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Home' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Library' })).toContainText('Library');
  const railBox = await page.locator('.rail').boundingBox();
  expect(railBox?.width ?? 0).toBeGreaterThan(150);

  // Below 1100px (but above the phone bar) it collapses to icons with a tooltip.
  await page.setViewportSize({ width: 1024, height: 800 });
  await expect(stage).toHaveClass(/is-icon-rail/);
  const railBox2 = await page.locator('.rail').boundingBox();
  expect(railBox2?.width ?? 0).toBeLessThan(100);
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Library' }).hover();
  const tip = page.locator('.rail-tip');
  await expect(tip).toBeVisible();
  await expect(tip).toHaveText('Library');
  const tipBox = await tip.boundingBox();
  expect(tipBox).not.toBeNull();
  expect(tipBox!.x).toBeGreaterThan((railBox2?.x ?? 0) + (railBox2?.width ?? 0) - 4);
});

test('library type chips carry counts, filter by keyboard, and are remembered', async ({ page }) => {
  await stubAudio(page);
  await seedLibrary(page);
  await page.goto('/#/library');

  const tabs = page.getByRole('group', { name: 'Filter by type' });
  await expect(tabs.getByRole('button', { name: /All 4/ })).toBeVisible();
  await expect(tabs.getByRole('button', { name: /Notes 2/ })).toBeVisible();
  await expect(tabs.getByRole('button', { name: /Study sets 1/ })).toBeVisible();
  await expect(tabs.getByRole('button', { name: /Quizzes 1/ })).toBeVisible();

  // Keyboard: tab to the Notes chip and press Enter.
  await tabs.getByRole('button', { name: /Notes 2/ }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Photosynthesis note')).toBeVisible();
  await expect(page.getByText('Photosynthesis set', { exact: true })).toHaveCount(0);

  // Remembered per device: after a reload the Notes chip is still the pressed one.
  await page.reload();
  await page.goto('/#/library');
  const tabsAgain = page.getByRole('group', { name: 'Filter by type' });
  await expect(tabsAgain.getByRole('button', { name: /Notes 2/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Photosynthesis set', { exact: true })).toHaveCount(0);
});

test('the phone bar has five tabs, an AI sheet and a More sheet', async ({ page }) => {
  await stubAudio(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await seedLibrary(page);
  await page.goto('/#/');

  const nav = page.getByRole('navigation', { name: 'Main' });
  for (const name of ['Home', 'Library', 'Review', 'AI', 'More']) {
    await expect(nav.getByRole('button', { name, exact: true })).toBeVisible();
  }
  await expect(nav.getByRole('button', { name: 'Ask AI' })).toHaveCount(0);
  await expect(nav.getByRole('button', { name: 'Make with AI' })).toHaveCount(0);
  await expect(nav.getByRole('button', { name: 'Progress' })).toHaveCount(0);

  // The AI sheet offers both AI destinations; Escape closes it and focus returns.
  const aiTab = nav.getByRole('button', { name: 'AI', exact: true });
  await aiTab.click();
  const aiSheet = page.getByRole('dialog', { name: 'AI' });
  await expect(aiSheet).toBeVisible();
  await expect(aiSheet.getByRole('button', { name: 'Make with AI' })).toBeVisible();
  await expect(aiSheet.getByRole('button', { name: 'Ask AI' })).toBeVisible();
  await expect(aiTab).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(aiSheet).toBeHidden();
  await expect(aiTab).toBeFocused();

  // Choosing from the sheet navigates.
  await aiTab.click();
  await page.getByRole('dialog', { name: 'AI' }).getByRole('button', { name: 'Ask AI' }).click();
  await expect(page).toHaveURL(/#\/ask$/);

  // The More sheet carries Progress, Settings and Go to….
  await nav.getByRole('button', { name: 'More', exact: true }).click();
  const moreSheet = page.getByRole('dialog', { name: 'More' });
  await expect(moreSheet.getByRole('button', { name: 'Progress' })).toBeVisible();
  await expect(moreSheet.getByRole('button', { name: 'Settings' })).toBeVisible();
  await expect(moreSheet.getByRole('button', { name: 'Go to…' })).toBeVisible();
  await moreSheet.getByRole('button', { name: 'Progress' }).click();
  await expect(page).toHaveURL(/#\/dashboard$/);
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
});

test('a quiz page shows Library, its folder and itself as breadcrumbs; Back still works', async ({ page }) => {
  await stubAudio(page);
  // seedLibrary puts its quiz in the seeded folder (the note crumb path is covered in unit tests).
  await seedLibrary(page, { withFolder: true });
  await page.goto('/#/quiz/quize2e0001');

  const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
  await expect(crumbs.getByRole('button', { name: 'Library' })).toBeVisible();
  await expect(crumbs.getByRole('button', { name: 'Science folder' })).toBeVisible();
  await expect(crumbs).toContainText('Photosynthesis quiz');

  await crumbs.getByRole('button', { name: 'Science folder' }).click();
  await expect(page).toHaveURL(/#\/folder\/folder001$/);
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toContainText('Science folder');

  // The browser's Back returns to the quiz, as before.
  await page.goBack();
  await expect(page).toHaveURL(/#\/quiz\/quize2e0001$/);
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toContainText('Photosynthesis quiz');
});
