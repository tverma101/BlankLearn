import { expect, test, type Page } from '@playwright/test';
import { expectNoHorizontalScroll, pickMode } from './helpers';
import { BIG_SET_ID, playMatch, seedGamesLibrary, startRound, stubAudio } from './games-helpers';

test.use({ launchOptions: { args: ['--mute-audio'] } });

/** A game card on the Study page: its name leads, then the blurb (or ": <why not>" when disabled). */
const gameCard = (page: Page, name: string) =>
  page.getByRole('main').getByRole('navigation', { name: 'Games' }).getByRole('button', { name: new RegExp(`^${name}\\b`) });
/** A study-mode card on the Study page. */
const modeCard = (page: Page, name: string) =>
  page.getByRole('main').getByRole('navigation', { name: 'Study modes' }).getByRole('button', { name: new RegExp(`^${name}\\b`) });

/** Open "Change", tick exactly these rows, and confirm. */
async function studyThese(page: Page, ...titles: RegExp[]): Promise<void> {
  await page.getByRole('main').getByRole('button', { name: 'Change' }).click();
  const picker = page.getByRole('dialog', { name: 'What do you want to study?' });
  const ticked = picker.getByRole('checkbox', { checked: true });
  while ((await ticked.count()) > 0) await ticked.first().uncheck();
  for (const title of titles) await picker.getByRole('checkbox', { name: title }).check();
  await picker.getByRole('button', { name: /^Study (this|\d+ together)$/ }).click();
  await expect(picker).toBeHidden();
}

test('Study page: changing what is studied switches the item, and disabled reasons follow it', async ({ page }) => {
  await seedGamesLibrary(page);
  await page.goto('/#/study');
  await expect(page.getByRole('heading', { name: 'Study', exact: true, level: 1 })).toBeVisible();
  await expect(page.locator('.study-source-name')).toHaveText('Botany cards');
  await expect(gameCard(page, 'Assemble')).toBeEnabled();

  await studyThese(page, /^Tiny set/);
  await expect(page.locator('.study-source-name')).toHaveText('Tiny set');
  await expect(page.getByRole('button', { name: /Assemble: Assemble needs/ })).toBeDisabled();
  await expect(gameCard(page, 'Match')).toBeEnabled();

  await studyThese(page, /^Botany cards/);
  await expect(gameCard(page, 'Assemble')).toBeEnabled();
});

test('Study page: game cards open the right game for the chosen set', async ({ page }) => {
  await seedGamesLibrary(page);
  await page.goto('/#/study');
  await gameCard(page, 'Assemble').click();
  await expect(page).toHaveURL(new RegExp(`#/set/${BIG_SET_ID}/assemble$`));
  await expect(page.getByRole('dialog', { name: 'Assemble' })).toBeVisible();
  await page.goBack();
  await gameCard(page, 'Crossword').click();
  await expect(page).toHaveURL(new RegExp(`#/set/${BIG_SET_ID}/crossword$`));
  await expect(page.getByRole('dialog', { name: 'Crossword' })).toBeVisible();
});

test('Study page: a quiz chosen there opens its game on a made set, with the rules the first time', async ({ page }) => {
  await seedGamesLibrary(page);
  await page.goto('/#/study');
  await studyThese(page, /^Botany quiz/);
  await gameCard(page, 'Match').click();
  await expect(page).toHaveURL(/#\/set\/[a-z0-9]+\/match$/);
  const rules = page.getByRole('dialog', { name: 'Match' });
  await expect(rules.getByRole('button', { name: 'Start game' })).toBeVisible();
  // Back leaves the game instead of stranding the learner on the rules.
  await rules.getByRole('button', { name: 'Back' }).click();
  await expect(page).toHaveURL(/#\/study$/);
});

test('Study page: notes picked together are studied as one set', async ({ page }) => {
  await seedGamesLibrary(page);
  await page.goto('/#/study');
  await studyThese(page, /^Botany note\s*Note$/, /^Alpha topics\s*Note$/);
  await expect(page.locator('.study-source-name')).toHaveText('Botany note + Alpha topics');
  await modeCard(page, 'Flashcards').click();
  await expect(page).toHaveURL(/#\/set\/[a-z0-9]+\/flashcards$/);
  const setUrl = page.url();
  // Picking the same notes again reopens that set, with its progress, instead of saving another.
  await page.goto('/#/study');
  await studyThese(page, /^Alpha topics\s*Note$/, /^Botany note\s*Note$/);
  await modeCard(page, 'Flashcards').click();
  await expect(page).toHaveURL(setUrl);
});

test('Study page shows the best score after a round, like the set page does', async ({ page }) => {
  test.setTimeout(90_000);
  await seedGamesLibrary(page);
  await page.goto(`/#/set/${BIG_SET_ID}/match`);
  await page.getByRole('dialog', { name: 'Match' }).getByRole('button', { name: 'Timer: off' }).click();
  await startRound(page, 'Match');
  // The board holds a random subset of the cards, so play whatever is dealt.
  await playMatch(page);
  await page.goto('/#/study');
  await expect(gameCard(page, 'Match')).toContainText(/best \d+\.\ds/);
});

test('empty library: every game opens and starts with the sample cards', async ({ page }) => {
  test.setTimeout(120_000);
  await stubAudio(page);
  const games = ['Match', 'True or false', 'Crossword', 'Assemble'];
  await page.goto('/#/study');
  await expect(page.getByText(/try it on a built-in biology sample/)).toBeVisible();
  for (const game of games) await expect(gameCard(page, game)).toBeEnabled();
  for (const game of games) {
    await page.goto('/#/study');
    await gameCard(page, game).click();
    await expect(page).toHaveURL(/#\/set\/sample000\/[a-z]+$/);
    await startRound(page, game);
    await expect(page.getByRole('region', { name: game })).toBeVisible();
  }
});

test('Crossword fits the desktop board without clipping its columns', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 700 });
  await page.addInitScript(() => { Math.random = () => 0.5; });
  await stubAudio(page);
  await page.goto('/#/study');
  await gameCard(page, 'Crossword').click();
  await startRound(page, 'Crossword');

  const board = page.locator('.crossword-grid-wrap');
  await expect(board).toBeVisible();
  expect(await board.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
});

test('the Games menu on Home opens a game for the most recent item', async ({ page }) => {
  await seedGamesLibrary(page);
  await page.goto('/#/');
  await pickMode(page, 'Play Botany cards', 'Match');
  await expect(page).toHaveURL(new RegExp(`#/set/${BIG_SET_ID}/match$`));
  await expect(page.getByRole('dialog', { name: 'Match' }).getByRole('button', { name: 'Start game' })).toBeVisible();
});

test('the old Games address opens Study, and it has no sideways scroll at phone width', async ({ page }) => {
  await seedGamesLibrary(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#/games');
  await expect(page.getByRole('heading', { name: 'Study', exact: true, level: 1 })).toBeVisible();
  await expectNoHorizontalScroll(page, 'Study page');
});
