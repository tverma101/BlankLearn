import { expect, test } from '@playwright/test';
import { connectMock, expectNoHorizontalScroll } from './helpers';

test.use({ isMobile: true, hasTouch: true, deviceScaleFactor: 1, viewport: { width: 390, height: 844 } });

for (const size of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 430, height: 932 }]) {
  test(`mobile Activity touch and scroll containment at ${size.width}px`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.addInitScript(() => {
      if (sessionStorage.getItem('activity-seeded')) return;
      sessionStorage.setItem('activity-seeded', '1');
      const start = Date.now() - 500_000;
      const messages = Array.from({ length: 12 }, (_, i) => [
        { role: 'user', content: `Question ${i}`, at: start + 2 * i },
        { role: 'assistant', content: ('A paragraph about biology. '.repeat(12) + '\n\n').repeat(3), at: start + 2 * i + 1 }
      ]).flat();
      const actions = Array.from({ length: 18 }, (_, i) => ({
        id: `tool-${i}`, tool: 'list_sets', summary: `Step ${i + 1}`,
        write: false, state: 'done', detail: 'Inspected course materials without writing. '.repeat(4), ms: 100
      }));
      localStorage.setItem('blanklearn:chat:v2', JSON.stringify([{ id: 'stresschat01', title: 'Long stress transcript', createdAt: start, updatedAt: start + 100,
        messages: [...messages, { role: 'user', content: 'Show all steps', at: start + 100 },
          { role: 'assistant', content: 'Done.', at: start + 101, actions, thinking: { text: 'Reasoning. '.repeat(60), ms: 1000 }, workMs: 4000 }]
      }]));
    });
    await connectMock(page, 'mock-chatux');
    await page.goto('/#/ask');
    const toggle = page.getByRole('button', { name: /^Worked for/ }).last();
    await expect(toggle).toBeVisible();
    const sheet = page.getByRole('dialog', { name: 'Activity' });
    const close = sheet.getByRole('button', { name: 'Close activity' });
    for (let i = 0; i < 3; i++) {
      await toggle.tap();
      await expect(sheet).toBeVisible();
      await expect(close).toBeInViewport();
      await expectNoHorizontalScroll(page, 'Activity open');
      await close.tap();
      await expect(sheet).toHaveCount(0);
      await expect(toggle).toBeFocused();
    }
    await toggle.tap();
    await sheet.getByRole('button', { name: 'Thought', exact: true }).tap();
    const body = sheet.locator('.worklog-body');
    await expect.poll(() => body.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(100);
    const log = page.locator('.as-log');
    const previous = await log.evaluate(el => el.scrollTop);
    const box = await body.boundingBox();
    if (!box) throw new Error('Activity scroll area has no bounds');
    const x = box.x + box.width / 2;
    const y = box.y + box.height * 0.8;
    const distance = box.height * 0.6;
    const session = await page.context().newCDPSession(page);
    for (let i = 0; i < 8; i++) {
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (let n = 1; n <= 8; n++) {
        await session.send('Input.dispatchTouchEvent', {
          type: 'touchMove', touchPoints: [{ x, y: y - distance * n / 8 }]
        });
      }
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    await expect.poll(() => body.evaluate(el => el.scrollTop)).toBeGreaterThan(100);
    await expect(close).toBeInViewport();
    expect(await log.evaluate(el => el.scrollTop)).toBe(previous);
    await expectNoHorizontalScroll(page, 'Activity after swipes');
    await close.tap();
    await expect(sheet).toHaveCount(0);
    await toggle.tap();
    await page.setViewportSize({ width: size.width, height: 380 });
    await expect(close).toBeInViewport();
    await close.tap();
    await expect(page.getByLabel('Message')).toBeInViewport();
    await expectNoHorizontalScroll(page, 'short viewport composer');
  });
}
