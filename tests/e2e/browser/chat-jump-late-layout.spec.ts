import { expect, test } from '@playwright/test';
import { connectMock } from './helpers';

test('a jump stays aligned after late row measurements, but releases when the learner scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('seeded')) {
      sessionStorage.setItem('seeded', '1');
      const start = Date.now() - 600_000;
      const messages = Array.from({ length: 120 }, (_, i) => [
        { role: 'user', content: `Question number ${i + 1}`, at: start + i * 2 },
        { role: 'assistant', content: Array.from({ length: 1 + ((i * 5) % 11) }, (_, k) => `Part ${k}. Each organelle has a job.`).join('\n\n'), at: start + i * 2 + 1 }
      ]).flat();
      localStorage.setItem('blanklearn:chat:v2', JSON.stringify([{ id: 'chatjump01', title: 'Long chat', createdAt: start, updatedAt: start + 200, messages }]));
    }
    // Use the browser's real row measurements, but deliver them after the
    // initial jump has had time to settle. This reproduces the hosted race
    // without stubbing the scroll position, row heights or the product logic.
    const late = { armed: false, pending: 0, delivered: 0, last: 0 };
    (window as Window & { __lateJumpRows?: typeof late }).__lateJumpRows = late;
    const Native = ResizeObserver;
    window.ResizeObserver = class extends Native {
      constructor(callback: ResizeObserverCallback) {
        super((entries, observer) => {
          if (!late.armed || !entries.some((entry) => (entry.target as HTMLElement).dataset.rowkey)) {
            callback(entries, observer);
            return;
          }
          late.pending += 1;
          setTimeout(() => {
            try {
              callback(entries, observer);
            } finally {
              late.pending -= 1;
              late.delivered += 1;
              late.last = performance.now();
            }
          }, 240);
        });
      }
    };
  });
  await connectMock(page, 'mock-chatux');
  await page.goto('/#/ask');
  const lines = page.getByRole('navigation', { name: 'Jump back in this chat' }).getByRole('button');
  await expect(lines).toHaveCount(120);
  const row = (n: number) => page.locator('.is-user-row').filter({ hasText: new RegExp(`Question number ${n}$`) });
  const position = (n: number) => row(n).evaluate((el) => Math.round(el.getBoundingClientRect().top - el.closest('.as-log')!.getBoundingClientRect().top));
  for (const n of [1, 61, 6]) {
    await lines.nth(n - 1).click();
    await expect.poll(() => position(n)).toBe(16);
  }
  const quiet = (after: number) => page.waitForFunction((after) => {
    const late = (window as Window & { __lateJumpRows?: { pending: number; delivered: number; last: number } }).__lateJumpRows;
    return late && late.delivered > after && late.pending === 0 && performance.now() - late.last >= 300;
  }, after);
  await page.evaluate(() => { (window as Window & { __lateJumpRows?: { armed: boolean } }).__lateJumpRows!.armed = true; });
  await lines.nth(105).click();
  // Do not declare success until real delayed measurements have arrived.
  await quiet(0);
  await expect.poll(() => position(106)).toBe(16);
  await expect(lines.nth(105)).toHaveAttribute('aria-current', 'location');

  const log = page.locator('.as-log');
  const top = await log.evaluate((el) => el.scrollTop);
  await log.hover();
  await page.mouse.wheel(0, 500);
  await expect.poll(() => log.evaluate((el) => el.scrollTop)).toBeGreaterThan(top + 100);
  // The wheel is intentional user input; it must not be snapped back to the
  // old jump target by a later real row measurement.
  const before = await page.evaluate(() => (window as Window & { __lateJumpRows?: { delivered: number } }).__lateJumpRows!.delivered);
  await page.locator('.chat-win-row').first().evaluate((el) => { (el as HTMLElement).style.paddingBottom = '84px'; });
  await quiet(before);
  await expect.poll(() => log.evaluate((el) => el.scrollTop)).toBeGreaterThan(top + 100);

  await lines.nth(2).click();
  await expect.poll(() => position(3)).toBe(16);
  await expect(lines.nth(2)).toHaveAttribute('aria-current', 'location');
});

test('short unwindowed chats still jump between real rows', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    const start = Date.now() - 600_000;
    const messages = Array.from({ length: 6 }, (_, i) => [
      { role: 'user', content: `Short question ${i + 1}`, at: start + i * 2 },
      { role: 'assistant', content: Array.from({ length: 12 }, (_, k) => `Part ${k}. A full explanation with enough detail.`).join('\n\n'), at: start + i * 2 + 1 }
    ]).flat();
    localStorage.setItem('blanklearn:chat:v2', JSON.stringify([{ id: 'chatshort1', title: 'Short chat', createdAt: start, updatedAt: start + 100, messages }]));
  });
  await connectMock(page, 'mock-chatux');
  await page.goto('/#/ask');
  const lines = page.getByRole('navigation', { name: 'Jump back in this chat' }).getByRole('button');
  await expect(lines).toHaveCount(6);
  await expect(page.getByText(/Showing nearby messages/)).toHaveCount(0);
  for (const n of [1, 3, 2]) {
    await lines.nth(n - 1).click();
    const row = page.locator('.is-user-row').filter({ hasText: new RegExp(`Short question ${n}$`) });
    await expect.poll(() => row.evaluate((el) => Math.round(el.getBoundingClientRect().top - el.closest('.as-log')!.getBoundingClientRect().top))).toBe(16);
    await expect(lines.nth(n - 1)).toHaveAttribute('aria-current', 'location');
  }
});
