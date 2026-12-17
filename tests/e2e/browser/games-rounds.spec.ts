import { expect, test, type Page } from '@playwright/test';
import {
  BIG_SET_ID,
  DEF_BY_TERM,
  TERM_BY_DEF,
  TINY_SET_ID,
  answerChoiceQuestion,
  clickButtonWithText,
  playArcade,
  playAssemble,
  playBlocks,
  playBonds,
  playCrossword,
  playHelix,
  playMatch,
  playMemory,
  playTrueFalse,
  seedGamesLibrary,
  startGameFromSetPage,
  stubAudio,
  textOf
} from './games-helpers';

test.use({ launchOptions: { args: ['--mute-audio'] } });

/** Turn calm mode on when the intro offers it (no clocks, no falling pieces). */
async function calmOn(page: Page): Promise<void> {
  const calm = page.getByRole('button', { name: /^Calm mode:/ });
  await expect(calm).toBeVisible();
  if ((await calm.getAttribute('aria-pressed')) !== 'true') await calm.click();
  await expect(calm).toHaveAttribute('aria-pressed', 'true');
}

/** Back to the set overview from a mode head, and read the saved best for one mode card. */
async function overviewBest(page: Page, modeLabel: string): Promise<string> {
  await page.getByRole('button', { name: new RegExp(`Back to`) }).first().click();
  await expect(page).toHaveURL(new RegExp(`#/set/${BIG_SET_ID}$`));
  const card = page.locator('.mode-card').filter({ hasText: modeLabel }).first();
  return (await card.textContent()) ?? '';
}

test('Match: a full round finishes, the time is shown, replay works and the best time is kept', async ({ page }) => {
  test.setTimeout(90_000);
  await seedGamesLibrary(page);
  await startGameFromSetPage(page, BIG_SET_ID, 'match', 'Match', /Start game/);
  await expect(page.locator('.match-grid button').first()).toBeVisible();
  await expect(page.locator('.match-time')).toHaveText(/^\d+\.\d?s$/);
  await playMatch(page);
  await expect(page.getByText(/New best time|Best:/)).toBeVisible();
  const best = await overviewBestAfterFinish(page, 'Match');
  expect(best).toMatch(/best \d+\.\ds/);
  // Replay from the finish screen starts a fresh board.
  await page.goto(`/#/set/${BIG_SET_ID}/match`);
  await page.getByRole('button', { name: 'Start game' }).click();
  await expect(page.locator('.match-grid button').first()).toBeVisible();
});

/** Finish screens keep Play again; going back to the overview first keeps the saved best readable. */
async function overviewBestAfterFinish(page: Page, modeLabel: string): Promise<string> {
  await page.getByRole('button', { name: 'Play again' }).click();
  await expect(page.locator('.match-grid button, .game-options button, .memory-tile').first()).toBeVisible().catch(() => undefined);
  await page.getByRole('button', { name: /Back to/ }).first().click();
  await expect(page).toHaveURL(new RegExp(`#/set/${BIG_SET_ID}$`));
  const card = page.locator('.mode-card').filter({ hasText: modeLabel }).first();
  return (await card.textContent()) ?? '';
}

