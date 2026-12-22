import { expect, test, type Page } from '@playwright/test';
import { goStudy, pickMore } from './helpers';
import { NOTES, createSetViaHome, expectedForPrompt, openMode, openModeSettings, setHash, silence } from './study-helpers';

/** Answer one full Learn choice round correctly (5 checked answers today). */
async function answerLearnChoiceRound(page: Page) {
  for (let i = 0; i < 5; i++) {
    const prompt = (await page.locator('#learn-prompt').innerText()).trim();
    const expected = expectedForPrompt(prompt);
    await page.locator('[role="radiogroup"] [role="radio"]').filter({ hasText: expected }).first().click();
    await expect(page.locator('.play-verdict')).toContainText('Right.');
    await page.getByRole('button', { name: /Continue/ }).click();
  }
  await expect(page.getByRole('heading', { name: 'Round done.' })).toBeVisible();
}

const statValue = (page: Page, label: string) => page.locator(`dt:text-is("${label}") + dd`);

test.beforeEach(async ({ page }) => {
  await silence(page);
});

test('dashboard reflects today answers, the streak, and daily-goal progress', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await openMode(page, setId, 'learn');
  await expect(page.locator('#learn-prompt')).toBeVisible();
  await answerLearnChoiceRound(page);

  await page.goto('/#/dashboard');
  await expect(statValue(page, 'Today')).toContainText('5');
  await expect(statValue(page, 'Today')).toContainText('/20');
  await expect(statValue(page, 'Streak')).toContainText('1');
  await expect(statValue(page, 'Streak')).toContainText('day');
  await expect(page.getByRole('region', { name: 'Memorized' }).getByRole('button', { name: /^Photosynthesis basics/ })).toContainText('0 of 5');
  const goal = page.getByRole('progressbar', { name: 'Daily goal' });
  await expect(goal).toHaveAttribute('aria-valuenow', '5');
  await expect(goal).toHaveAttribute('aria-valuemax', '20');
});

test('raising the daily goal in Settings is reflected on the dashboard', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await openMode(page, setId, 'learn');
  await expect(page.locator('#learn-prompt')).toBeVisible();
  await answerLearnChoiceRound(page);

  await page.goto('/#/settings/study');
  const goalInput = page.locator('#daily-goal');
  await expect(goalInput).toBeVisible();
  await goalInput.fill('5');
  await page.locator('form:has(#daily-goal)').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('main')).toContainText('Daily goal set to 5 answers.');

  await page.goto('/#/dashboard');
  await expect(statValue(page, 'Today')).toContainText('5/5');
  await expect(page.getByRole('progressbar', { name: 'Daily goal' }).locator('.is-lit')).toHaveCount(10);
});

test('an exam date on the Study page produces a revision plan', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await page.goto(`/${setHash(setId)}`);
  await goStudy(page);
  const examDate = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
  await page.getByRole('button', { name: 'Set exam date' }).click();
  await page.getByLabel('Exam date', { exact: true }).fill(examDate);
  await expect(page.locator('.exam-ok')).toContainText(/\/day average/);
});

test('past exam dates are rejected on sets and folders (#386)', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await page.goto(`/${setHash(setId)}`);
  await goStudy(page);
  const date = page.getByLabel('Exam date', { exact: true });
  // The date is put away until it is asked for.
  await expect(date).toHaveCount(0);
  await page.getByRole('button', { name: 'Set exam date' }).click();
  await date.fill('2020-01-01');
  await expect(date).toHaveValue('');
  await expect(page.getByRole('alert')).toContainText('Choose today or a future exam date.');
  const today = await date.getAttribute('min');
  expect(today).toBeTruthy();
  await date.fill(today!);
  await page.reload();
  await page.getByRole('button', { name: /^Exam / }).click();
  await expect(date).toHaveValue(today!);
  await date.fill('');

  await page.goto(`/${setHash(setId)}`);
  await pickMore(page, 'Photosynthesis basics', 'Move to folder');
  await page.getByLabel('Folder', { exact: true }).selectOption({ label: 'New folder…' });
  await page.getByLabel('New folder name').fill('Biology');
  await page.getByRole('button', { name: 'Create folder' }).click();
  await page.goto('/#/notes');
  await page.getByRole('main').getByRole('button', { name: 'Biology', exact: true }).click();
  const folderDate = page.getByLabel('Folder exam date');
  await page.getByRole('button', { name: 'Set exam date' }).click();
  await folderDate.fill('2020-01-01');
  await expect(folderDate).toHaveValue('');
  await expect(page.getByRole('alert')).toContainText('Choose today or a future exam date.');
  await page.reload();
  await page.getByRole('button', { name: 'Set exam date' }).click();
  await expect(folderDate).toHaveValue('');
  await page.goto(`/${setHash(setId)}`);
  await goStudy(page);
  await page.getByRole('button', { name: 'Set exam date' }).click();
  await expect(date).toHaveValue('');
  await expect(page.getByText(/Exam day has arrived/)).toHaveCount(0);
});

test('the difficulty choice persists into the blanks hints', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await openMode(page, setId, 'blanks');
  await expect(page.locator('.cloze-document .blank-input').first()).toBeVisible();
  const settings = await openModeSettings(page);
  await settings.getByText('Gentle', { exact: true }).click();
  await expect(page.getByRole('radio', { name: 'Gentle' })).toBeChecked();

  const hasFirstLetterHint = async (): Promise<boolean> => {
    const placeholders = await page.locator('.cloze-document .blank-input').evaluateAll((els) =>
      els.map((e) => e.getAttribute('placeholder'))
    );
    return placeholders.some((p) => p !== null && /^[A-Z]…$/.test(p));
  };
  await expect.poll(hasFirstLetterHint).toBe(true);

  await page.reload();
  await expect(page.locator('.cloze-document .blank-input').first()).toBeVisible();
  await openModeSettings(page);
  await expect(page.getByRole('radio', { name: 'Gentle' })).toBeChecked();
  await expect.poll(hasFirstLetterHint).toBe(true);
});
