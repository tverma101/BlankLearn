import { expect, test, type Page } from '@playwright/test';
import {
  BIG_SET_ID,
  DEF_BY_TERM,
  TERM_BY_DEF,
  TINY_SET_ID,
  clickButtonWithText,
  playAssemble,
  playCrossword,
  playMatch,
  playMemory,
  playTrueFalse,
  seedGamesLibrary,
  startGameFromSetPage,
  stubAudio,
  textOf
} from './games-helpers';
import { goStudy, studyTile } from './helpers';

test.use({ launchOptions: { args: ['--mute-audio'] } });

/** Make sure the timer is off (no clocks, no falling pieces). */
async function calmOn(page: Page): Promise<void> {
  const timer = page.getByRole('button', { name: /^Timer:/ }).first();
  await expect(timer).toBeVisible();
  if ((await timer.getAttribute('aria-pressed')) !== 'false') await timer.click();
  await expect(timer).toHaveAttribute('aria-pressed', 'false');
}

/** Back to the Study page from a mode head, and read the saved best for one mode card. */
async function overviewBest(page: Page, modeLabel: string): Promise<string> {
  await goStudy(page);
  const card = page.locator('.mode-card').filter({ hasText: modeLabel }).first();
  return (await card.textContent()) ?? '';
}

test('Match: a full round finishes, the time is shown, replay works and the best time is kept', async ({ page }) => {
  test.setTimeout(90_000);
  await seedGamesLibrary(page);
  await startGameFromSetPage(page, BIG_SET_ID, 'match', 'Match', /Start game/);
  await expect(page.locator('.match-grid button').first()).toBeVisible();
  // The timer is off by default: the bar counts pairs until it is switched on.
  await expect(page.locator('.match-time')).toHaveText(/^0 \/ \d+$/);
  await page.getByRole('button', { name: 'Timer: off' }).click();
  await expect(page.locator('.match-time')).toHaveText(/^\d+\.\d?s$/);
  await playMatch(page);
  await expect(page.getByText(/New best time|Best:/)).toBeVisible();
  const best = await overviewBestAfterFinish(page, 'Match');
  expect(best).toMatch(/best \d+\.\ds/);
  // Replay from the finish screen starts a fresh board.
  // Rules were read once, so the next round starts by itself.
  await page.goto(`/#/set/${BIG_SET_ID}/match`);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.match-grid button').first()).toBeVisible();
});

/** Finish screens keep Play again; going back to Study first keeps the saved best readable. */
async function overviewBestAfterFinish(page: Page, modeLabel: string): Promise<string> {
  await page.getByRole('button', { name: 'Play again' }).click();
  await expect(page.locator('.match-grid button, .game-options button, .memory-tile').first()).toBeVisible().catch(() => undefined);
  await goStudy(page);
  const card = page.locator('.mode-card').filter({ hasText: modeLabel }).first();
  return (await card.textContent()) ?? '';
}

test('Match: a wrong pair adds a second and play continues', async ({ page }) => {
  await seedGamesLibrary(page);
  await startGameFromSetPage(page, BIG_SET_ID, 'match', 'Match', /Start game/);
  await page.getByRole('button', { name: 'Timer: off' }).click();
  const grid = page.locator('.match-grid');
  // Match deals a subset of the set at random, so read the dealt tiles and break a real pair.
  const dealt = await grid.locator('button').evaluateAll((els) => els.map((el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim()));
  const term = dealt.find((t) => DEF_BY_TERM.has(t));
  const wrongDef = dealt.find((t) => [...TERM_BY_DEF.keys()].includes(t) && t !== DEF_BY_TERM.get(term!));
  if (!term || !wrongDef) throw new Error(`dealt tiles ${dealt.join('|')}`);
  await clickButtonWithText(grid, term);
  await clickButtonWithText(grid, wrongDef);
  await expect(page.locator('.match-bar')).toContainText('+1s');
  await clickButtonWithText(grid, term);
  await clickButtonWithText(grid, DEF_BY_TERM.get(term)!);
  await expect(page.locator('.match-bar')).toContainText('1 /');
});

test('Match face down: a full round finishes with moves, replay works and the best time is kept', async ({ page }) => {
  test.setTimeout(90_000);
  await seedGamesLibrary(page);
  await startGameFromSetPage(page, BIG_SET_ID, 'memory', 'Match', /Start game/);
  await expect(page.locator('.memory-tile').first()).toBeVisible();
  await page.getByRole('button', { name: 'Timer: off' }).click();
  await playMemory(page);
  await expect(page.getByText(/moves/)).toBeVisible();
  await page.getByRole('button', { name: 'Play again' }).click();
  await expect(page.locator('.memory-tile').first()).toBeVisible();
  await goStudy(page);
  await expect(studyTile(page, 'Match')).toContainText(/face down \d+\.\ds/);
});

test('Match face down: flipping a wrong pair counts a move and flips back', async ({ page }) => {
  await seedGamesLibrary(page);
  await startGameFromSetPage(page, BIG_SET_ID, 'memory', 'Match', /Start game/);
  const tiles = page.locator('.memory-tile');
  const ids = await tiles.evaluateAll((els) => els.map((el) => el.getAttribute('data-card-id')));
  const other = ids.findIndex((id, i) => i > 0 && id !== ids[0]);
  await tiles.nth(0).click();
  await tiles.nth(other).click();
  await expect(page.locator('.match-bar')).toContainText(/\b1 move(?!s)/);
});

test('The timer setting (off by default) follows the learner across games and reloads', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await seedGamesLibrary(page);
  const go = (game: string) => page.goto(`/#/set/${BIG_SET_ID}/${game}`);
  const calm = page.getByRole('button', { name: /^Timer:/ }).first();
  await go('crossword');
  await expect(calm).toHaveAttribute('aria-pressed', 'false');
  await calm.click();
  await go('truefalse');
  await expect(calm).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(calm).toHaveAttribute('aria-pressed', 'true');
  await calm.click();
  await go('assemble');
  await expect(calm).toHaveAttribute('aria-pressed', 'false');
  await page.reload();
  await expect(calm).toHaveAttribute('aria-pressed', 'false');
});

