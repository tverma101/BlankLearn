import { expect, test, type Page } from '@playwright/test';
import { expectNoHorizontalScroll, goStudy } from './helpers';
import {
  createSetViaHome,
  definitionForTerm,
  expectedForPrompt,
  jsonKeys,
  openMode,
  setHash,
  silence,
} from './study-helpers';

type PaperQuestion = {
  id: string;
  type: string;
  prompt?: string;
  shown?: string;
  options?: string[];
  prompts?: string[];
  [key: string]: unknown;
};
type Paper = { questions: PaperQuestion[]; [key: string]: unknown };

async function buildTest(page: Page): Promise<Paper> {
  const responsePromise = page.waitForResponse(
    (r) => r.url().includes('/api/test') && r.request().method() === 'POST',
    { timeout: 25_000 }
  );
  await page.getByRole('button', { name: 'Ready' }).click();
  const paper = (await (await responsePromise).json()) as Paper;
  await expect(page.locator('.test-paper .q').first()).toBeVisible();
  return paper;
}

async function openTestOptions(page: Page, setId: string) {
  await openMode(page, setId, 'test');
  await expect(page.getByRole('heading', { name: 'Test', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ready' })).toBeVisible();
}

const block = (page: Page, qid: string) => page.locator(`[data-qid="${qid}"]`);

/** Answer one question correctly from the fixture pairs. Matching also
 *  proves a used letter cannot be picked twice. */
async function answerCorrectly(page: Page, q: PaperQuestion): Promise<void> {
  const el = block(page, q.id);
  if (q.type === 'written') {
    await el.locator('.q-input').fill(expectedForPrompt(q.prompt ?? ''));
  } else if (q.type === 'choice') {
    const expected = expectedForPrompt(q.prompt ?? '');
    await el.locator('[role="radio"]').filter({ hasText: expected }).first().click();
  } else if (q.type === 'true-false') {
    // `prompt` is the side asked; `shown` is the right answer or a distractor.
    // The cloze sentence and definitions ask for a term; with Answer with:
    // Definition, a term asks for its definition.
    const prompt = q.prompt ?? '';
    let answer: string;
    try {
      answer = expectedForPrompt(prompt);
    } catch {
      answer = definitionForTerm(prompt);
    }
    const truth = answer.toLowerCase() === (q.shown ?? '').trim().toLowerCase();
    await el.locator('[role="radio"]').filter({ hasText: truth ? 'True' : 'False' }).first().click();
  } else if (q.type === 'matching') {
    const prompts = q.prompts ?? [];
    const options = q.options ?? [];
    for (let i = 0; i < prompts.length; i++) {
      const term = expectedForPrompt(prompts[i]!);
      const letterIndex = options.findIndex((o) => o.toLowerCase() === term.toLowerCase());
      expect(letterIndex, `matching option for ${term}`).toBeGreaterThanOrEqual(0);
      const select = el.getByLabel(`Answer for item ${i + 1}`);
      await select.selectOption(String(letterIndex));
      if (i === 0 && prompts.length > 1) {
        // The letter just used is disabled in the next row's select.
        const reused = el.getByLabel(`Answer for item 2`).locator(`option[value="${letterIndex}"]`);
        expect(await reused.evaluate((o) => (o as HTMLOptionElement).disabled)).toBe(true);
      }
    }
  } else {
    throw new Error(`unknown question type ${q.type}`);
  }
}

async function answerAll(page: Page, paper: Paper, missWrittenId?: string) {
  for (const q of paper.questions) {
    if (q.id === missWrittenId) {
      await block(page, q.id).locator('.q-input').fill('banana');
    } else {
      await answerCorrectly(page, q);
    }
  }
}

const answeredCounter = (page: Page, total: number) =>
  page.locator('.play-count', { hasText: `${total} of ${total} answered` });

const resultText = (page: Page) => page.locator('.test-result');

test.beforeEach(async ({ page }) => {
  await silence(page);
});

test('every question type answered correctly scores full marks', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await openTestOptions(page, setId);
  const paper = await buildTest(page);
  const types = new Set(paper.questions.map((q) => q.type));
  expect(types).toContain('matching');

  await answerAll(page, paper);
  await expect(answeredCounter(page, paper.questions.length)).toBeVisible();
  await page.getByRole('button', { name: 'Hand in', exact: true }).click();
  await expect(resultText(page)).toContainText(`${paper.questions.length} of ${paper.questions.length} correct`);

  // The Study page shows the set's best percentage.
  await page.goto(`/${setHash(setId)}`);
  await goStudy(page);
  await expect(page.locator('.mode-card-stat').filter({ hasText: 'best 100%' })).toBeVisible();
});

test('a wrong written answer gets its correction, then Retake missed fixes it', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await openTestOptions(page, setId);
  const paper = await buildTest(page);
  const miss = paper.questions.find((q) => q.type === 'written');
  expect(miss, 'a written question to miss on purpose').toBeTruthy();

  await answerAll(page, paper, miss!.id);
  await page.getByRole('button', { name: 'Hand in', exact: true }).click();
  await expect(resultText(page)).toContainText(`${paper.questions.length - 1} of ${paper.questions.length} correct`);

  // The missed question shows its expected answer.
  const missedBlock = block(page, miss!.id);
  await expect(missedBlock).toHaveClass(/is-incorrect/);
  await expect(missedBlock.locator('.q-feedback')).toContainText(expectedForPrompt(miss!.prompt ?? ''));

  // Retake only the missed question and answer it right.
  const retakePromise = page.waitForResponse(
    (r) => r.url().includes('/api/test') && r.request().method() === 'POST',
    { timeout: 25_000 }
  );
  await page.getByRole('button', { name: 'Retake missed' }).click();
  const retake = (await (await retakePromise).json()) as Paper;
  expect(retake.questions).toHaveLength(1);
  await answerAll(page, retake);
  await page.getByRole('button', { name: 'Hand in', exact: true }).click();
  await expect(resultText(page)).toContainText(`1 of 1 correct`);
  await expect(resultText(page)).toContainText('(retake)');
});

test('options: types filter and Answer-with choice shape the paper', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await openTestOptions(page, setId);
  await page.getByRole('button', { name: 'Settings', exact: true }).last().click();
  const typesGroup = page.getByRole('group', { name: 'Question types' });
  for (const label of ['Multiple choice', 'True / false', 'Matching']) {
    await typesGroup.getByRole('button', { name: label }).click();
    await expect(typesGroup.getByRole('button', { name: label })).toHaveAttribute('aria-pressed', 'false');
  }
  await expect(typesGroup.getByRole('button', { name: 'Written' })).toHaveAttribute('aria-pressed', 'true');

  const answerWith = page.getByRole('group', { name: 'Answer with' });
  await answerWith.getByRole('button', { name: 'Definition' }).click();
  await expect(answerWith.getByRole('button', { name: 'Definition' })).toHaveAttribute('aria-pressed', 'true');

  const paper = await buildTest(page);
  expect(paper.questions.length).toBeGreaterThan(0);
  expect(paper.questions.every((q) => q.type === 'written')).toBe(true);
  // Definition-answer papers ask learners to type definitions. The cloze card
  // can only be answered with its term, so check a term-and-definition card.
  const pairQuestion = paper.questions.find((q) => !(q.prompt ?? '').includes('Plants use'));
  expect(pairQuestion).toBeDefined();
  await expect(block(page, pairQuestion!.id).locator('.q-input')).toHaveAttribute('placeholder', /definition/);
});

