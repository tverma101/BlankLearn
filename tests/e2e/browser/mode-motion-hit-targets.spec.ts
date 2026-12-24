import { expect, test } from '@playwright/test';

for (const viewport of [{ width: 320, height: 568 }, { width: 568, height: 240 }, { width: 1280, height: 900 }]) {
  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    const mobile = viewport.width <= 640;
    test.describe(`mode motion at ${viewport.width}×${viewport.height}, ${reducedMotion}`, () => {
      test.use({ viewport, isMobile: mobile, hasTouch: mobile, reducedMotion });
      test('Back is a live hit target immediately while opening a mode', async ({ page }) => {
        await page.goto('/#/set/sample000/flashcards');
        await expect(page.getByRole('button', { name: 'Flip card' })).toBeVisible();
        const back = page.getByRole('button', { name: 'Back to Study' });
        await back.click();
        const tile = page.locator('.mode-card[data-mode="flashcards"]');
        for (const action of ['back', 'Escape', 'back']) {
          if (mobile) await tile.tap();
          else await tile.click();
          await back.waitFor({ state: 'visible' });
          // A locator click would wait for the overlay/animation to end and mask
          // the dropped tap. Inspect and use a real pointer at the live center.
          const position = await back.evaluate((el) => {
            const r = el.getBoundingClientRect();
            const x = r.x + r.width / 2, y = r.y + r.height / 2;
            return { x, y, hit: el.contains(document.elementFromPoint(x, y)),
              opacity: getComputedStyle(el.closest('.play-bar')!).opacity };
          });
          expect(position.hit).toBe(true);
          expect(position.opacity).toBe('1');
          if (action === 'Escape') await page.keyboard.press('Escape');
          else if (mobile) await page.touchscreen.tap(position.x, position.y);
          else await page.mouse.click(position.x, position.y);
          await expect(tile).toBeVisible();
          await expect(page).toHaveURL(/#\/study$/);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
          if (reducedMotion === 'reduce') await expect(page.locator('.mode-trace')).toHaveCount(0);
        }
      });
    });
  }
}
