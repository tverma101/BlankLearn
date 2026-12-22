import { test, expect } from '@playwright/test';
import { BIG_SET_ID, seedGamesLibrary } from './games-helpers';

test.use({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true });
test('game headers keep the title, count, clock and controls separate when the timer changes', async ({ page }) => {
  test.setTimeout(120_000);
  await seedGamesLibrary(page);
  for (const mode of ['truefalse', 'crossword', 'assemble', 'match']) {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto('/#/set/' + BIG_SET_ID + '/' + mode);
    await expect(page.locator('.play')).toHaveCount(1);
    await page.locator('.play').getByRole('button', { name: 'Settings', exact: true }).tap();
    const panel = page.getByRole('region', { name: 'Game settings' });
    await panel.getByRole('group', { name: 'Timer' }).getByRole('button', { name: 'On' }).tap();
    if (mode === 'truefalse') {
      await panel.getByRole('group', { name: 'Seconds per claim' }).getByRole('button', { name: '20s' }).tap();
    }
    await panel.getByRole('button', { name: 'Done' }).tap();
    await page.locator('.play').getByRole('button', { name: 'Ready' }).tap();

    for (const on of [true, false]) {
      if (!on) {
        await page.locator('.play-bar').getByRole('button', { name: 'Settings', exact: true }).tap();
        await panel.getByRole('group', { name: 'Timer' }).getByRole('button', { name: 'Off' }).tap();
        await panel.getByRole('button', { name: 'Done' }).tap();
      }
      if (on) await expect(page.locator('.play-clock')).toBeVisible();
      else await expect(page.locator('.play-clock')).toHaveCount(0);

      for (const viewport of [
        ...[320, 325, 330, 335, 340, 345, 350, 355, 360, 361, 362, 365, 369, 370, 374, 375, 380, 385, 390].map((width) => ({ width, height: 667 })),
        { width: 320, height: 568 }, { width: 568, height: 320 }, { width: 568, height: 240 }, { width: 1280, height: 900 }
      ]) {
        await page.setViewportSize(viewport);
        // CSS changes immediately, but the phone menu is rendered by React
        // after the media-query change event. Wait for the intended chrome,
        // not a stale menu from the preceding viewport, before measuring.
        const menuButton = page.locator('.play-menu-btn');
        if (viewport.width <= 640) await expect(menuButton).toBeVisible();
        else await expect(menuButton).toHaveCount(0);
        const metrics = await page.evaluate(() => {
          const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
          const heading = document.querySelector<HTMLElement>('.play-back h2')!;
          const range = document.createRange();
          range.selectNodeContents(heading);
          const title = range.getBoundingClientRect();
          const count = box('.play-count');
          const clock = document.querySelector('.play-clock')?.getBoundingClientRect();
          const gear = box('.play-side > button');
          const menu = document.querySelector('.play-menu-btn')?.getBoundingClientRect();
          const back = box('.play-back');
          const hit = (selector: string) => {
            const element = document.querySelector(selector)!;
            const rect = element.getBoundingClientRect();
            return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
          };
          return {
            titleRight: title.right, titleTop: title.top, titleBottom: title.bottom,
            backTop: back.top, backBottom: back.bottom, countLeft: count.left,
            countRight: count.right, clockLeft: clock?.left, clockRight: clock?.right,
            gearLeft: gear.left, gearRight: gear.right, menuLeft: menu?.left,
            pageWidth: document.documentElement.scrollWidth, viewportWidth: innerWidth,
            backHit: hit('.play-back button'), gearHit: hit('.play-side > button'),
            menuHit: menu ? hit('.play-menu-btn') : true
          };
        });
        const label = mode + ' ' + viewport.width + 'x' + viewport.height + ' timer ' + on;
        expect.soft(metrics.titleRight, label + ' title/count overlap').toBeLessThanOrEqual(metrics.countLeft + 1);
        expect.soft(metrics.titleTop, label + ' title top').toBeGreaterThanOrEqual(metrics.backTop);
        expect.soft(metrics.titleBottom, label + ' title bottom').toBeLessThanOrEqual(metrics.backBottom + 1);
        if (on) {
          expect.soft(metrics.countRight, label + ' count/clock overlap').toBeLessThanOrEqual(metrics.clockLeft! + 1);
          expect.soft(metrics.clockRight, label + ' clock/settings overlap').toBeLessThanOrEqual(metrics.gearLeft + 1);
        } else {
          expect.soft(metrics.countRight, label + ' count/settings overlap').toBeLessThanOrEqual(metrics.gearLeft + 1);
        }
        if (viewport.width <= 640) expect.soft(metrics.gearRight, label + ' settings/menu overlap').toBeLessThanOrEqual(metrics.menuLeft! + 1);
        expect.soft(metrics.viewportWidth, label + ' viewport width').toBe(viewport.width);
        expect.soft(metrics.pageWidth, label + ' horizontal overflow').toBeLessThanOrEqual(metrics.viewportWidth + 1);
        expect.soft(metrics.backHit, label + ' back hit target').toBe(true);
        expect.soft(metrics.gearHit, label + ' settings hit target').toBe(true);
        if (viewport.width <= 640) expect.soft(metrics.menuHit, label + ' menu hit target').toBe(true);
        if ([320, 369, 375, 568, 1280].includes(viewport.width)) {
          await page.locator('.play-bar').getByRole('button', { name: 'Settings', exact: true }).tap();
          await expect(panel).toBeVisible();
          await panel.getByRole('button', { name: 'Done' }).tap();
        }
      }
    }
  }
});