test('the test paper response contains no answers before grading', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await openTestOptions(page, setId);
  const paper = await buildTest(page);

  const keys = jsonKeys(paper);
  for (const forbidden of ['answer', 'expected', 'correct', 'answerIndex', 'correctIndex', 'solution']) {
    expect(keys.has(forbidden), `paper must not contain "${forbidden}"`).toBe(false);
  }
  for (const q of paper.questions) {
    if (q.type === 'written') {
      const expected = expectedForPrompt(q.prompt ?? '');
      expect(JSON.stringify(q).toLowerCase()).not.toContain(expected.toLowerCase());
    }
    if (q.type === 'choice') {
      // Options may show the terms, but nothing marks which one is right.
      expect((q.options ?? []).some((o) => o.toLowerCase() === expectedForPrompt(q.prompt ?? '').toLowerCase())).toBe(true);
    }
  }
});

test('phone width: a full test can be answered with no sideways scroll', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { setId } = await createSetViaHome(page);
  await openTestOptions(page, setId);
  const paper = await buildTest(page);
  await expectNoHorizontalScroll(page, 'Test paper');
  await answerAll(page, paper);
  await expectNoHorizontalScroll(page, 'Test answered');
  await page.getByRole('button', { name: 'Hand in', exact: true }).click();
  await expect(resultText(page)).toContainText(`${paper.questions.length} of ${paper.questions.length} correct`);
  await expectNoHorizontalScroll(page, 'Test results');
});
