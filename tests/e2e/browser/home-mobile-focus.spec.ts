import { expect, test } from '@playwright/test';
import { BIG_SET_ID, seedGamesLibrary } from './games-helpers';

test.use({ hasTouch: true });

for (const [width, height] of [[320, 568], [568, 320]]) {
  test(`Continue title has a visible keyboard focus indicator at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await seedGamesLibrary(page);
    const title = page.getByRole('button', { name: 'Botany cards', exact: true });
    await expect(title).toBeVisible();

    await page.keyboard.press('Tab');
    await title.focus();
    await expect(title).toBeFocused();
    await expect(title).toHaveCSS('outline-style', 'solid');
    await expect(title).toHaveCSS('outline-width', '2px');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`#/set/${BIG_SET_ID}$`));
  });
}
