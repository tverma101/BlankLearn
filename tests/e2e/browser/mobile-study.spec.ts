import { expect, test } from '@playwright/test';
import { expectNoHorizontalScroll } from './helpers';

test('a wide crossword scrolls inside its board on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.addInitScript(() => { Math.random = () => 0.25; });
  await page.goto('/');
  await page.getByRole('button', { name: 'Try the sample' }).click();
  await page.getByRole('button', { name: /^Crossword/ }).click();
  await page.getByRole('button', { name: 'Ready' }).click();
  const grid = page.getByRole('group', { name: 'Crossword grid' });
  await expect(grid).toBeVisible();

  const boardScroll = await grid.evaluate((board) => {
    const wrapper = board.parentElement!;
    return wrapper.scrollWidth - wrapper.clientWidth;
  });
  expect(boardScroll).toBeGreaterThan(0);
  await expectNoHorizontalScroll(page, 'Crossword');
});
