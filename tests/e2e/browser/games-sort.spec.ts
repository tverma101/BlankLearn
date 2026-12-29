import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectNoHorizontalScroll, studyThese } from './helpers';
import { seedGamesLibrary, startRound } from './games-helpers';

/** The sample's groups, as its notes have them (sample.ts). */
const GROUPS: Record<string, readonly string[]> = {
  Molecules: ['ATP', 'NADH', 'Oxygen'],
  'Stages of respiration': ['Glycolysis', 'Pyruvate oxidation', 'Krebs cycle', 'Oxidative phosphorylation'],
  'Parts of the cell': ['Electron transport chain', 'Mitochondria'],
  'Kinds of metabolism': ['Fermentation', 'Catabolism', 'Anabolism']
};
const groupOf = (term: string) => Object.keys(GROUPS).find((title) => GROUPS[title]!.includes(term))!;
const terms = (page: Page) => page.getByRole('group', { name: 'Terms to sort' }).getByRole('button');
const group = (page: Page, title: string) => page.locator('.sort-group', { has: page.getByRole('heading', { name: title }) });
const middle = async (target: Locator) => {
  const box = (await target.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

async function open(page: Page) {
  await page.goto('/#/set/sample000/sort');
  // Opened by its address, the start picture still has its styles.
  await expect(page.locator('.start-art .mp-mid').first()).toHaveCSS('text-anchor', 'middle');
  await startRound(page, 'Sort');
  await expect(terms(page).first()).toBeVisible();
}

test('Sort: every term put under its heading finishes the round and keeps the best score', async ({ page }) => {
  await seedGamesLibrary(page);
  await open(page);
  const finish = page.getByRole('button', { name: 'Finish' });
  while (!(await finish.isVisible())) {
    const next = page.getByRole('button', { name: 'Next', exact: true });
    if (await next.isVisible()) {
      await next.click();
      continue;
    }
    const term = (await page.locator('.sort-term[aria-pressed="true"]').textContent())!;
    await group(page, groupOf(term)).getByRole('button').click();
    await expect(group(page, groupOf(term)).getByRole('listitem').filter({ hasText: term })).toBeVisible();
  }
  await finish.click();
  await expect(page.getByText('New best score.')).toBeVisible();
  await expect(page.getByText('12 of 12 right first time')).toBeVisible();
  await page.getByRole('button', { name: 'Play again' }).click();
  await expect(terms(page).first()).toBeVisible();
});

test('Sort: a term is dragged into its group, and dropping it elsewhere puts it back', async ({ page }) => {
  await open(page);
  const term = (await terms(page).first().textContent())!;
  const tile = terms(page).filter({ hasText: term });
  const count = await terms(page).count();
  const drag = async (to: { x: number; y: number }) => {
    const from = await middle(tile);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 20, from.y - 20);
    await page.mouse.move(to.x, to.y);
    await page.mouse.up();
  };
  await drag({ x: 300, y: 20 });
  await expect(terms(page)).toHaveCount(count);
  await drag(await middle(group(page, groupOf(term))));
  await expect(terms(page)).toHaveCount(count - 1);
  const placed = group(page, groupOf(term)).getByRole('listitem');
  await expect(placed).toHaveText([term]);
  // The box takes a press on a term it already holds too: the next one goes in, or it is a wrong try.
  const on = await middle(placed);
  await page.mouse.click(on.x, on.y);
  await expect.poll(async () => (await terms(page).count()) === count - 2 || (await page.getByText(/Try again\./).isVisible())).toBe(true);
});

test('Sort: the number keys still work after a click on the wrong group', async ({ page }) => {
  await open(page);
  const term = (await page.locator('.sort-term[aria-pressed="true"]').textContent())!;
  const titles = await page.locator('.sort-group h3 > span').allTextContents();
  await group(page, titles.find((title) => title !== groupOf(term))!).getByRole('button').click();
  await expect(page.getByText(/Try again\./)).toBeVisible();
  await page.keyboard.press(String(titles.indexOf(groupOf(term)) + 1));
  await expect(group(page, groupOf(term)).getByRole('listitem')).toHaveText([term]);
});

test('Sort: notes without groups say what they need, and a set of loose cards can be given topics', async ({ page }) => {
  await seedGamesLibrary(page);
  await page.goto('/#/study');
  const games = page.getByRole('main').getByRole('navigation', { name: 'Games' });
  const tile = games.getByRole('button', { name: /^Sort\b/ });
  await studyThese(page, /^Botany note/);
  await expect(games.getByRole('button', { name: /^Sort: Sort needs notes with 2 topic headings/ })).toBeDisabled();

  await page.goto('/#/set/setbig0001/sort');
  const save = page.getByRole('button', { name: 'Save topics' });
  await expect(save).toBeDisabled();
  // No AI is connected, and none is needed.
  await expect(page.getByRole('button', { name: 'Fill in with AI' })).toHaveCount(0);
  const topics = page.getByPlaceholder('Topic');
  const count = await topics.count();
  for (let i = 0; i < count; i += 1) await topics.nth(i).fill(i % 2 ? 'Second half' : 'First half');
  await save.click();
  await startRound(page, 'Sort');
  await expect(group(page, 'First half')).toBeVisible();
  await expect(group(page, 'Second half')).toBeVisible();

  // Kept with the set, and offered on the Study page.
  await page.reload();
  await expect(page.getByRole('button', { name: 'Ready', exact: true })).toBeVisible();
  await page.goto('/#/study');
  await expect(tile).toBeEnabled();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true });

  test('Sort takes the first tap after a touch drag, and keeps the terms in reach', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Uses Chromium touch events via CDP');
    await open(page);
    await expectNoHorizontalScroll(page, 'Sort on a phone');
    const count = await terms(page).count();
    const term = (await terms(page).first().textContent())!;
    const from = await middle(terms(page).first());
    const to = await middle(group(page, groupOf(term)).getByRole('heading'));
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [to] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(terms(page)).toHaveCount(count - 1);
    // One tap, straight after: the term already picked goes into its group.
    const next = (await page.locator('.sort-term[aria-pressed="true"]').textContent())!;
    await group(page, groupOf(next)).getByRole('button').tap({ position: { x: 20, y: 20 } });
    await expect(terms(page)).toHaveCount(count - 2);
    const tray = (await page.locator('.sort-tray').boundingBox())!;
    expect(tray.y + tray.height).toBeLessThanOrEqual(664);
  });
});
