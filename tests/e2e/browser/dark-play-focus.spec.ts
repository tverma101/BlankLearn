import { expect, test } from '@playwright/test';
import { BIG_SET_ID, seedGamesLibrary } from './games-helpers';

for (const [width, height] of [[320, 568], [568, 320], [1280, 800]]) {
  test(`selected flashcard setting shows keyboard focus in dark mode at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.addInitScript(() => localStorage.setItem("blanklearn:appearance", "dark"));
    await seedGamesLibrary(page);
    await page.goto(`/#/set/${BIG_SET_ID}/flashcards`);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.locator('.play').getByRole('button', { name: 'Settings', exact: true }).click();
    const selected = page.locator('.play-option-values .is-on').first();
    await expect(selected).toBeVisible();
    for (let i = 0; i < 30 && !(await selected.evaluate(el => el === document.activeElement)); i++) {
      await page.keyboard.press('Tab');
    }
    await expect(selected).toBeFocused();
    const contrast = await selected.evaluate((el) => {
      const style = getComputedStyle(el);
      if (style.outlineStyle !== 'solid' || parseFloat(style.outlineWidth) < 2) return 0;
      const luminance = (color: string) => {
        const channels = color.match(/[\d.]+/g)!.slice(0, 3).map(x => Number(x) / 255)
          .map(x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
        return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
      };
      const a = luminance(style.outlineColor), b = luminance(style.backgroundColor);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    });
    expect(contrast).toBeGreaterThanOrEqual(3);
  });
}
