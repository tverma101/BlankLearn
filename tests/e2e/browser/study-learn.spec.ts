import { expect, test, type Page } from '@playwright/test';
import { goStudy, expectNoHorizontalScroll, setsRegion } from './helpers';
import { createSetViaHome, definitionForTerm, expectedForPrompt, openMode, openModeSettings, playCount, setHash, silence } from './study-helpers';

// Md shows the plain text, `**` and all, until its renderer loads; compare without emphasis marks.
const promptText = async (page: Page) =>
  (await page.locator('#learn-prompt').innerText()).replace(/\*\*|__/g, '').trim();
const feedback = (page: Page) => page.locator('.play-verdict').first();
/** How many cards stand at a level, as the settings list them. */
async function expectLevel(page: Page, level: string, count: number) {
  const settings = await openModeSettings(page);
  await expect(settings.locator('.learn-levels > div').filter({ hasText: new RegExp(`^${level}`, 'i') }).locator('dd')).toHaveText(String(count));
  await settings.getByRole('button', { name: 'Done', exact: true }).click();
}
const radioGroup = (page: Page) => page.locator('[role="radiogroup"]');

async function answerChoice(page: Page, term: string) {
  const radio = radioGroup(page).locator('[role="radio"]').filter({ hasText: term }).first();
  await expect(radio).toBeVisible();
  await radio.click();
  await expect(feedback(page)).toBeVisible();
}

async function answerWritten(page: Page, text: string) {
  const input = page.locator('.learn .play-input');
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
  await expect(page.locator('.learn-step')).toHaveText(/Pick the term|Type the term/);
}

test.beforeEach(async ({ page }) => {
  await silence(page);
});

