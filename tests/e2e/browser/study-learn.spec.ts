import { expect, test, type Page } from '@playwright/test';
import { goStudy, expectNoHorizontalScroll } from './helpers';
import { createSetViaHome, definitionForTerm, expectedForPrompt, openMode, setHash, silence } from './study-helpers';

// Md shows the plain text, `**` and all, until its renderer loads; compare without emphasis marks.
const promptText = async (page: Page) =>
  (await page.locator('#learn-prompt').innerText()).replace(/\*\*|__/g, '').trim();
const feedback = (page: Page) => page.locator('.learn-feedback').first();
const radioGroup = (page: Page) => page.locator('[role="radiogroup"]');

async function answerChoice(page: Page, term: string) {
  const radio = radioGroup(page).locator('[role="radio"]').filter({ hasText: term }).first();
  await expect(radio).toBeVisible();
  await radio.click();
  await expect(feedback(page)).toBeVisible();
}

async function answerWritten(page: Page, text: string) {
  const input = page.locator('.learn-written .learn-input');
  await expect(input).toBeVisible();
  await input.fill(text);
  await page.keyboard.press('Enter');
  await expect(feedback(page)).toBeVisible();
}

async function continueLearn(page: Page) {
  await page.getByRole('button', { name: /Continue/ }).click();
}

async function answerCurrent(page: Page, wrong = false) {
  const prompt = await promptText(page);
  const expected = expectedForPrompt(prompt);
  if (await radioGroup(page).isVisible().catch(() => false)) {
    if (wrong) {
      const others = radioGroup(page).locator('[role="radio"]').filter({ hasNotText: expected });
      await others.first().click();
    } else {
      await answerChoice(page, expected);
    }
  } else {
    await answerWritten(page, wrong ? 'not the term at all' : expected);
  }
  return { prompt, expected };
}

/** Answer questions until the round finishes; returns the prompts seen. */
async function finishRound(page: Page, opts: { missFirst?: boolean } = {}): Promise<string[]> {
  const seen: string[] = [];
  for (let guard = 0; guard < 12; guard++) {
    if (await page.getByRole('heading', { name: 'Round done.' }).isVisible().catch(() => false)) break;
    const { prompt } = await answerCurrent(page, opts.missFirst === true && seen.length === 0);
    seen.push(prompt);
    await continueLearn(page);
  }
  await expect(page.getByRole('heading', { name: 'Round done.' })).toBeVisible();
  return seen;
}

async function openLearn(page: Page, setId: string) {
  await openMode(page, setId, 'learn');
  await expect(page.locator('#learn-prompt')).toBeVisible();
  await expect(page.getByText(/Pick the term|Type the term/)).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await silence(page);
});

test('choice round, then written rounds, until every card is mastered', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await openLearn(page, setId);
  await expect(page.getByText(/1 \/ 5 · Pick the term/)).toBeVisible();
  await expect(page.locator('.level-labels')).toContainText('new 5');

  await finishRound(page);
  await expect(page.locator('.learn-missed')).toHaveCount(0);
  await page.getByRole('button', { name: 'Next round' }).click();

  // Round two is typed recall, and the counts have moved to recognised.
  await expect(page.locator('#learn-prompt')).toBeVisible();
  await expect(page.getByText(/Type the term/)).toBeVisible();
  await expect(page.locator('.level-labels')).toContainText('recognised 5');
  await finishRound(page);
  await page.getByRole('button', { name: 'Next round' }).click();

  await expect(page.locator('#learn-prompt')).toBeVisible();
  await finishRound(page);
  await page.getByRole('button', { name: 'Next round' }).click();
  await expect(page.getByRole('heading', { name: 'All 5 cards mastered.' })).toBeVisible();

  // The set page progress line agrees.
  await page.goto(`/${setHash(setId)}`);
  await goStudy(page);
  await expect(page.getByText('5 OF 5 MASTERED')).toBeVisible();
});

test('a missed card comes back in the next round', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await openLearn(page, setId);
  const seen = await finishRound(page, { missFirst: true });
  expect(seen.length).toBeGreaterThan(1);
  const missedTerm = expectedForPrompt(seen[0]!);
  await expect(page.locator('.learn-missed')).toContainText(missedTerm);

  await page.getByRole('button', { name: 'Next round' }).click();
  await expect(page.locator('#learn-prompt')).toBeVisible();
  // The missed card is still new, and its prompt returns this round.
  await expect(page.locator('.level-labels')).toContainText('new 1');
  const round2: string[] = [];
  for (let guard = 0; guard < 12; guard++) {
    if (await page.getByRole('heading', { name: 'Round done.' }).isVisible().catch(() => false)) break;
    round2.push((await promptText(page)).trim());
    await answerCurrent(page);
    await continueLearn(page);
  }
  expect(round2).toContain(seen[0]);
});

test('keyboard: digits pick a choice, arrows move focus without answering', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await openLearn(page, setId);
  const prompt = await promptText(page);
  const expected = expectedForPrompt(prompt);
  const options = await radioGroup(page).locator('[role="radio"]').evaluateAll((els) =>
    els.map((e) => e.textContent ?? '')
  );
  const correctIndex = options.findIndex((o) => o.toLowerCase().includes(expected.toLowerCase()));
  expect(correctIndex, 'correct option listed').toBeGreaterThanOrEqual(0);

  // Arrows only move focus between options; nothing is graded yet.
  const first = radioGroup(page).locator('[role="radio"]').first();
  await first.focus();
  await page.keyboard.press('ArrowDown');
  await expect(feedback(page)).toHaveCount(0);
  const focusedText = await page.evaluate(() => document.activeElement?.textContent ?? '');
  expect(focusedText).toContain(options[1]!.replace(/\s+/g, ' ').trim().slice(0, 12).split(' ')[0]!);

  // The number key grades that option at once.
  await page.keyboard.press(String(correctIndex + 1));
  await expect(feedback(page)).toContainText('Right.');
});

test('a one-letter typo in a written answer is credited as close', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await openLearn(page, setId);
  await finishRound(page);
  await page.getByRole('button', { name: 'Next round' }).click();
  await expect(page.getByText(/Type the term/)).toBeVisible();

  const targetPrompt = definitionForTerm('Chloroplast');
  let guard = 0;
  while (guard++ < 12) {
    const prompt = await promptText(page);
    if (prompt.trim().toLowerCase() === targetPrompt.toLowerCase()) {
      await answerWritten(page, 'Chloroplas');
      await expect(feedback(page)).toContainText('Right, with a typo.');
      await expect(feedback(page)).toContainText('Chloroplast');
      return;
    }
    await answerCurrent(page);
    await continueLearn(page);
  }
  throw new Error('Chloroplast prompt never appeared in the written round');
});

test('phone width: Learn choice round is usable with no sideways scroll', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { setId } = await createSetViaHome(page);
  await openLearn(page, setId);
  await expectNoHorizontalScroll(page, 'Learn choice round');
  const prompt = await promptText(page);
  await answerChoice(page, expectedForPrompt(prompt));
  await expect(feedback(page)).toContainText(/Right\.|was the answer/);
  await expectNoHorizontalScroll(page, 'Learn after answering');
});
