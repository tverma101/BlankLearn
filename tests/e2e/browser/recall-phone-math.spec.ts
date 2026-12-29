import { expect, test } from '@playwright/test';

for (const [width, height] of [[320, 568], [568, 320]]) {
  test(`Recall keeps math and navigation reachable at ${width}×${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await page.getByRole('button', { name: 'Try the sample' }).click();
    await page.goto('/#/set/sample000/recall');
    // The sample has parts to pick from; the equation is in the whole of it.
    await page.getByRole('button', { name: /^All of / }).click();
    const equation = page.locator('.recall-read .katex-display');
    await expect(equation).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    if (width === 320) {
      expect(await equation.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
      await equation.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
      expect(await equation.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
    }
    const menu = page.locator('.play-menu-btn');
    await expect(menu).toBeInViewport({ ratio: 1 });
    await menu.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('button', { name: 'Skip to memory' }).click();
    await page.getByLabel('Everything you remember').fill('ATP');
    await page.getByRole('button', { name: 'Check what I recalled' }).click();
    await expect(page.getByRole('heading', { name: /You recalled/ })).toBeVisible();
  });
}