test('a fraction imported into Learn requires the entire answer', async ({ page }) => {
  await page.goto('/#/sets');
  const sets = setsRegion(page);
  await sets.getByRole('button', { name: 'Add', exact: true }).click();
  await sets.getByRole('menuitem', { name: 'Import cards' }).click();
  const panel = page.getByRole('region', { name: 'Import cards' });
  await panel.getByLabel('Cards to import').fill('1/2\tCoefficient in the kinetic energy equation for a particle');
  await panel.getByLabel('Title', { exact: true }).fill('Mechanics midterm');
  await panel.getByRole('button', { name: 'Create set with 1 card' }).click();
  await page.waitForURL(/#\/set\//);
  const setId = page.url().match(/#\/set\/([^/]+)/)![1]!;
  await openLearn(page, setId);
  await expect(page.locator('#learn-prompt')).toHaveText('Coefficient in the kinetic energy equation for a particle');
  await answerWritten(page, '1');
  await expect(feedback(page)).toContainText('1/2 was the answer.');
  await continueLearn(page);
  await expect(page.getByRole('heading', { name: 'Round done.' })).toBeVisible();
  await page.getByRole('button', { name: 'Next round' }).click();
  await answerWritten(page, '1/2');
  await expect(feedback(page)).toContainText('Right.');
});

test('a negatively charged ion in Learn cannot lose its charge', async ({ page }) => {
  await page.goto('/#/sets');
  const sets = setsRegion(page);
  await sets.getByRole('button', { name: 'Add', exact: true }).click();
  await sets.getByRole('menuitem', { name: 'Import cards' }).click();
  const panel = page.getByRole('region', { name: 'Import cards' });
  await panel.getByLabel('Cards to import').fill('Cl⁻\tChloride anion in an ionic compound');
  await panel.getByLabel('Title', { exact: true }).fill('Ionic compounds');
  await panel.getByRole('button', { name: 'Create set with 1 card' }).click();
  await page.waitForURL(/#\/set\//);
  const setId = page.url().match(/#\/set\/([^/]+)/)![1]!;
  await openLearn(page, setId);
  await answerWritten(page, 'Cl');
  await expect(feedback(page)).toContainText('Cl⁻ was the answer.');
  await continueLearn(page);
  await page.getByRole('button', { name: 'Next round' }).click();
  await answerWritten(page, 'cl-');
  await expect(feedback(page)).toContainText('Right.');
});

for (const [term, title, definition] of [
  ['DNA', 'Genetics', 'Deoxyribonucleic acid stores hereditary information'],
  ['Pa', 'Mechanics units', 'SI unit of pressure named after Blaise Pascal'],
] as const) {
  test(`Learn accepts ordinary trailing punctuation on neutral ${term}`, async ({ page }) => {
    await page.goto('/#/sets');
    const sets = setsRegion(page);
    await sets.getByRole('button', { name: 'Add', exact: true }).click();
    await sets.getByRole('menuitem', { name: 'Import cards' }).click();
    const panel = page.getByRole('region', { name: 'Import cards' });
    await panel.getByLabel('Cards to import').fill(`${term}\t${definition}`);
    await panel.getByLabel('Title', { exact: true }).fill(title);
    await panel.getByRole('button', { name: 'Create set with 1 card' }).click();
    await page.waitForURL(/#\/set\//);
    const setId = page.url().match(/#\/set\/([^/]+)/)![1]!;
    await openLearn(page, setId);
    await answerWritten(page, term + '-');
    await expect(feedback(page)).toContainText('Right.');
  });
}

test('choice round, then written rounds, until every card is mastered', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await openLearn(page, setId);
  await expect(playCount(page)).toHaveText('1 of 5');
  await expect(page.locator('.learn-step')).toHaveText('Pick the term');
  await expectLevel(page, 'new', 5);

  await finishRound(page);
  await expect(page.locator('.play-missed')).toHaveCount(0);
  await page.getByRole('button', { name: 'Next round' }).click();

  // Round two is typed recall, and the counts have moved to recognised.
  await expect(page.locator('#learn-prompt')).toBeVisible();
  await expect(page.locator('.learn-step')).toHaveText('Type the term');
  await expectLevel(page, 'recognised', 5);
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
  await expect(page.locator('.play-missed')).toContainText(missedTerm);

  await page.getByRole('button', { name: 'Next round' }).click();
  await expect(page.locator('#learn-prompt')).toBeVisible();
  // The missed card is still new, and its prompt returns this round.
  await expectLevel(page, 'new', 1);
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
  await expect(page.locator('.learn-step')).toHaveText('Type the term');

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

test('a set made from a quiz asks its questions, with the quiz’s own choices', async ({ page }) => {
  const now = Date.now();
  const questions = [
    { prompt: 'What symbol starts a single-line comment in Java?', choices: ['/*', '//', '#', '--'], answer: 1, why: 'Double forward slashes // start a single-line comment in Java.' },
    { prompt: 'Which of the following is the correct way to declare a variable in Java?', choices: ['int number = 10;', 'number := 10;', 'let number = 10;', 'var number'], answer: 0, why: 'The type comes before the name.' },
    { prompt: 'What is the entry point of a Java application?', choices: ['The constructor', 'The main method', 'The package line', 'The class name'], answer: 1, why: 'The JVM looks for main and starts there.' },
    { prompt: 'Which keyword defines a class in Java?', choices: ['object', 'struct', 'class', 'type'], answer: 2, why: 'Each class keyword is followed by a name.' }
  ];
  await page.goto('/');
  await page.evaluate(
    ({ now, questions }) => {
      // The set as it was saved from the quiz: the answer and its why on one line.
      const lines = questions.map((q) => `- **${q.prompt}**: ${q.choices[q.answer]} ${q.why}`);
      const quiz = { id: 'quize2e0001', title: 'Java Basics Quiz', folderId: null, questions, createdAt: now, updatedAt: now, best: null, last: null };
      const set = { id: 'javaset1', title: 'Java Basics Quiz', sourceMarkdown: ['# Java Basics Quiz', '', ...lines, ''].join('\n'), difficulty: 45, blankCount: 0, updatedAt: now, score: null };
      localStorage.setItem('blanklearn:quizzes:v1', JSON.stringify([quiz]));
      localStorage.setItem('blanklearn:recent:v1', JSON.stringify([set]));
    },
    { now, questions }
  );
  await page.reload();
  await openMode(page, 'javaset1', 'learn');
  await expect(playCount(page)).toHaveText('1 of 4');
  for (let i = 0; i < questions.length; i += 1) {
    await expect(page.locator('.learn-step')).toHaveText('Pick the answer');
    const prompt = await promptText(page);
    const question = questions.find((q) => q.prompt === prompt)!;
    const options = page.locator('.learn-pick');
    await expect(options).toHaveCount(4);
    expect((await options.locator('.md').allInnerTexts()).map((text) => text.trim()).sort()).toEqual([...question.choices].sort());
    await options.filter({ has: page.getByText(question.choices[question.answer]!, { exact: true }) }).click();
    await expect(feedback(page)).toContainText('Right.');
    await expect(feedback(page)).toContainText(question.why);
    await continueLearn(page);
  }
  await expect(page.getByRole('heading', { name: 'Round done.' })).toBeVisible();
});
