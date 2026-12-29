import { test, expect } from '@playwright/test';
import { connectMock } from './helpers';

for (const size of [{width:320,height:568},{width:568,height:320},{width:1024,height:800}]) {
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

test('desktop pointer rename stays under the pointer after switching to an older conversation', async ({page}) => {
  await page.setViewportSize({width:1024,height:800});
  await page.addInitScript(() => {
    if (sessionStorage.getItem('two-history-seeded')) return;
    sessionStorage.setItem('two-history-seeded','1');
    const now=Date.now();
    localStorage.setItem('blanklearn:chat:v2',JSON.stringify([
      {id:'focusnew', title:'Newer rivers',createdAt:now,updatedAt:now,messages:[{role:'user',content:'Rivers',at:now}]},
      {id:'focusold', title:'Older cells',createdAt:now-1000,updatedAt:now-1000,messages:[{role:'user',content:'Cells',at:now-1000}]}
    ]));
  });
  await connectMock(page,'mock-chatux');
  await page.goto('/#/ask');
  const history=page.getByRole('button',{name:'History',exact:true});
  await history.click();
  await page.getByRole('button',{name:/Older cells \d/}).click();
  await history.click();
  const row=page.locator('.as-history-open[aria-current="true"]');
  await expect(row).toContainText('Older cells');
  await expect(row).toBeFocused();

  const rename=page.getByRole('button',{name:'Rename Older cells'});
  await expect(rename).toBeVisible();
  // Wait for the opening transition like a learner who sees the settled drawer.
  await expect.poll(()=>rename.evaluate(el=>['none','matrix(1, 0, 0, 1, 0, 0)'].includes(getComputedStyle(el.closest('.as-page-side')!).transform))).toBe(true);
  const box=await rename.boundingBox();
  if(!box) throw new Error('Rename button has no bounds');
  const x=box.x+box.width/2,y=box.y+box.height/2;
  await page.mouse.move(x,y);
  await page.mouse.down();
  // Losing focus elsewhere must not remove a row's actions and move the
  // Rename button between pointer-down and pointer-up.
  expect(await rename.evaluate((el,{x,y})=>el.contains(document.elementFromPoint(x,y)),{x,y})).toBe(true);
  await page.mouse.up();
  await page.getByLabel('Conversation name').fill('Saved older cells');
  await page.getByLabel('Conversation name').press('Enter');
  await expect(page.getByRole('button',{name:/Saved older cells \d/})).toBeVisible();

  await page.getByRole('button',{name:/Newer rivers \d/}).hover();
  await page.getByRole('button',{name:'Delete Newer rivers'}).click();
  await page.getByRole('button',{name:'Confirm delete Newer rivers'}).click();
  await expect(page.getByRole('button',{name:/Newer rivers \d/})).toHaveCount(0);
  await page.reload();
  await history.click();
  await expect(page.getByRole('button',{name:/Saved older cells \d/})).toBeVisible();
  await expect(page.getByRole('button',{name:/Newer rivers \d/})).toHaveCount(0);
});

test('a wide screen keeps the conversations beside the chat', async ({page}) => {
  await page.setViewportSize({width:1280,height:800});
  await page.addInitScript(() => {
    const now=Date.now();
    localStorage.setItem('blanklearn:chat:v2',JSON.stringify(['Newer rivers','Older cells'].map((title,i)=>({
      id:`sidechat${i}`, title,createdAt:now-i,updatedAt:now-i,messages:[{role:'user',content:`About ${title}`,at:now-i}]
    }))));
  });
  await connectMock(page,'mock-chatux');
  await page.goto('/#/ask');
  const side=page.getByRole('region',{name:'Conversations'});
  const older=side.getByRole('button',{name:/^Older cells \d/});
  await expect(older).toBeVisible();
  await expect(page.getByRole('button',{name:'History',exact:true})).toHaveCount(0);
  await older.click();
  await expect(page.getByText('About Older cells')).toBeVisible();
  await expect(older).toHaveAttribute('aria-current','true');
  await expect(side).toBeVisible();
  // Each chat's actions are in its own menu, and a delete asks first.
  await side.getByRole('button',{name:'More for Newer rivers'}).click();
  await page.getByRole('menuitem',{name:'Delete'}).click();
  await side.getByRole('button',{name:'Confirm delete Newer rivers'}).click();
  await expect(side.getByRole('button',{name:/^Newer rivers \d/})).toHaveCount(0);
  // Narrower than that, the list goes back behind History.
  await page.setViewportSize({width:1000,height:800});
  await expect(older).toBeHidden();
  await page.getByRole('button',{name:'History',exact:true}).click();
  await expect(older).toBeVisible();
});
