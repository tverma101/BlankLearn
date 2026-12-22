import { expect, test } from '@playwright/test';

test.describe('phone menus in a short landscape viewport', () => {
  test.use({ viewport: { width: 568, height: 320 }, hasTouch: true, isMobile: true });

  for (const height of [320, 240]) {
    test(`More and Search stay tappable and scroll within ${height}px`, async ({ page }) => {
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

      await page.getByRole('button', { name: 'Search', exact: true }).tap();
      const palette = page.getByRole('dialog', { name: 'Go to' });
      const box = (await palette.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(height);
      await palette.getByRole('combobox').fill('Add sources');
      await palette.getByRole('option', { name: 'Add sources' }).tap();
      await expect(page.getByRole('dialog', { name: 'Add sources' })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(568);
    });
  }
});
