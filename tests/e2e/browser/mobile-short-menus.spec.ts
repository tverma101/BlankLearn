import { expect, test } from '@playwright/test';

test.describe('phone menus in a short landscape viewport', () => {
  test.use({ viewport: { width: 568, height: 320 }, hasTouch: true, isMobile: true });

  for (const height of [320, 240]) {
    test(`More and New stay tappable and scroll within ${height}px`, async ({ page }) => {
      await page.setViewportSize({ width: 568, height });
      await page.goto('/#/');
      const more = page.getByRole('button', { name: 'More', exact: true });
      await more.tap();
      const sheet = page.getByRole('dialog', { name: 'More' });
      await expect(sheet).toBeVisible();
      const sheetBox = (await sheet.boundingBox())!;
      expect(sheetBox.y).toBeGreaterThanOrEqual(0);
      expect(sheetBox.y + sheetBox.height).toBeLessThanOrEqual(height);
      await sheet.getByRole('button', { name: 'Close', exact: true }).tap();
      await expect(sheet).toBeHidden();

      await more.tap();
      const timer = sheet.getByRole('button', { name: /^Focus 25m/ });
      await timer.scrollIntoViewIfNeeded();
      if (height === 240) expect(await sheet.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
      await timer.tap();
      await sheet.getByRole('button', { name: 'Stop', exact: true }).tap();
      await sheet.getByRole('button', { name: 'Close', exact: true }).scrollIntoViewIfNeeded();
      await sheet.getByRole('button', { name: 'Close', exact: true }).tap();

      await page.getByRole('button', { name: 'New', exact: true }).tap();
      const menu = page.getByRole('menu', { name: 'New' });
      await expect(menu).toBeVisible();
      const menuBox = (await menu.boundingBox())!;
      expect(menuBox.y).toBeGreaterThanOrEqual(0);
      expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(height);
      const folder = menu.getByRole('menuitem', { name: /^Folder/ });
      await folder.scrollIntoViewIfNeeded();
      expect(await menu.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
      await folder.tap();
      const dialog = page.getByRole('dialog', { name: 'New folder' });
      await expect(dialog.getByRole('textbox', { name: 'Folder name' })).toBeVisible();
      await page.keyboard.press('Escape');

      await page.getByRole('button', { name: 'New', exact: true }).tap();
      await menu.getByRole('menuitem', { name: /^Add sources/ }).tap();
      await expect(page.getByRole('dialog', { name: 'Add sources' })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(568);
    });
  }
});
