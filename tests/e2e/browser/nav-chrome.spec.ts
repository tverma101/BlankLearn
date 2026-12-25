import { expect, test } from '@playwright/test';
import { expectNoHorizontalScroll, goStudy, studyTile, waitForWindowKeydown, watchWindowKeydown } from './helpers';
import { BIG_SET_ID, DECK_ID, NOTE_ID, QUIZ_ID, seedGamesLibrary, stubAudio } from './games-helpers';

test.use({ launchOptions: { args: ['--mute-audio'] } });

const PLACES: Array<[string, RegExp]> = [
  ['Home', /#\/$/],
  ['Study', /#\/study$/],
  ['Notes', /#\/notes$/],
  ['Progress', /#\/dashboard$/],
  ['Ask AI', /#\/ask$/]
];

test('every top bar item goes to its place and shows active', async ({ page }) => {
  await seedGamesLibrary(page);
  await page.goto('/#/');
  for (const [label, url] of PLACES) {
    const item = page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: label, exact: true });
    await item.click();
    await expect(page, label).toHaveURL(url);
    await expect(item, `${label} active`).toHaveAttribute('aria-current', 'page');
  }
  const gear = page.getByRole('button', { name: 'Settings menu' });
  await gear.click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  await expect(page).toHaveURL(/#\/settings$/);
  await expect(gear).toHaveAttribute('aria-current', 'page');
});

test('a game fills the window, and its set is reached through Study', async ({ page }) => {
  await seedGamesLibrary(page);
  await page.goto(`/#/set/${BIG_SET_ID}/match`);
  const rail = page.getByRole('navigation', { name: 'Main' });
  const game = await page.getByRole('region', { name: 'Match' }).boundingBox();
  await expect(rail).toBeHidden();
  expect(game!.width).toBeGreaterThan(page.viewportSize()!.width - 24);
  await page.getByRole('button', { name: 'Back to Study' }).click();
  await expect(page).toHaveURL(/#\/study$/);

  // A study mode has the window to itself too.
  await page.goto(`/#/set/${BIG_SET_ID}/flashcards`);
  await expect(page.getByRole('button', { name: 'Flip card' })).toBeVisible();
  await expect(rail).toBeHidden();
  await page.getByRole('button', { name: 'Back to Study' }).click();
  await expect(page).toHaveURL(/#\/study$/);

  await page.goto(`/#/set/${BIG_SET_ID}`);
  await expect(rail.getByRole('button', { name: 'Study', exact: true })).toHaveAttribute('aria-current', 'page');
  await page.getByRole('button', { name: 'Modes' }).click();
  await expect(page).toHaveURL(/#\/study$/);
});

test('the gear holds the theme and the focus timer, and the timer shows in the bar while it runs', async ({ page }) => {
  await seedGamesLibrary(page);
  await page.goto('/#/');
  const gear = page.getByRole('button', { name: 'Settings menu' });
  const timer = page.getByRole('group', { name: 'Focus timer' });
  await expect(timer).toHaveCount(0);
  await gear.click();
  const theme = page.getByRole('menuitem', { name: /theme$/ });
  await expect(theme).toHaveText('Dark theme');
  await theme.click();
  await expect(theme).toHaveText('Light theme');
  await page.getByRole('menuitem', { name: /^Start focus timer/ }).click();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(gear).toBeFocused();
  await expect(timer).toContainText(/2[45]:[05][0-9]/);
  await timer.getByRole('button', { name: 'Stop' }).click();
  await expect(timer).toHaveCount(0);
});

test('Search opens under its button with what was used last, and leaves out the open item', async ({ page }) => {
  await seedGamesLibrary(page, 'folder001');
  await page.goto('/#/');
  const search = page.getByRole('button', { name: 'Search', exact: true });
  await search.click();
  const palette = page.getByRole('dialog', { name: 'Go to' });
  const box = (await palette.boundingBox())!;
  const at = (await search.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(at.y + at.height - 2);
  expect(box.y).toBeLessThan(at.y + at.height + 8);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await expect(palette.getByRole('option', { name: 'Botany folder' })).toBeVisible();
  const recentSet = palette.getByRole('option', { name: /^Botany cards/ });
  await recentSet.click();
  await expect(page).toHaveURL(new RegExp(`#/set/${BIG_SET_ID}$`));
  await search.click();
  await expect(palette.getByRole('option', { name: /^Botany quiz/ })).toBeVisible();
  await expect(recentSet).toHaveCount(0);
  await palette.getByRole('option', { name: 'New note' }).click();
  await expect(page).toHaveURL(/#\/note\//);
});

test('command palette: Go-to entries, Play entries and the typed set mode', async ({ page }) => {
  await watchWindowKeydown(page);
  await seedGamesLibrary(page);
  await page.goto('/#/');
  await waitForWindowKeydown(page);
  await page.keyboard.press('Control+K');
  const box = page.getByRole('combobox', { name: 'Go to a screen, set or action' });
  await expect(box).toBeVisible();
  await box.fill('Study');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/study$/);

  await page.getByRole('button', { name: /^Search/ }).click();
  await box.fill('Play Match');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`#/set/${BIG_SET_ID}/match$`));

  await page.keyboard.press('Control+K');
  await box.fill('Botany cards crossword');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`#/set/${BIG_SET_ID}/crossword$`));

  // Escape hands focus back to whatever opened the palette.
  await page.goto('/#/study');
  const search = page.getByRole('button', { name: /^Search/ });
  await search.click();
  await box.fill('Progress');
  await page.keyboard.press('Escape');
  await expect(box).toBeHidden();
  await expect(search).toBeFocused();
});

test('command palette: "Study with" entries open study modes', async ({ page }) => {
  await watchWindowKeydown(page);
  await seedGamesLibrary(page);
  await page.goto('/#/');
  await waitForWindowKeydown(page);
  await page.keyboard.press('Control+K');
  const box = page.getByRole('combobox', { name: 'Go to a screen, set or action' });
  await box.fill('Botany cards · flashcards');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`#/set/${BIG_SET_ID}/flashcards$`));
});

test('browser back and forward walk the visited pages', async ({ page }) => {
  await seedGamesLibrary(page);
  await page.goto('/#/notes');
  await page.goto('/#/study');
  await page.goto('/#/games');
  await page.goBack();
  await expect(page).toHaveURL(/#\/study$/);
  await page.goBack();
  await expect(page).toHaveURL(/#\/notes$/);
  await page.goForward();
  await expect(page).toHaveURL(/#\/study$/);
});

test('deep links survive a reload on every main route and page titles update', async ({ page }) => {
  await seedGamesLibrary(page);
  const routes: Array<[string, string]> = [
    ['#/study', 'Study · BlankLearn'],
    // The old Games address is Study now, and the old Library one is Notes.
    ['#/games', 'Study · BlankLearn'],
    ['#/library', 'Notes · BlankLearn'],
    ['#/notes', 'Notes · BlankLearn'],
    ['#/sets', 'Sets and quizzes · BlankLearn'],
    ['#/quizzes', 'Quizzes · BlankLearn'],
    ['#/presentations', 'Presentations · BlankLearn'],
    ['#/dashboard', 'Progress · BlankLearn'],
    ['#/ask', 'Ask AI · BlankLearn'],
    [`#/set/${BIG_SET_ID}`, 'Botany cards · BlankLearn'],
    [`#/set/${BIG_SET_ID}/match`, 'Match · Botany cards · BlankLearn'],
    [`#/note/${NOTE_ID}`, 'Botany note · BlankLearn'],
    [`#/quiz/${QUIZ_ID}`, 'Botany quiz · BlankLearn'],
    [`#/deck/${DECK_ID}`, 'Plant parts · BlankLearn']
  ];
  for (const [route, title] of routes) {
    await page.goto(`/${route}`);
    await page.reload();
    await expect(page, route).toHaveTitle(title);
    await expect(page.locator('#root > *').first()).toBeVisible();
  }
});

test('the Progress tab title matches the Progress screen name', async ({ page }) => {
  await seedGamesLibrary(page);
  await page.goto('/#/dashboard');
  await expect(page).toHaveTitle('Progress · BlankLearn');
});

test('a row on Sets and quizzes opens its set, and its Study button leads to each mode', async ({ page }) => {
  await seedGamesLibrary(page);
  await page.goto('/#/sets');
  await page.getByRole('main').getByRole('button', { name: /Botany cards/ }).first().click();
  await expect(page).toHaveURL(new RegExp(`#/set/${BIG_SET_ID}$`));
  await goStudy(page);
  await studyTile(page, 'Match').click();
  await expect(page).toHaveURL(new RegExp(`#/set/${BIG_SET_ID}/match$`));
});

test('accessibility smoke: one page title, landmarks and named focus after Tab', async ({ page }) => {
  await seedGamesLibrary(page);
  const routes = ['#/', '#/study', '#/games', '#/notes', '#/sets', '#/quizzes', '#/presentations', `#/set/${BIG_SET_ID}`, `#/note/${NOTE_ID}`, `#/quiz/${QUIZ_ID}`, `#/deck/${DECK_ID}`];
  // Item pages carry their title in an editable input; every other page has one .page-title heading.
  const titleInput: Record<string, string> = {
    [`#/note/${NOTE_ID}`]: '#note-title-input',
    [`#/quiz/${QUIZ_ID}`]: '#quiz-title',
    [`#/deck/${DECK_ID}`]: '#deck-title'
  };
  for (const route of routes) {
    await page.goto(`/${route}`);
    const selector = titleInput[route] ?? '.page-title';
    await expect(page.locator(selector), `${route} one page title`).toHaveCount(1);
    // A quiz fills the window, so its way out is the arrow in its bar.
    if (route.startsWith('#/quiz/')) await expect(page.getByRole('button', { name: 'Back to Sets and quizzes' })).toBeVisible();
    else await expect(page.getByRole('navigation', { name: 'Main' }), `${route} nav landmark`).toBeVisible();
    await expect(page.getByRole('main'), `${route} main landmark`).toBeVisible();
  }
  await page.goto('/#/games');
  await page.keyboard.press('Tab');
  const focused = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return { named: false, visible: false };
    const style = getComputedStyle(el);
    const named = Boolean(el.getAttribute('aria-label')?.trim() || el.textContent?.trim() || (el as HTMLInputElement).placeholder);
    const visible = style.outlineStyle !== 'none' || style.boxShadow !== 'none';
    return { named, visible };
  });
  expect(focused.named).toBe(true);
  expect(focused.visible).toBe(true);
});

test.describe('phone chrome', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('the bottom bar, the More sheet and Ask AI\'s menu navigate', async ({ page }) => {
    await seedGamesLibrary(page);
    await page.goto('/#/');
    const bar = page.getByRole('navigation', { name: 'Main' });
    await expect(bar.getByRole('button', { name: 'Games', exact: true })).toHaveCount(0);
    await bar.getByRole('button', { name: 'Study', exact: true }).click();
    await expect(page).toHaveURL(/#\/study$/);
    await bar.getByRole('button', { name: 'Notes', exact: true }).click();
    await expect(page).toHaveURL(/#\/notes$/);
    await bar.getByRole('button', { name: 'More', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'More' });
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: 'Progress', exact: true }).click();
    await expect(page).toHaveURL(/#\/dashboard$/);

    // Ask AI gives the bottom to its box: no tabs or Search, and a menu button at the top left.
    await bar.getByRole('button', { name: 'Ask AI', exact: true }).click();
    await expect(page).toHaveURL(/#\/ask$/);
    await expect(bar).toBeHidden();
    await expect(page.getByRole('button', { name: 'Search', exact: true })).toHaveCount(0);
    const menuButton = page.getByRole('button', { name: 'Menu' });
    const at = (await menuButton.boundingBox())!;
    expect(at.y).toBeLessThan(80);
    expect(at.x).toBeLessThan(40);
    await menuButton.click();
    const drawer = page.getByRole('dialog', { name: 'Menu' });
    await expect(drawer).toBeVisible();
    await drawer.getByRole('button', { name: 'Notes', exact: true }).click();
    await expect(page).toHaveURL(/#\/notes$/);
    await expect(bar).toBeVisible();
  });

  test('a study mode hides the tabs, and its menu opens every page', async ({ page }) => {
    await seedGamesLibrary(page);
    for (const mode of ['flashcards', 'match']) {
      await page.goto(`/#/set/${BIG_SET_ID}/${mode}`);
      await expect(page.locator('.play')).toBeVisible();
      await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
      const menuButton = page.getByRole('button', { name: 'Menu', exact: true });
      const at = (await menuButton.boundingBox())!;
      expect(at.y).toBeLessThan(60);
      expect(at.x + at.width).toBeGreaterThan(340);
      await menuButton.tap();
      const menu = page.getByRole('dialog', { name: 'Menu' });
      await expect(menu).toBeVisible();
      // Two rows of tiles, so the round stays in view under it.
      expect((await menu.boundingBox())!.height).toBeLessThan(260);
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      await menuButton.tap();
      await menu.getByRole('button', { name: 'Notes', exact: true }).tap();
      await expect(page).toHaveURL(/#\/notes$/);
      await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
    }
  });

  test('tapping Search replaces More instead of stacking modal sheets', async ({ page }) => {
    await page.goto('/#/');
    const more = page.getByRole('button', { name: 'More', exact: true });
    const search = page.getByRole('button', { name: 'Search', exact: true });
    const sheet = page.getByRole('dialog', { name: 'More' });
    const palette = page.getByRole('dialog', { name: 'Go to' });
    for (let i = 0; i < 3; i += 1) {
      await more.tap();
      await expect(sheet).toBeVisible();
      await search.tap();
      await expect(palette).toBeVisible();
      await expect(sheet).toHaveCount(0);
      await expect(page.getByRole('dialog')).toHaveCount(1);
      await expect(palette.getByRole('combobox')).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
  });

  test('tapping the active tab dismisses More without leaving the route', async ({ page }) => {
    await page.goto('/#/');
    const bar = page.getByRole('navigation', { name: 'Main' });
    const more = bar.getByRole('button', { name: 'More', exact: true });
    const sheet = page.getByRole('dialog', { name: 'More' });
    for (const [name, route] of [['Home', /#\/$/], ['Study', /#\/study$/], ['Notes', /#\/notes$/]]) {
      const tab = bar.getByRole('button', { name, exact: true });
      await tab.tap();
      await expect(page).toHaveURL(route);
      await more.tap();
      await expect(sheet).toBeVisible();
      await tab.tap();
      await expect(sheet).toHaveCount(0);
      await expect(page).toHaveURL(route);
    }
  });

  test('there is no top bar and no floating New: Search opens Go to', async ({ page }) => {
    await seedGamesLibrary(page);
    await page.goto('/#/');
    // The page's own title is the first thing on screen.
    const title = page.getByRole('heading', { name: 'Home', exact: true });
    expect((await title.boundingBox())!.y).toBeLessThan(40);

    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByRole('dialog', { name: /Go to/ })).toBeVisible();
    await page.keyboard.press('Escape');

    // Each page has its own way to add; nothing floats over them.
    await expect(page.getByRole('button', { name: 'New', exact: true })).toHaveCount(0);
    await page.goto('/#/notes');
    await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeVisible();
  });

  test('primary actions stay tappable above the bottom bar', async ({ page }) => {
    const centerHits = async (button: ReturnType<typeof page.getByRole>) =>
      button.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return hit === el || Boolean(hit && el.contains(hit));
      });

    await page.goto('/#/');
    const start = page.getByRole('button', { name: 'Try the sample' });
    await expect(start).toBeVisible();
    expect(await centerHits(start)).toBe(true);
    await start.click();
    await expect(page).toHaveURL(/#\/study$/);

    await studyTile(page, 'Assemble').click();
    await page.getByRole('button', { name: 'Ready' }).click();
    const hint = page.getByRole('button', { name: 'Hint' });
    await expect(hint).toBeVisible();
    expect(await centerHits(hint)).toBe(true);
  });

  test('Match with the tiles face down is playable by tap at phone width', async ({ page }) => {
    await seedGamesLibrary(page);
    await page.goto(`/#/set/${BIG_SET_ID}/memory`);
    await page.getByRole('button', { name: 'Ready' }).click();
    const tiles = page.locator('.memory-tile');
    const ids = await tiles.evaluateAll((els) => els.map((el) => el.getAttribute('data-card-id')));
    const mate = ids.findIndex((id, i) => i > 0 && id === ids[0]);
    for (const i of [0, mate]) {
      await tiles.nth(i).scrollIntoViewIfNeeded();
      const box = await tiles.nth(i).boundingBox();
      if (!box) throw new Error('tile has no box');
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    }
    await expect(page.locator('.memory-tile.is-matched')).toHaveCount(2);
  });

  test('no page scrolls sideways at phone width', async ({ page }) => {
    await seedGamesLibrary(page);
    for (const route of ['#/', '#/study', '#/games', '#/notes', '#/sets', '#/quizzes', '#/presentations', `#/set/${BIG_SET_ID}`, `#/note/${NOTE_ID}`, `#/quiz/${QUIZ_ID}`, `#/deck/${DECK_ID}`]) {
      await page.goto(`/${route}`);
      await expectNoHorizontalScroll(page, route);
    }
  });
});

test('stubAudio keeps a fresh page silent-ready', async ({ page }) => {
  await stubAudio(page);
  await page.goto('/#/');
  await expect(page.locator('#root')).toBeVisible();
});

test('on a phone the tabs and Search are one solid bar across the bottom edge', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#/settings/data');
  // iPhone Safari shows the page through under the bar unless it spans the
  // screen, touches the bottom and has a background colour of its own.
  const nav = page.getByRole('navigation', { name: 'Main' });
  const bar = page.locator('.rail-nav');
  await expect(bar).toBeVisible();
  const box = (await bar.boundingBox())!;
  expect([box.x, box.width, box.y + box.height]).toEqual([0, 390, 844]);
  expect(await bar.evaluate((el) => getComputedStyle(el).backgroundColor)).toMatch(/^rgb\(/);
  // Search lines up with the tabs beside it.
  const more = (await nav.getByText('More', { exact: true }).boundingBox())!;
  const search = (await page.locator('.phone-search .nav-label').boundingBox())!;
  expect(Math.abs(more.y - search.y)).toBeLessThan(1);
});
