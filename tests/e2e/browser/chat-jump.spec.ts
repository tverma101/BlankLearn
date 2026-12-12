import { expect, test } from '@playwright/test';
import { connectMock } from './helpers';

test('the strip beside a long chat jumps back to any message', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // Before the app's first load, which moves saved work into IndexedDB.
  await page.addInitScript(() => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    const start = Date.now() - 600_000;
    const messages = Array.from({ length: 120 }, (_, i) => [
      { role: 'user', content: `Question number ${i + 1}`, at: start + i * 2 },
      // Uneven replies, so the heights guessed for rows not drawn yet are wrong.
      { role: 'assistant', content: Array.from({ length: 1 + ((i * 5) % 11) }, (_, k) => `Part ${k}. Each organelle has a job.`).join('\n\n'), at: start + i * 2 + 1 }
    ]).flat();
    localStorage.setItem('blanklearn:chat:v2', JSON.stringify([{ id: 'chatjump01', title: 'Long chat', createdAt: start, updatedAt: start + 200, messages }]));
  });
  await connectMock(page, 'mock-chatux');
  await page.goto('/#/ask');

  const lines = page.getByRole('navigation', { name: 'Jump back in this chat' }).getByRole('button');
  await expect(lines).toHaveCount(120);
  for (const n of [1, 61, 6, 106, 3]) {
    await lines.nth(n - 1).click();
    await expect(lines.nth(n - 1)).toHaveAttribute('aria-current', 'location');
    const row = page.locator('.is-user-row').filter({ hasText: new RegExp(`Question number ${n}$`) });
    await expect
      .poll(() => row.evaluate((el) => Math.round(el.getBoundingClientRect().top - el.closest('.as-log')!.getBoundingClientRect().top)))
      .toBe(16);
  }
  // More lines than fit: the strip scrolls to keep your place in view.
  await expect(lines.nth(2)).toBeInViewport();
  await expect(lines.nth(119)).not.toBeInViewport();
  await lines.nth(2).hover();
  await expect(page.locator('.msg-jump-card')).toContainText('Question number 3');
});
