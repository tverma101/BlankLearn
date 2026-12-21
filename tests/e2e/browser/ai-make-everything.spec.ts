import { expect, test, type Page } from '@playwright/test';
import { connectMock, MOCK_BASE_URL, openActivity } from './helpers';

/**
 * Ask AI's Study pack tile makes every study type in one job
 * (notes, flashcards, a quiz, a presentation and memory tricks), saved
 * through tools: create_study_packs for the pack, then create_presentation.
 * Every study mode then works on what was made. Browsers run silent.
 */

test.use({ launchOptions: { args: ['--mute-audio'] } });

test('Study pack makes all types in one job, and every mode works on the set', async ({ page, request }) => {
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

  await connectMock(page, 'mock-make');
  await page.goto('/#/ask');
  await page.getByLabel('Message').fill('energy basics');
  await page.getByRole('button', { name: 'Study pack', exact: true }).click();

  // The agent saves the pack with tools, then the presentation, then reports.
  await expect(page.getByText(/Made everything about energy basics/)).toBeVisible({ timeout: 15_000 });
  // What it saved is in the turn's activity sheet.
  const sheet = await openActivity(page);
  await expect(sheet.getByRole('group', { name: /^Done: Create 1 study pack/ })).toBeVisible();
  const deckGroup = sheet.getByRole('group', { name: /^Done: Save presentation/ });
  await expect(deckGroup).toBeVisible();
  const deckHref = await deckGroup.getByRole('link', { name: 'Open' }).getAttribute('href');
  expect(deckHref).toBeTruthy();
  const deckPath = deckHref!.replace('#/', '');

  // The saved items share a folder: its note on Notes, its set and quiz one press away in Study.
  const openSaved = async (name: string): Promise<string> => {
    await page.goto('/#/notes');
    await page.getByRole('list', { name: 'Folders' }).getByRole('button', { name: 'Energy basics', exact: true }).click();
    if (!name.endsWith('notes')) await page.getByRole('button', { name: '1 set and 1 quiz in Study' }).click();
    await page.getByRole('main').getByText(name, { exact: true }).first().click();
    await expect(page).toHaveURL(/#\/(note|set|quiz|deck)\//, { timeout: 15_000 });
    return page.url().split('#/')[1]!;
  };
  const notePath = await openSaved('Energy basics notes');
  const quizPath = await openSaved('Energy basics quiz');
  const setFullPath = await openSaved('Energy basics cards');
  // The set's own path is its first two parts (the mode follows).
  const setPath = setFullPath.split('/').slice(0, 2).join('/');
  const setId = setPath.split('/')[1]!;

  // Three requests made all of it: the pack call, the presentation call, the report.
  const seen = (await (await request.get(`${new URL(MOCK_BASE_URL).origin}/__requests`)).json()) as Array<{
    url: string;
    body?: { model?: string; messages?: Array<{ role?: string; content?: unknown }> };
  }>;
  const makeRequests = seen.filter((entry) => entry.url === '/v1/chat/completions' && entry.body?.model === 'mock-make');
  expect(makeRequests).toHaveLength(3);
  expect(JSON.stringify(makeRequests[0]?.body)).toContain('complete study pack');
  expect(JSON.stringify(makeRequests[0]?.body)).toContain('create_study_packs');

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
  await expect(page.locator('.match-bar')).toContainText(/1 \/ 6/);

  // Match with the tiles face down: flip a matching pair.
  // The rules were read a moment ago, so this round starts by itself.
  await openMode('memory');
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

  // True or false: start a round and judge the first claim.
  await openMode('truefalse');
  await page.getByRole('button', { name: 'Start round' }).click();
  await page.getByRole('group', { name: 'Judge this claim' }).getByRole('button', { name: 'True' }).click();
  // A judged claim shows its stamp, or the round has already moved to the next one.
  await expect(page.locator('.tf-stamp').or(page.getByLabel(/^Claim 2 of/)).first()).toBeVisible({ timeout: 15_000 });

  // Review renders over the new material.
  await page.goto('/#/review');
  await expect(page.locator('main')).toContainText(/Review|due|Caught up|Nothing/);

  // The saved quiz plays, and the right choice says so.
  await page.goto(`/#/${quizPath}`);
  await page.getByRole('button', { name: 'Ready', exact: true }).click();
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

  // The saved notes open too, memory tricks included.
  await page.goto(`/#/${notePath}`);
  await expect(page.locator('main')).toContainText('Kinetic energy');
  await expect(page.locator('main')).toContainText('bowling ball');

  expect(pageErrors).toEqual([]);
});
