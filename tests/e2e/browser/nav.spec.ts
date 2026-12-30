import { expect, test, type Page } from '@playwright/test';
import { expectNoHorizontalScroll, pickMore, SEED, seedLibrary } from './helpers';

/**
 * Navigation for humans: one top bar with words at every width above
 * a phone, set and quiz chips with counts, five phone tabs with the AI
 * and More sheets, and breadcrumbs on item pages.
 * Browsers run headless and silent: no audio, no speech.
 */

test.use({ launchOptions: { args: ['--mute-audio'] } });

async function stubAudio(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as {
      speechSynthesis?: unknown;
      HTMLMediaElement: typeof HTMLMediaElement;
    };
    w.speechSynthesis = {
      speak() {},
      cancel() {},
      getVoices: () => [],
      speaking: false,
      pending: false,
      paused: false,
      addEventListener() {},
      removeEventListener() {}
    };
    w.HTMLMediaElement.prototype.play = function play() {
      return Promise.resolve();
    };
  });
}

test('the top bar fits on one row from 641px up, and its words stay readable', async ({ page }) => {
  // Windows and Linux say "Ctrl K", wider than ⌘K, so measure that on a Mac too.
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'Win32' }));
  await stubAudio(page);
  await seedLibrary(page);
  await page.goto('/#/notes');
  const bar = page.locator('.topbar');
  const nav = page.getByRole('navigation', { name: 'Main' });
  for (const width of [1440, 1024, 1001, 768, 641]) {
    await page.setViewportSize({ width, height: 800 });
    const box = (await bar.boundingBox())!;
    expect(box.height, `${width}px`).toBe(48);
    expect(box.y, `${width}px`).toBe(0);
    for (const name of ['Study', 'Notes', 'Progress', 'Ask AI']) await expect(nav.getByText(name, { exact: true }), `${name} at ${width}px`).toBeVisible();
    // The tabs never run under Search, and the gear stays on screen.
    const tabs = (await nav.boundingBox())!;
    const search = (await page.getByRole('button', { name: 'Search', exact: true }).boundingBox())!;
    const gear = (await page.getByRole('button', { name: 'Settings menu' }).boundingBox())!;
    expect(tabs.x + tabs.width, `${width}px`).toBeLessThanOrEqual(search.x);
    expect(gear.x + gear.width, `${width}px`).toBeLessThanOrEqual(width);
    await expectNoHorizontalScroll(page, `Notes at ${width}px`);
  }
  // The fullest bar: offline, cards due, and a finished timer offering its two choices.
  await page.route('**/api/health', (route) => route.abort());
  await page.evaluate(() => {
    sessionStorage.setItem('blanklearn:focus-timer:v1', JSON.stringify({ kind: 'focus', endsAt: null }));
    const review = Object.fromEntries(Array.from({ length: 128 }, (_, i) => [`card_${String(i).padStart(16, '0')}`, { box: 2, due: 0, seen: 2, misses: 0 }]));
    localStorage.setItem('blanklearn:set:v1:abc123d4', JSON.stringify({ review }));
  });
  await page.reload();
  await expect(bar.getByText('Focus done')).toBeVisible();
  await expect(bar.locator('.api-status')).toBeVisible();
  await expect(bar.locator('.nav-due')).toContainText('128');
  for (const width of [641, 801, 1001, 1101]) {
    await page.setViewportSize({ width, height: 800 });
    const gear = (await page.getByRole('button', { name: 'Settings menu' }).boundingBox())!;
    expect(gear.x + gear.width, `full bar at ${width}px`).toBeLessThanOrEqual(width);
    await expectNoHorizontalScroll(page, `full bar at ${width}px`);
  }
  // It stays put while the page scrolls.
  await page.evaluate(() => { document.querySelector<HTMLElement>('.main')!.style.minHeight = '3000px'; scrollTo(0, 900); });
  expect((await bar.boundingBox())!.y).toBe(0);
  // Below that the tabs move to the bottom.
  await page.setViewportSize({ width: 640, height: 800 });
  await expect(bar).toHaveCount(0);
  await expect(nav.getByRole('button', { name: 'More', exact: true })).toBeVisible();
});

test('a focus timer keeps its own row in a mode, clear of every answer and of the header', async ({ page }) => {
  await stubAudio(page);
  await seedLibrary(page);
  await page.evaluate(() => sessionStorage.setItem('blanklearn:focus-timer:v1', JSON.stringify({ kind: 'focus', endsAt: null })));
  await page.setViewportSize({ width: 900, height: 600 });
  for (const path of [`set/${SEED.setId}/flashcards`, `set/${SEED.setId}/blanks`, `quiz/${SEED.quizId}`]) {
    await page.goto(`/#/${path}`);
    await page.reload();
    const ready = page.getByRole('button', { name: 'Ready' });
    if (path.startsWith('quiz')) await ready.click();
    await expect(page.locator('.play-count')).toBeVisible();
    await expect(page.locator('.mode-timer')).toContainText('Focus done');
    const covered = await page.locator('.mode-timer').evaluate((timer) => {
      const a = timer.getBoundingClientRect();
      return [...document.querySelectorAll('.play button, .play input, .play-count > *')]
        .map((el) => ({ el, b: el.getBoundingClientRect() }))
        .filter(({ b }) => b.width > 0 && (b.top < 0 || (b.top < a.bottom && b.bottom > a.top)))
        .map(({ el }) => el.textContent || el.className);
    });
    expect(covered, path).toEqual([]);
  }
});

