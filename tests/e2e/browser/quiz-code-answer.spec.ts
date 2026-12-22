import { expect, test, type Page } from '@playwright/test';
import { openMode } from './study-helpers';

const SET_ID = 'quizcopy1';

/** Quizzes are no longer turned into cards, but sets saved from them before keep asking their questions. The first choice is right. */
async function openQuizSet(page: Page, mode: 'learn', quiz: { title: string; prompt: string; choices: string[]; why: string }): Promise<void> {
  await page.goto('/');
  await page.evaluate(
    ({ id, title, prompt, choices, why }) => {
      const answer = [choices[0], why].filter(Boolean).join(' ');
      const saved = { id: 'quize2e0001', title, folderId: null, questions: [{ prompt, choices, answer: 0, why }], createdAt: 1, updatedAt: 1, best: null, last: null };
      const set = { id, title, sourceMarkdown: `# ${title}\n\n- **${prompt}**: ${answer}\n`, difficulty: 45, blankCount: 0, updatedAt: 1, score: null };
      localStorage.setItem('blanklearn:quizzes:v1', JSON.stringify([saved]));
      localStorage.setItem('blanklearn:recent:v1', JSON.stringify([set]));
    },
    { id: SET_ID, ...quiz }
  );
  await page.reload();
  await openMode(page, SET_ID, mode);
}

test('a quiz’s literal code stays case-sensitive in Learn and Practice Test', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await openQuizSet(page, 'learn', {
    title: 'Java method names',
    prompt: 'Exact lowercase Java entry-point method name?',
    choices: ['`main`', '`run`', '`start`'],
    why: 'The JVM looks for a method with this exact name.'
  });
  await expect(page.locator('#learn-prompt')).toHaveText('Exact lowercase Java entry-point method name?');
  await page.locator('.learn-pick').filter({ has: page.getByText('main', { exact: true }) }).click();
  await expect(page.locator('.play-verdict')).toContainText('Right.');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Next round' }).click();
  const written = page.locator('.learn .play-input');
  await written.fill('Main');
  await written.press('Enter');
  await expect(page.locator('.play-verdict')).not.toContainText('Right.');
  await expect(page.locator('.play-verdict')).toContainText('main');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Next round' }).click();
  await written.fill('main');
  await written.press('Enter');
  await expect(page.locator('.play-verdict')).toContainText('Right.');

  await openMode(page, SET_ID, 'test');
  await page.getByRole('button', { name: 'Settings', exact: true }).last().click();
  const types = page.getByRole('group', { name: 'Question types' });
  for (const type of ['Multiple choice', 'True / false']) {
    await types.getByRole('button', { name: type }).click();
  }
  await page.getByRole('button', { name: 'Ready' }).click();
  const field = page.locator('.test-paper .q-input');
  await field.fill('Main');
  await page.getByRole('button', { name: 'Hand in', exact: true }).click();
  await expect(page.locator('.test-result')).toContainText('0 of 1 correct');
  await page.getByRole('button', { name: 'Retake missed' }).click();
  await field.fill('main');
  await page.getByRole('button', { name: 'Hand in', exact: true }).click();
  await expect(page.locator('.test-result')).toContainText('1 of 1 correct');
});

test('a code span can contain literal backticks and Learn accepts those exact characters', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  // The double-backtick Markdown delimiters contain real single backticks.
  await openQuizSet(page, 'learn', {
    title: 'Shell history',
    prompt: 'Historical shell substitution syntax for the date command?',
    choices: ['`` `date` ``', '$(date)', 'date()'],
    why: ''
  });
  // Wait for the Markdown renderer to show the literal syntax.
  await page.locator('.learn-pick').filter({ has: page.locator('code').filter({ hasText: /^`date`$/ }) }).click();
  await expect(page.locator('.play-verdict')).toContainText('Right.');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Next round' }).click();
  const written = page.locator('.learn .play-input');
  await written.fill('date');
  await written.press('Enter');
  await expect(page.locator('.play-verdict')).not.toContainText('Right.');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Next round' }).click();
  await written.fill('`date`');
  await written.press('Enter');
  await expect(page.locator('.play-verdict')).toContainText('Right.');

  await openMode(page, SET_ID, 'test');
  await page.getByRole('button', { name: 'Settings', exact: true }).last().click();
  const types = page.getByRole('group', { name: 'Question types' });
  for (const type of ['Multiple choice', 'True / false']) await types.getByRole('button', { name: type }).click();
  await page.getByRole('button', { name: 'Ready' }).click();
  const field = page.locator('.test-paper .q-input');
  await field.fill('date');
  await page.getByRole('button', { name: 'Hand in', exact: true }).click();
  await expect(page.locator('.test-result')).toContainText('0 of 1 correct');
  await page.getByRole('button', { name: 'Retake missed' }).click();
  await field.fill('`date`');
  await page.getByRole('button', { name: 'Hand in', exact: true }).click();
  await expect(page.locator('.test-result')).toContainText('1 of 1 correct');
});