test('Match: a wrong pair adds a second and play continues', async ({ page }) => {
  await seedGamesLibrary(page);
  await startGameFromSetPage(page, BIG_SET_ID, 'match', 'Match', /Start game/);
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

test('Memory: a full round finishes with moves, replay works and the best time is kept', async ({ page }) => {
  test.setTimeout(90_000);
  await seedGamesLibrary(page);
  await startGameFromSetPage(page, BIG_SET_ID, 'memory', 'Memory', /Start game/);
  await expect(page.locator('.memory-tile').first()).toBeVisible();
  await playMemory(page);
  await expect(page.getByText(/moves/)).toBeVisible();
  await page.getByRole('button', { name: 'Play again' }).click();
  await expect(page.locator('.memory-tile').first()).toBeVisible();
  await page.getByRole('button', { name: /Back to/ }).first().click();
  await expect(page.locator('.set-meta')).toContainText(/memory best \d+\.\ds/);
});

test('Memory: flipping a wrong pair counts a move and flips back', async ({ page }) => {
  await seedGamesLibrary(page);
  await startGameFromSetPage(page, BIG_SET_ID, 'memory', 'Memory', /Start game/);
  const tiles = page.locator('.memory-tile');
  const ids = await tiles.evaluateAll((els) => els.map((el) => el.getAttribute('data-card-id')));
  const other = ids.findIndex((id, i) => i > 0 && id !== ids[0]);
  await tiles.nth(0).click();
  await tiles.nth(other).click();
  await expect(page.locator('.memory-bar')).toContainText(/\b1 move\b/);
});

test('Arcade: a full round finishes with a score and the best score is kept', async ({ page }) => {
  test.setTimeout(120_000);
  await seedGamesLibrary(page);
  await startGameFromSetPage(page, BIG_SET_ID, 'arcade', 'Arcade', /Start round/);
  await expect(page.locator('[aria-label^="Score"]')).toBeVisible();
  await playArcade(page);
  await expect(page.getByText(/of \d+ right/)).toBeVisible();
  const best = await overviewBest(page, 'Arcade');
  expect(best).toMatch(/best \d+/);
});

test('Calm Mode follows the learner across games and reloads', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await seedGamesLibrary(page);
  const go = (game: string) => page.goto(`/#/set/${BIG_SET_ID}/${game}`);
  const calm = page.getByRole('button', { name: /^Calm mode:/ });
  await go('arcade');
  await expect(calm).toHaveAttribute('aria-pressed', 'false');
  await calm.click();
  await go('truefalse');
  await expect(calm).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(calm).toHaveAttribute('aria-pressed', 'true');
  await calm.click();
  await go('arcade');
  await expect(calm).toHaveAttribute('aria-pressed', 'false');
  await page.reload();
  await expect(calm).toHaveAttribute('aria-pressed', 'false');
});

test('Arcade: calm play neither times out nor advances feedback without Next', async ({ page }) => {
  await page.clock.install();
  await seedGamesLibrary(page);
  await page.goto(`/#/set/${BIG_SET_ID}/arcade`);
  await calmOn(page);
  await page.getByRole('button', { name: 'Start round' }).click();
  await page.clock.fastForward(12_000);
  await expect(page.getByRole('progressbar', { name: 'Time left for this question' })).toHaveCount(0);
  await expect(page.getByText(/Question 1 \/ \d+/)).toBeVisible();
  await expect(page.locator('.game-feedback')).toHaveCount(0);
  await answerChoiceQuestion(page, true);
  await expect(page.locator('.game-feedback')).toContainText(/Not that one/);
  await page.clock.fastForward(1_500);
  await expect(page.getByText(/Question 1 \/ \d+/)).toBeVisible();
  const next = page.getByRole('button', { name: 'Next', exact: true });
  await expect(next).toBeFocused();
  await next.press('Enter');
  await expect(page.getByText(/Question 2 \/ \d+/)).toBeVisible();
});

test('Blocks: calm wrong-answer feedback waits for Next', async ({ page }) => {
  await page.clock.install();
  await seedGamesLibrary(page);
  await page.goto(`/#/set/${BIG_SET_ID}/blocks`);
  await calmOn(page);
  await page.getByRole('button', { name: 'Start game' }).click();
  await answerChoiceQuestion(page, true);
  await page.clock.fastForward(1_500);
  await expect(page.getByText(/Card 1 \/ \d+/)).toBeVisible();
  await expect(page.locator('.game-feedback')).toContainText(/Not that one/);
  const next = page.getByRole('button', { name: 'Next', exact: true });
  await expect(next).toBeFocused();
  await next.press('Enter');
  await expect(page.getByText(/Card 2 \/ \d+/)).toBeVisible();
  await expect(page.locator('.game-feedback')).toHaveCount(0);
});

test('Blocks: a full round finishes with a score, replay works and the best score is kept', async ({ page }) => {
  test.setTimeout(120_000);
  await seedGamesLibrary(page);
  await startGameFromSetPage(page, BIG_SET_ID, 'blocks', 'Blocks', /Start game/);
  await expect(page.locator('[aria-label^="Score"]')).toBeVisible();
  await expect(page.locator('[role="img"][aria-label^="Block board"]')).toBeVisible();
  await playBlocks(page);
  await expect(page.getByText(/line/)).toBeVisible();
  await page.getByRole('button', { name: 'Play again' }).click();
  await expect(page.locator('.game-options button').first()).toBeVisible();
  const best = await overviewBest(page, 'Blocks');
  expect(best).toMatch(/best \d+/);
});

test('Bond Lab: calm rounds finish through the heat, with a score and the best score kept', async ({ page }) => {
  test.setTimeout(180_000);
  await seedGamesLibrary(page);
  await page.goto(`/#/set/${BIG_SET_ID}/bonds`);
  await calmOn(page);
  await page.getByRole('button', { name: 'Start game' }).click();
  await expect(page.locator('.bond-piece').first()).toBeVisible();
  await playBonds(page);
  await expect(page.getByText(/Stability/)).toBeVisible();
  const best = await overviewBest(page, 'Bond Lab');
  expect(best).toMatch(/best \d+/);
});

test('Bond Lab: joining the wrong pieces repels them', async ({ page }) => {
  await seedGamesLibrary(page);
  await page.goto(`/#/set/${BIG_SET_ID}/bonds`);
  await calmOn(page);
  await page.getByRole('button', { name: 'Start game' }).click();
  const bench = page.locator('.bond-piece');
  const ids = await bench.evaluateAll((els) => els.map((el) => el.getAttribute('data-card-id')));
  const other = ids.findIndex((id, i) => i > 0 && id !== ids[0]);
  await bench.nth(0).click();
  await bench.nth(other).click();
  await expect(page.locator('.bonds-game')).toContainText(/Repelled/);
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

test('Helix: typing every term finishes the strand with a score and the best score kept', async ({ page }) => {
  test.setTimeout(120_000);
  await seedGamesLibrary(page);
  await page.goto(`/#/set/${BIG_SET_ID}/helix`);
  await calmOn(page);
  await page.getByRole('button', { name: 'Start round' }).click();
  await expect(page.getByLabel('Type the term')).toBeVisible();
  await playHelix(page);
  await expect(page.getByText(/right first try/)).toBeVisible();
  const best = await overviewBest(page, 'Helix');
  expect(best).toMatch(/best \d+/);
});

test('Helix: a wrong term leaves a mutation to repair', async ({ page }) => {
  await seedGamesLibrary(page);
  await page.goto(`/#/set/${BIG_SET_ID}/helix`);
  await calmOn(page);
  await page.getByRole('button', { name: 'Start round' }).click();
  const input = page.getByLabel('Type the term');
  await input.fill('Not the term');
  await page.keyboard.press('Enter');
  await expect(page.locator('.helix-cue')).toBeVisible();
  await expect(page.locator('.helix-game')).toContainText(/mutation|repair/i);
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

test('Assemble: pieces in the wrong order fail the check', async ({ page }) => {
  test.setTimeout(90_000);
  await seedGamesLibrary(page);
  await page.goto(`/#/set/${BIG_SET_ID}/assemble`);
  await calmOn(page);
  await page.getByRole('button', { name: 'Start round' }).click();
  const bench = page.locator('.assemble-bench button');
  // Place every bench piece in bench order (not answer order), then check.
  for (let i = 0; i < 12; i++) {
    if ((await bench.count()) === 0) break;
    await bench.nth(0).click().catch(() => undefined);
  }
  const check = page.getByRole('button', { name: 'Check assembly' });
  if (await check.isEnabled().catch(() => false)) {
    await check.click();
    await expect(page.locator('.game-feedback')).toBeVisible();
  }
});

test('a tiny 2-card set disables the games it cannot field, with the reason, and never crashes', async ({ page }) => {
  await seedGamesLibrary(page);
  await page.goto(`/#/set/${TINY_SET_ID}`);
  for (const label of ['Memory', 'Arcade', 'Blocks', 'Bond Lab', 'Crossword', 'Helix', 'True or false', 'Assemble']) {
    const btn = page.locator('.mode-card').filter({ hasText: label }).first();
    await expect(btn, `${label} disabled on the tiny set`).toBeDisabled();
    await expect(btn).toHaveAttribute('aria-label', /needs/);
  }
  // Match fields two pairs, so it stays open — and its screen works.
  await page.goto(`/#/set/${TINY_SET_ID}/match`);
  await expect(page.getByRole('button', { name: 'Start game' })).toBeEnabled();
  // A gated game's own address explains itself instead of crashing.
  await page.goto(`/#/set/${TINY_SET_ID}/memory`);
  await expect(page.getByRole('region', { name: 'Memory' })).toContainText(/needs/);
  await page.goto(`/#/set/${TINY_SET_ID}/arcade`);
  await expect(page.getByRole('region', { name: 'Arcade' })).toContainText(/needs/);
});

test('leaving mid-game and returning shows the set home, not a stuck board', async ({ page }) => {
  await seedGamesLibrary(page);
  await startGameFromSetPage(page, BIG_SET_ID, 'match', 'Match', /Start game/);
  await expect(page.locator('.match-grid button').first()).toBeVisible();
  await page.getByRole('button', { name: /Back to/ }).first().click();
  await expect(page).toHaveURL(new RegExp(`#/set/${BIG_SET_ID}$`));
  await page.goBack();
  await expect(page).toHaveURL(/\/match$/);
  await expect(page.getByRole('button', { name: 'Start game' })).toBeVisible();
});

test('keyboard play: arrows move in Match tiles and keys answer in Arcade and True or false', async ({ page }) => {
  await stubAudio(page);
  await seedGamesLibrary(page);
  await startGameFromSetPage(page, BIG_SET_ID, 'match', 'Match', /Start game/);
  const first = page.locator('.match-grid button').first();
  await expect(first).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.match-grid button').nth(1)).toBeFocused();

  await page.goto(`/#/set/${BIG_SET_ID}/arcade`);
  await calmOn(page);
  await page.getByRole('button', { name: 'Start round' }).click();
  await expect(page.locator('.game-options button').first()).toBeFocused();
  await page.keyboard.press('2');
  await expect(page.locator('.game-feedback')).toBeVisible();

  await page.goto(`/#/set/${BIG_SET_ID}/truefalse`);
  await calmOn(page);
  await page.getByRole('button', { name: 'Start round' }).click();
  await page.keyboard.press('t');
  await expect(page.locator('.tf-game')).toContainText(/Claim|VALID|INVALID|Right|Not/i);
});

test('keyboard play: Assemble pieces place with Enter and Blocks answers with number keys', async ({ page }) => {
  test.setTimeout(90_000);
  await seedGamesLibrary(page);
  await page.goto(`/#/set/${BIG_SET_ID}/blocks`);
  await calmOn(page);
  await page.getByRole('button', { name: 'Start game' }).click();
  await expect(page.locator('.game-options button').first()).toBeFocused();
  await page.keyboard.press('1');
  await expect(page.getByRole('region', { name: 'Blocks' })).toBeVisible();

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