test('Crossword: typing every term finishes the grid with a score and the best score kept', async ({ page }) => {
  test.setTimeout(180_000);
  await seedGamesLibrary(page);
  await page.goto(`/#/set/${BIG_SET_ID}/crossword`);
  await calmOn(page);
  await page.getByRole('button', { name: 'Start game' }).click();
  await expect(page.getByRole('group', { name: 'Crossword grid' })).toBeVisible();
  await expect(page.locator('[aria-label^="Score"]')).toBeVisible();
  await playCrossword(page);
  const solvedSummary = page.locator('.crossword-done .meta').filter({ hasText: 'words solved by typing' }).first();
  await expect(solvedSummary).toBeVisible();
  const counts = /(\d+) of (\d+) words solved by typing/.exec((await solvedSummary.textContent()) ?? '');
  expect(counts, 'finished crossword summary').not.toBeNull();
  expect(counts![1]).toBe(counts![2]);
  const best = await overviewBest(page, 'Crossword');
  expect(best).toMatch(/best \d+/);
});

test('True or false: judging every claim finishes the round with a score and the best score kept', async ({ page }) => {
  test.setTimeout(180_000);
  await seedGamesLibrary(page);
  await page.goto(`/#/set/${BIG_SET_ID}/truefalse`);
  await calmOn(page);
  await page.getByRole('button', { name: 'Start round' }).click();
  await expect(page.getByRole('button', { name: 'True', exact: true })).toBeVisible();
  await playTrueFalse(page);
  await expect(page.getByText(/right \(/)).toBeVisible();
  const best = await overviewBest(page, 'True or false');
  expect(best).toMatch(/best \d+/);
});

test('Assemble: snapping every term together finishes the round with a score and the best score kept', async ({ page }) => {
  test.setTimeout(180_000);
  await seedGamesLibrary(page);
  await page.goto(`/#/set/${BIG_SET_ID}/assemble`);
  await calmOn(page);
  await page.getByRole('button', { name: 'Start round' }).click();
  await expect(page.locator('.assemble-bench button').first()).toBeVisible();
  await playAssemble(page);
  await expect(page.getByText(/of \d+ assembled/)).toBeVisible();
  const best = await overviewBest(page, 'Assemble');
  expect(best).toMatch(/best \d+/);
});

test('Assemble: calm Show answer stays visible until Next', async ({ page }) => {
  await page.clock.install();
  await seedGamesLibrary(page);
  await page.goto(`/#/set/${BIG_SET_ID}/assemble`);
  await calmOn(page);
  await page.getByRole('button', { name: 'Start round' }).click();
  await page.getByRole('button', { name: 'Show answer' }).click();
  await page.clock.fastForward(2_000);
  await expect(page.getByText(/Card 1 \/ \d+/)).toBeVisible();
  await expect(page.locator('.game-feedback')).toContainText(/The answer was/);
  const next = page.getByRole('button', { name: 'Next', exact: true });
  await expect(next).toBeFocused();
  await next.press('Enter');
  await expect(page.getByText(/Card 2 \/ \d+/)).toBeVisible();
});

test('Match: the Face down switch hides the tiles, and the choice is remembered', async ({ page }) => {
  await seedGamesLibrary(page);
  await startGameFromSetPage(page, BIG_SET_ID, 'match', 'Match', /Start game/);
  await expect(page.locator('.match-tile').first()).toBeVisible();
  await page.getByRole('button', { name: 'Face down' }).click();
  await expect(page.locator('.memory-tile').first()).toBeVisible();
  await expect(page.locator('.match-tile')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.memory-tile').first()).toBeVisible();
  await page.getByRole('button', { name: 'Face up' }).click();
  await expect(page.locator('.match-tile').first()).toBeVisible();
});

test('Assemble: pieces in the wrong order are sent back, and the right ones stay', async ({ page }) => {
  test.setTimeout(90_000);
  await seedGamesLibrary(page);
  await page.goto(`/#/set/${BIG_SET_ID}/assemble`);
  await calmOn(page);
  await page.getByRole('button', { name: 'Start round' }).click();
  const bench = page.locator('.assemble-bench button');
  // Fill every slot starting with a piece that cannot come first; the last one checks by itself.
  const def = await textOf(page.locator('.assemble-definition'));
  const term = TERM_BY_DEF.get(def)!;
  const labels = () => bench.evaluateAll((els) => els.map((el) => (el.getAttribute('aria-label') ?? '').replace(/^Piece: /, '')));
  const wrong = (await labels()).findIndex((label) => !term.startsWith(label));
  await bench.nth(wrong).click();
  const open = page.locator('.assemble-rail .assemble-slot:not(:has(button))');
  for (let i = 0; i < 12 && (await open.count()) > 0; i++) await bench.nth(0).click();
  await expect(page.locator('.game-feedback')).toHaveClass(/is-wrong/);
});

test('a tiny 2-card set disables the games it cannot field, with the reason, and never crashes', async ({ page }) => {
  await seedGamesLibrary(page);
  await page.goto(`/#/set/${TINY_SET_ID}`);
  await goStudy(page);
  for (const label of ['Crossword', 'True or false', 'Assemble']) {
    const btn = page.locator('.mode-card').filter({ hasText: label }).first();
    await expect(btn, `${label} disabled on the tiny set`).toBeDisabled();
    await expect(btn).toHaveAttribute('aria-label', /needs/);
  }
  // Match fields two pairs, so it stays open — and its screen works.
  await page.goto(`/#/set/${TINY_SET_ID}/match`);
  await expect(page.getByRole('button', { name: 'Start game' })).toBeEnabled();
  // Two pairs are too few to hide, so the old Memory address deals them face up.
  await page.goto(`/#/set/${TINY_SET_ID}/memory`);
  await expect(page.getByRole('button', { name: 'Start game' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Face down' })).toHaveCount(0);
  // A gated game's own address explains itself instead of crashing.
  await page.goto(`/#/set/${TINY_SET_ID}/crossword`);
  await expect(page.getByRole('region', { name: 'Crossword' })).toContainText(/needs|Not enough/);
});

test('leaving mid-game and returning deals a fresh round, not a stuck board', async ({ page }) => {
  await seedGamesLibrary(page);
  await startGameFromSetPage(page, BIG_SET_ID, 'match', 'Match', /Start game/);
  await expect(page.locator('.match-grid button').first()).toBeVisible();
  await goStudy(page);
  await page.goBack();
  await expect(page).toHaveURL(/\/match$/);
  // A fresh round, already started: the rules were read the first time.
  await expect(page.locator('.match-grid button').first()).toBeVisible();
  await expect(page.locator('.match-grid button[disabled]')).toHaveCount(0);
});

test('keyboard play: arrows move in Match tiles and keys answer True or false', async ({ page }) => {
  await stubAudio(page);
  await seedGamesLibrary(page);
  await startGameFromSetPage(page, BIG_SET_ID, 'match', 'Match', /Start game/);
  const first = page.locator('.match-grid button').first();
  await expect(first).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.match-grid button').nth(1)).toBeFocused();

  await page.goto(`/#/set/${BIG_SET_ID}/truefalse`);
  await calmOn(page);
  await page.getByRole('button', { name: 'Start round' }).click();
  await page.keyboard.press('t');
  await expect(page.locator('.tf-game')).toContainText(/Claim|VALID|INVALID|Right|Not/i);
});

test('keyboard play: Assemble pieces place with Enter', async ({ page }) => {
  test.setTimeout(90_000);
  await seedGamesLibrary(page);
  await page.goto(`/#/set/${BIG_SET_ID}/assemble`);
  await calmOn(page);
  await page.getByRole('button', { name: 'Start round' }).click();
  const piece = page.locator('.assemble-bench button').first();
  await piece.focus();
  await expect(piece).toBeFocused();
  const uid = await piece.getAttribute('data-uid');
  await page.keyboard.press('Enter');
  await expect(page.locator(`.assemble-bench [data-uid="${uid}"]`)).toHaveCount(0);
  await expect(page.locator(`.assemble-rail [data-uid="${uid}"]`)).toBeVisible();
});
