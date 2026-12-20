import { expect, test } from '@playwright/test';
import { BIG_SET_ID, seedGamesLibrary } from './games-helpers';
test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

for (const scenario of ['outside same', 'outside other', 'success', 'cancel'] as const) {
  test(`Assemble accepts the first tap after touch drag: ${scenario}`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Uses Chromium touch events via CDP');
    await seedGamesLibrary(page);
    await page.goto('/#/set/'+BIG_SET_ID+'/assemble');
    await page.getByRole('button',{name:'Start round'}).tap();
    const bench=page.locator('.assemble-bench .assemble-tile');
    const rail=page.locator('.assemble-rail');
    const placed=rail.locator('button[data-slot]');
    // Two placed pieces must not fill the board: a full board is checked and cleared.
    await expect(bench.first()).toBeVisible();
    while ((await bench.count()) < 3) {
      await page.getByRole('button', { name: 'Show answer' }).tap();
      await page.getByRole('button', { name: 'Next' }).tap();
    }
    await bench.first().scrollIntoViewIfNeeded();
    const tile=await bench.first().boundingBox();
    const target=await rail.boundingBox();
    if(!tile||!target)throw Error('missing tile or rail');
    const id=await bench.first().getAttribute('data-uid');
    const cdp=await page.context().newCDPSession(page);
    const from={x:tile.x+tile.width/2,y:tile.y+tile.height/2};
    const to=scenario==='success'?{x:target.x+target.width/2,y:target.y+target.height/2}:{x:from.x+85,y:from.y+2};
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[from]});
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [to] });
    await cdp.send('Input.dispatchTouchEvent',{type:scenario==='cancel'?'touchCancel':'touchEnd',touchPoints:[]});
    const count=scenario==='success'?1:0;
    await expect(placed).toHaveCount(count);
    await (scenario==='outside same'?bench.locator('xpath=..').first().locator('button[data-uid="'+id+'"]'):bench.nth(scenario==='outside other'?1:0)).tap();
    await expect(placed).toHaveCount(count+1);
    await placed.first().focus();
    await page.keyboard.press('Backspace');
    await expect(placed).toHaveCount(count);
  });
}

for (const height of [844, 664]) {
  test(`Assemble keeps the pieces and buttons in view on a ${height}px phone`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height });
    await seedGamesLibrary(page);
    await page.goto('/#/set/' + BIG_SET_ID + '/assemble');
    await page.getByRole('button', { name: 'Start round' }).tap();
    const layout = () =>
      page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
        const rows = (selector: string) => new Set([...document.querySelectorAll<HTMLElement>(selector)].map((el) => el.offsetTop)).size;
        const letters = [...document.querySelectorAll('.assemble-bench .assemble-tile')].reduce((sum, el) => sum + Math.max(2, (el.textContent ?? '').length), 0);
        return { letters, railRows: rows('.assemble-rail > *'), benchRows: rows('.assemble-bench > *'), overlap: box('.assemble-actions').bottom - box('.rail-nav').top };
      });
    for (let card = 0; card < 5; card += 1) {
      const seen = await layout();
      expect(seen.overlap).toBeLessThanOrEqual(0);
      expect(seen.railRows).toBe(1);
      if (seen.letters <= 13) expect(seen.benchRows).toBe(1);
      await page.getByRole('button', { name: 'Show answer' }).tap();
      const next = page.getByRole('button', { name: 'Next' });
      await expect(next).toBeVisible();
      expect((await layout()).overlap).toBeLessThanOrEqual(0);
      await next.tap();
    }
  });
}
