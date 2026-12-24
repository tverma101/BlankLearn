import { expect, test, type Page } from '@playwright/test';
import { connectMock, expectNoHorizontalScroll, seedLibrary } from './helpers';

// Real Chromium touch emulation, not a screenshot-only responsive-layout check.
// The production CI discovers and shards this file with the other browser specs.
test.use({ isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
const phones = [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 430, height: 932 }
];

async function swipe(page: Page, x: number, yFrom: number, yTo: number) {
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: yFrom }] });
    for (let i = 1; i <= 12; i++) {
      await session.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x, y: yFrom + (yTo - yFrom) * i / 12 }]
      });
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally {
    await session.detach();
  }
}

for (const size of phones) {
  test(`touch navigation and overlay transitions at ${size.width}×${size.height}`, async ({ page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize(size);
    await seedLibrary(page);
    await page.goto('/#/');
    const nav = page.getByRole('navigation', { name: 'Main' });
    const more = nav.getByRole('button', { name: 'More', exact: true });
    const moreSheet = page.getByRole('dialog', { name: 'More', exact: true });
    const search = page.getByRole('button', { name: 'Search', exact: true });
    const palette = page.getByRole('combobox', { name: 'Go to a screen, set or action' });

    // Three tap cycles across real routes, without forced clicks or sleeps.
    for (let pass = 0; pass < 3; pass++) {
      for (const [name, route] of [
        ['Notes', /#\/notes$/], ['Study', /#\/study$/], ['Home', /#\/$/]
      ] as const) {
        const tab = nav.getByRole('button', { name, exact: true });
        await tab.tap();
        await expect(page).toHaveURL(route);
        await expect(tab).toHaveAttribute('aria-current', 'page');
        await expectNoHorizontalScroll(page, name);
      }
      await more.tap();
      await expect(moreSheet).toBeVisible();
      await expect(moreSheet.getByRole('button', { name: 'Progress' })).toBeFocused();
      await moreSheet.getByRole('button', { name: 'Close', exact: true }).tap();
      await expect(moreSheet).toHaveCount(0);
      await expect(more).toBeFocused();

      // The floating Search is outside the More panel; opening it must retire
      // the previous modal rather than leaving two dialogs and focus traps.
      await more.tap();
      await expect(moreSheet).toBeVisible();
      await search.tap();
      await expect(moreSheet).toHaveCount(0);
      await expect(palette).toBeFocused();
      await palette.fill('Notes');
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/#\/notes$/);
    }
    await page.goBack();
    await expect(page).toHaveURL(/#\/$/);
    await page.goForward();
    await expect(page).toHaveURL(/#\/notes$/);

    // The portrait-to-landscape breakpoint must not strand a phone modal.
    await more.tap();
    await expect(moreSheet).toBeVisible();
    await page.setViewportSize({ width: Math.max(660, size.height), height: size.width });
    await expect(moreSheet).toHaveCount(0);
    await expectNoHorizontalScroll(page, 'landscape navigation');
    await page.setViewportSize(size);
    await expect(nav.getByRole('button', { name: 'More', exact: true })).toBeVisible();
    await nav.getByRole('button', { name: 'Ask AI', exact: true }).tap();
    await expect(page).toHaveURL(/#\/ask$/);
    const menu = page.getByRole('button', { name: 'Menu', exact: true });
    await expect(menu).toBeVisible();
    const drawer = page.getByRole('dialog', { name: 'Menu', exact: true });
    await menu.tap();
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole('button', { name: 'Search' })).toBeFocused();
    await drawer.getByRole('button', { name: 'Search' }).tap();
    await expect(drawer).toHaveCount(0);
    await expect(palette).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(palette).toBeHidden();
    await menu.tap();
    await drawer.getByRole('button', { name: 'Notes', exact: true }).tap();
    await expect(page).toHaveURL(/#\/notes$/);
    await expect(drawer).toHaveCount(0);
    await expectNoHorizontalScroll(page, 'drawer navigation');
  });
}

test('long mobile chat survives touch swipes and repeated menu and composer transitions', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    if (sessionStorage.getItem('touch-stress-seeded')) return;
    sessionStorage.setItem('touch-stress-seeded', '1');
    const start = Date.now() - 600_000;
    const messages = Array.from({ length: 32 }, (_, i) => [
      { role: 'user', content: `Stress question ${i + 1}`, at: start + i * 2 },
      { role: 'assistant', content: Array.from({ length: 5 }, (_, j) => `Paragraph ${j + 1}: every organelle has a purpose.`).join('\n\n'), at: start + i * 2 + 1 }
    ]).flat();
    localStorage.setItem('blanklearn:chat:v2', JSON.stringify([{ id: 'touchstress01', title: 'Touch stress chat', createdAt: start, updatedAt: start + 300, messages }]));
  });
  await connectMock(page, 'mock-tool');
  await page.goto('/#/ask');
  const log = page.locator('.as-log');
  const input = page.getByRole('textbox', { name: 'Message' });
  const menu = page.getByRole('button', { name: 'Menu', exact: true });
  const drawer = page.getByRole('dialog', { name: 'Menu', exact: true });
  await expect(log).toBeVisible();
  await expect(input).toBeVisible();
  await expect.poll(() => log.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(400);
  // Establish middle position deterministically, then exercise actual touch scrolling.
  await log.evaluate(el => { el.scrollTop = Math.floor((el.scrollHeight - el.clientHeight) / 2); });
  // A jump mounts new virtual rows. Their measured heights adjust scrollTop to
  // retain the visible anchor; compare only after those offsets have settled.
  const settledTop = () => log.evaluate(async el => {
    let previous = el.scrollTop;
    let stable = 0;
    for (let frame = 0; frame < 120; frame++) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      const current = el.scrollTop;
      stable = Math.abs(current - previous) <= 1 ? stable + 1 : 0;
      previous = current;
      if (stable >= 8) return current;
    }
    throw new Error('Chat scroll position did not settle');
  });
  const before = await settledTop();
  const box = (await log.boundingBox())!;
  await swipe(page, box.x + box.width / 2, box.y + box.height * .75, box.y + box.height * .25);
  await expect.poll(() => log.evaluate(el => el.scrollTop)).toBeGreaterThan(before);
  const lower = await settledTop();
  await swipe(page, box.x + box.width / 2, box.y + box.height * .25, box.y + box.height * .75);
  await expect.poll(() => log.evaluate(el => el.scrollTop)).toBeLessThan(lower);

  await input.tap();
  await input.fill('Draft stays during overlay transitions');
  for (let i = 0; i < 3; i++) {
    await menu.tap();
    await expect(drawer).toBeVisible();
    await drawer.getByRole('button', { name: 'Close', exact: true }).tap();
    await expect(drawer).toHaveCount(0);
    await expect(menu).toBeFocused();
    await expect(input).toHaveValue('Draft stays during overlay transitions');
    await expect(input).toBeInViewport();
  }
  await expectNoHorizontalScroll(page, 'long mobile chat');
  await input.fill('What sets do I have?');
  await page.getByRole('button', { name: 'Send', exact: true }).tap();
  await page.getByRole('group', { name: /Needs your OK: Look at your sets/ }).getByRole('button', { name: 'Share this result' }).tap();
  await page.getByRole('group', { name: /Needs your OK: Read a set/ }).getByRole('button', { name: 'Share this result' }).tap();
  const activityButton = page.getByRole('button', { name: /^(Worked|Thought)/ }).last();
  await expect(activityButton).toBeVisible();
  for (let i = 0; i < 3; i++) {
    await activityButton.tap();
    const sheet = page.getByRole('dialog', { name: 'Activity' });
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: 'Close activity' }).tap();
    await expect(sheet).toHaveCount(0);
    await expect(input).toBeVisible();
  }
  await expectNoHorizontalScroll(page, 'activity overlay');
});

test('the short landscape phone drawer scrolls to its lower actions without losing the route', async ({ page }) => {
  await page.setViewportSize({ width: 568, height: 320 });
  await page.goto('/#/ask');
  const menu = page.getByRole('button', { name: 'Menu', exact: true });
  const drawer = page.getByRole('dialog', { name: 'Menu', exact: true });
  await menu.tap();
  await expect(drawer).toBeVisible();
  await expect.poll(() => drawer.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(40);
  const box = (await drawer.boundingBox())!;
  await swipe(page, box.x + box.width * .5, box.y + box.height * .8, box.y + box.height * .25);
  await expect.poll(() => drawer.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await expect(page).toHaveURL(/#\/ask$/);
  const settings = drawer.getByRole('button', { name: 'Settings', exact: true });
  await settings.tap();
  await expect(page).toHaveURL(/#\/settings$/);
  await expect(drawer).toHaveCount(0);
  await expectNoHorizontalScroll(page, 'short landscape settings');
});
