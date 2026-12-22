import { expect, test } from '@playwright/test';
import { stubAudio } from './games-helpers';

test.use({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true });
test('phone game menu shields the header and restores focus to existing round settings', async ({ page }) => {
  await stubAudio(page);
  await page.goto('/#/set/sample000/match');
  await page.getByRole('button', { name: 'Ready' }).tap();
  const gear = page.locator('.play-bar .play-side > button');
  const back = page.locator('.play-back button');
  const menu = page.locator('.play-menu-btn');
  const dialog = page.getByRole('dialog', { name: 'Menu' });
  const settings = page.locator('.play-panel');
  const main = page.locator('#document-panel');
  const tapCenter = async (locator: typeof gear) => {
    const box = (await locator.boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  };

  for (const viewport of [{ width: 320, height: 568 }, { width: 568, height: 320 }]) {
    await page.setViewportSize(viewport);
    await menu.tap();
    await expect(dialog).toBeVisible();
    await tapCenter(gear);
    await expect(dialog).toHaveCount(0);
    await expect(settings).toHaveCount(0);
    await expect(menu).toBeFocused();

    await menu.tap();
    await tapCenter(back);
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(/\/match$/);

    await gear.tap();
    await expect(settings).toBeVisible();
    await menu.tap();
    await expect(dialog).toBeVisible();
    await expect(main).toHaveAttribute('inert', '');
    await settings.evaluate((panel) => (panel as HTMLElement).focus());
    await expect(dialog.getByRole('button', { name: 'Home' })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(dialog.locator(':focus')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(main).not.toHaveAttribute('inert');
    await expect(settings).toBeFocused();
    await settings.getByRole('button', { name: 'Done' }).tap();

    await menu.tap();
    await menu.tap();
    await expect(dialog).toHaveCount(0);
    await expect(menu).toBeFocused();
    await expect(page).toHaveURL(/\/match$/);
  }
  await menu.tap();
  await dialog.getByRole('button', { name: 'Study', exact: true }).tap();
  await expect(page).toHaveURL(/#\/study$/);
  await expect(main).not.toHaveAttribute('inert');
  await expect(main.getByRole('heading', { name: 'Study', exact: true })).toBeVisible();
});

test('phone menu yields to Ask AI and Search overlays in either opening order', async ({ page }) => {
  await stubAudio(page);
  await page.goto('/#/set/sample000/match');
  await page.getByRole('button', { name: 'Ready' }).tap();
  const menu = page.locator('.play-menu-btn');
  const dialog = page.getByRole('dialog', { name: 'Menu' });
  const main = page.locator('#document-panel');
  for (const viewport of [{ width: 320, height: 568 }, { width: 568, height: 320 }]) {
    await page.setViewportSize(viewport);
    await menu.tap();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Control+j');
    const dock = page.locator('#assistant');
    await expect(dock).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await expect(main).not.toHaveAttribute('inert');
    await expect(menu).toBeDisabled();
    await menu.evaluate((button: HTMLButtonElement) => button.click());
    await expect(dialog).toHaveCount(0);
    const dockClose = dock.getByRole('button', { name: 'Close Ask AI', exact: true });
    await dockClose.tap();
    await expect(dock).toHaveCount(0);
    await expect(menu).toBeEnabled();

    await menu.tap();
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: /Go to/ });
    await expect(palette).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await expect(main).not.toHaveAttribute('inert');
    await expect(menu).toBeDisabled();
    await menu.evaluate((button: HTMLButtonElement) => button.click());
    await expect(dialog).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(palette).toHaveCount(0);
    await expect(menu).toBeEnabled();
  }
  await menu.tap();
  await dialog.getByRole('button', { name: 'Search' }).tap();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: /Go to/ })).toBeVisible();
});