test('set and quiz chips carry counts and filter by keyboard', async ({ page }) => {
  await stubAudio(page);
  await seedLibrary(page);
  await page.goto('/#/sets');

  const tabs = page.getByRole('group', { name: 'Filter by type' });
  await expect(tabs.getByRole('button', { name: /All 2/ })).toBeVisible();
  await expect(tabs.getByRole('button', { name: /Study sets 1/ })).toBeVisible();
  await expect(tabs.getByRole('button', { name: /Quizzes 1/ })).toBeVisible();

  // Keyboard: focus the Quizzes chip and press Enter.
  await tabs.getByRole('button', { name: /Quizzes 1/ }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main').getByText('Photosynthesis quiz', { exact: true })).toBeVisible();
  await expect(page.getByRole('main').getByText('Photosynthesis set', { exact: true })).toHaveCount(0);
});

test('the phone bar has Home, Study, Notes and Ask AI tabs plus a More sheet', async ({ page }) => {
  await stubAudio(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await seedLibrary(page);
  await page.goto('/#/');

  const nav = page.getByRole('navigation', { name: 'Main' });
  for (const name of ['Home', 'Study', 'Notes', 'Ask AI', 'More']) {
    await expect(nav.getByRole('button', { name, exact: true })).toBeVisible();
  }
  // Games and Review live on Study; there is no tab of their own.
  await expect(nav.getByRole('button', { name: 'Games', exact: true })).toHaveCount(0);
  await expect(nav.getByRole('button', { name: 'Review', exact: true })).toHaveCount(0);
  await expect(nav.getByRole('button', { name: 'Make with AI' })).toHaveCount(0);
  await expect(nav.getByRole('button', { name: 'Progress' })).toHaveCount(0);

  // The More sheet carries the rest; Escape closes it and focus returns.
  const moreTab = nav.getByRole('button', { name: 'More', exact: true });
  await moreTab.click();
  const moreSheet = page.getByRole('dialog', { name: 'More' });
  await expect(moreSheet).toBeVisible();
  await expect(moreSheet.getByRole('button', { name: 'Progress' })).toBeVisible();
  await expect(moreSheet.getByRole('button', { name: 'Settings' })).toBeVisible();
  await expect(moreSheet.getByRole('button', { name: /^(Dark|Light) theme$/ })).toBeVisible();
  await expect(moreSheet.getByRole('button', { name: /^Focus 25m/ })).toBeVisible();
  await expect(moreSheet.getByRole('button', { name: 'Review' })).toHaveCount(0);
  await expect(moreTab).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(moreSheet).toBeHidden();
  await expect(moreTab).toBeFocused();

  // Choosing from the sheet navigates.
  await moreTab.click();
  await page.getByRole('dialog', { name: 'More' }).getByRole('button', { name: 'Progress' }).click();
  await expect(page).toHaveURL(/#\/dashboard$/);
  await expect(page.getByRole('heading', { name: 'Progress', exact: true })).toBeVisible();
});

test('a note shows Notes and its folder as breadcrumbs, a quiz shows Study; Back still works', async ({ page }) => {
  await stubAudio(page);
  await seedLibrary(page, { withFolder: true });
  const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' });

  await page.goto(`/#/note/${SEED.noteId}`);
  await pickMore(page, SEED.noteTitle, 'Move to folder');
  await page.getByLabel('Folder', { exact: true }).selectOption(SEED.folderId);
  await expect(crumbs.getByRole('button', { name: 'Notes' })).toBeVisible();
  await crumbs.getByRole('button', { name: SEED.folderName }).click();
  await expect(page).toHaveURL(/#\/folder\/folder001$/);
  await expect(crumbs).toContainText(SEED.folderName);

  // The browser's Back returns to the note, as before.
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`#/note/${SEED.noteId}$`));
  await expect(page.getByLabel('Note title')).toHaveValue(SEED.noteTitle);

  await page.goto(`/#/quiz/${SEED.quizId}`);
  await expect(page.getByRole('heading', { name: SEED.quizTitle })).toBeVisible();
  await page.getByRole('button', { name: 'Back to Sets and quizzes' }).click();
  await expect(page).toHaveURL(/#\/sets$/);
});
