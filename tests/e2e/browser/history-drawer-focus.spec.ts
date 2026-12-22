import { test, expect } from '@playwright/test';
import { connectMock } from './helpers';

for (const size of [{width:320,height:568},{width:568,height:320},{width:1280,height:800}]) {
  test.describe(`history focus at ${size.width}x${size.height}`, () => {
    test.use({ viewport:size, isMobile:size.width<900, hasTouch:size.width<900 });
    for (const count of [1,7]) {
      test(`keeps focus within the visible controls of a ${count}-conversation drawer`, async ({page}) => {
        await page.addInitScript((count) => {
          if (sessionStorage.getItem('history-seeded')) return;
          sessionStorage.setItem('history-seeded','1');
          const now=Date.now();
          localStorage.setItem('blanklearn:chat:v2', JSON.stringify(Array.from({length:count},(_,i)=>({
            id:`focuschat${i}`, title:`Conversation ${i}`,createdAt:now-i,updatedAt:now-i,messages:[{role:'user',content:'Study biology',at:now-i}]
          }))));
        },count);
        await connectMock(page,'mock-chatux');
        await page.goto('/#/ask');
        const history=page.getByRole('button',{name:'History',exact:true});
        const drawer=page.getByRole('region',{name:'Conversations'});
        if(size.width<900) await history.tap(); else await history.click();
        await expect(drawer).toBeVisible();
        const first=count<6 ? drawer.locator('.as-history-open').first() : drawer.getByRole('searchbox',{name:'Search conversations'});
        if(count<6) await expect(drawer.getByRole('searchbox')).toHaveCount(0);
        await expect(first).toBeFocused();
        // Shift-Tab wraps to the last rendered control, rather than behind the scrim.
        await page.keyboard.press('Shift+Tab');
        await expect.poll(()=>page.evaluate(()=>Boolean(document.activeElement?.closest('.as-page-side')))).toBe(true);
        await expect(first).not.toBeFocused();
        // Desktop hover/focus can reveal additional row actions after the
        // wrap. Advance through those too, without entering the covered chat.
        for (let n=0; n<5; n++) {
          await page.keyboard.press('Tab');
          await expect.poll(()=>page.evaluate(()=>Boolean(document.activeElement?.closest('.as-page-side')))).toBe(true);
          if (await first.evaluate(el=>el===document.activeElement)) break;
        }
        await expect(first).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(history).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(first).toBeFocused();
      });
    }
  });
}
