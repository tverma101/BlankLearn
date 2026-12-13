import { expect, test, type Page } from '@playwright/test';
import { connectMock, MOCK_BASE_URL } from './helpers';

/**
 * Make with AI makes every study type in one request (notes, flashcards, a
 * quiz, a presentation and memory tricks), saves them together, and every
 * study mode then works on what was made. The mock is structured-JSON, so the
 * request carries the slides schema as well. Browsers run silent.
 */

test.use({ launchOptions: { args: ['--mute-audio'] } });

const hrefId = async (page: Page, name: string): Promise<string> => {
  const href = await page.getByRole('link', { name }).getAttribute('href');
  expect(href, `link “${name}”`).toBeTruthy();
  return href!.replace('#/', '');
};

test('Everything makes all types in one request, and every mode works on the set', async ({ page, request }) => {
  await page.addInitScript(() => {
    try {
      Object.defineProperty(window, 'speechSynthesis', {
        value: { speak: () => undefined, cancel: () => undefined, getVoices: () => [] },
        configurable: true
      });
    } catch {
      // The property may already be set; the app never needs to speak here.
    }
    HTMLMediaElement.prototype.play = () => Promise.resolve();
  });
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await connectMock(page, 'mock-create-everything');
  await page.goto('/#/create');
  await page.getByLabel('What are you studying?').fill('energy basics');
  await page.getByRole('button', { name: 'Everything' }).click();
  for (const part of ['Notes', 'Flashcards', 'Quiz', 'Presentation', 'Memory tricks']) {
    await expect(page.getByRole('checkbox', { name: part })).toBeChecked();
  }
  await page.getByRole('button', { name: 'Make', exact: true }).click();

  // One reply, every section previewed, the presentation as a slide list.
  await expect(page.getByRole('region', { name: 'Presentation' })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('1. Energy basics')).toBeVisible();
  await expect(page.getByText(/Picture: plot/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save' })).toBeVisible();

  await page.getByRole('button', { name: 'Save' }).click();
  const notePath = await hrefId(page, 'Open notes');
  // "Open flashcards" opens the flashcards mode itself; the set's own path is its first two parts.
  const flashcardsPath = await hrefId(page, 'Open flashcards');
  expect(flashcardsPath).toMatch(/^set\/[0-9a-z]+\/flashcards$/);
  const setPath = flashcardsPath.split('/').slice(0, 2).join('/');
  const quizPath = await hrefId(page, 'Open quiz');
  const deckPath = await hrefId(page, 'Open presentation');
  const setId = setPath.split('/')[1]!;
  await expect(page.getByRole('link', { name: 'Fill in blanks' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Memory' })).toBeVisible();

  // Exactly one AI request made all of it.
  const seen = (await (await request.get(`${new URL(MOCK_BASE_URL).origin}/__requests`)).json()) as Array<{ url: string; body?: { model?: string } }>;
  const makeRequests = seen.filter((entry) => entry.url === '/v1/chat/completions' && entry.body?.model === 'mock-create-everything');
  expect(makeRequests).toHaveLength(1);

  const openMode = async (mode: string) => {
    await page.goto(`/#/${setPath}/${mode}`);
    await expect(page.locator('main')).toBeVisible();
  };

  // Fill in blanks: type in the first blank and check.
  await openMode('blanks');
  const firstBlank = page.getByLabel(/^Blank 1/).first();
  await expect(firstBlank).toBeVisible({ timeout: 15_000 });
  await firstBlank.fill('energy');
  await page.getByRole('button', { name: 'Check answers' }).click();
  await expect(page.getByRole('button', { name: 'Check again' })).toBeVisible({ timeout: 15_000 });

  // Flashcards: flip a card and sort it.
  await openMode('flashcards');
  await page.getByRole('button', { name: 'Flip card' }).click();
  await expect(page.getByText(/Energy of a moving object|Stored energy from position|matter in an object/).first()).toBeVisible();
  await page.getByRole('button', { name: /Good/ }).click();

  // Learn: answer the first question either way it is asked.
  await openMode('learn');
  await expect(page.getByLabel('Learn')).toBeVisible({ timeout: 15_000 });
  const learnWritten = page.locator('.learn .blank-input');
  await expect(page.locator('.learn .opts button').first().or(learnWritten)).toBeVisible({ timeout: 15_000 });
  if (await learnWritten.isVisible()) {
    await learnWritten.fill('Mass');
    await page.getByRole('button', { name: 'Answer' }).click();
  } else {
    await page.locator('.learn .opts button').first().click();
  }
  await expect(page.locator('.learn-feedback')).toBeVisible({ timeout: 15_000 });

  // Test: build a test, answer one item, submit it.
  await openMode('test');
  await page.getByRole('button', { name: 'Start test' }).click();
  const testPaper = page.getByLabel('Practice test');
  await expect(testPaper).toBeVisible({ timeout: 20_000 });
  const typed = testPaper.getByPlaceholder(/^Type the/).first();
  if ((await typed.count()) > 0) await typed.fill('mass');
  else await testPaper.locator('.opt').first().click();
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  const submitAnyway = page.getByRole('button', { name: 'Submit anyway' });
  if (await submitAnyway.isVisible().catch(() => false)) await submitAnyway.click();
  await expect(page.getByLabel('Test result')).toBeVisible({ timeout: 20_000 });

  // Match: pair one term with its definition.
  await openMode('match');
  await page.getByRole('button', { name: 'Start game' }).click();
  await page.locator('.match-tile', { hasText: 'Kinetic energy' }).click();
  await page.locator('.match-tile', { hasText: 'Energy of a moving object' }).click();
  await expect(page.getByText(/1 \/ 6 pairs/)).toBeVisible();

  // Memory: flip a matching pair face up.
  await openMode('memory');
  await page.getByRole('button', { name: 'Start game' }).click();
  const tiles = page.locator('.memory-tile');
  await expect(tiles.first()).toBeVisible();
  const ids = await tiles.evaluateAll((els) => els.map((el) => el.getAttribute('data-card-id')));
  const firstId = ids.find((id) => id && ids.indexOf(id) !== ids.lastIndexOf(id));
  const mate = ids.indexOf(firstId!, ids.indexOf(firstId!) + 1);
  await tiles.nth(ids.indexOf(firstId!)).click();
  await tiles.nth(mate).click();
  await expect(tiles.nth(ids.indexOf(firstId!))).toHaveClass(/is-matched/);

  // Recall: write what is remembered and check it locally.
  await openMode('recall');
  await page.getByRole('button', { name: 'Skip to writing from memory' }).click();
  await page.getByPlaceholder(/Start anywhere/).fill('Kinetic energy is the energy of a moving object. Friction slows moving things. Gravity pulls objects together.');
  await page.getByRole('button', { name: 'Check what I recalled' }).click();
  await expect(page.getByText(/recalled/i).first()).toBeVisible({ timeout: 15_000 });

  // Arcade: start a round and pick an answer before it lands.
  await openMode('arcade');
  await page.getByRole('button', { name: 'Start round' }).click();
  await page.getByRole('button', { name: /^Answer 1:/ }).click();
  await expect(page.locator('.game-feedback')).toBeVisible({ timeout: 15_000 });

  // Blocks: answer a card, then drop the earned piece.
  await openMode('blocks');
  await page.getByRole('button', { name: 'Start game' }).click();
  await page.getByRole('button', { name: /^Answer 1:/ }).click();
  const dropColumn = page.getByRole('button', { name: 'Drop piece in column 1' });
  if (await dropColumn.isVisible().catch(() => false)) await dropColumn.click();
  await expect(page.locator('.blocks .game-score')).toBeVisible();

  // Review renders over the new material.
  await page.goto('/#/review');
  await expect(page.locator('main')).toContainText(/Review|due|Caught up|Nothing/);

  // The saved quiz plays, and the right choice says so.
  await page.goto(`/#/${quizPath}`);
  await page.getByRole('button', { name: 'Start quiz' }).click();
  const rightA = page.locator('.quiz-choice', { hasText: 'Mass and speed' });
  const rightB = page.locator('.quiz-choice', { hasText: 'Stored energy from position' });
  await expect(rightA.or(rightB).first()).toBeVisible({ timeout: 15_000 });
  await (await rightA.isVisible() ? rightA : rightB).click();
  await expect(page.getByText('Right.', { exact: true })).toBeVisible({ timeout: 15_000 });

  // The saved presentation presents: title slide, then Present, then on a slide.
  await page.goto(`/#/${deckPath}`);
  await expect(page.getByText('How moving things carry energy')).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Present', exact: true }).click();
  await expect(page.getByText(/Presenting/)).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('dialog').getByText('Grows with speed squared')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('dialog').getByText("Couldn't draw this graph")).toHaveCount(0);
  await page.keyboard.press('Escape');

  // The saved notes open too.
  await page.goto(`/#/${notePath}`);
  await expect(page.locator('main')).toContainText('Kinetic energy');

  expect(pageErrors).toEqual([]);
});
