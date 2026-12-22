import { expect, test } from '@playwright/test';

test('a quiz’s literal code stays case-sensitive in Learn and Practice Test', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/#/sets');
  const main = page.getByRole('main');
  await main.getByRole('button', { name: 'Add', exact: true }).click();
  await main.getByRole('menu', { name: 'Add' }).getByRole('menuitem', { name: 'Quiz', exact: true }).click();
  await page.getByLabel('Quiz title').fill('Java method names');
  await page.getByLabel('Quiz title').press('Enter');
  await page.getByLabel('Prompt for question 1').fill('Exact lowercase Java entry-point method name?');
  await page.getByLabel('Choice 1 for question 1').fill('`main`');
  await page.getByLabel('Choice 2 for question 1').fill('`run`');
  await page.getByRole('button', { name: 'Add choice' }).click();
  await page.getByLabel('Choice 3 for question 1').fill('`start`');
  await page.getByLabel('Why for question 1').fill('The JVM looks for a method with this exact name.');
  await page.getByRole('button', { name: 'Save questions' }).click();
  await expect(page.getByText('Quiz saved.')).toBeVisible();

  await page.goto('/#/study');
  await page.getByRole('button', { name: /Learn.*Short rounds/ }).click();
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

  await page.goto('/#/study');
  await page.getByRole('button', { name: /Test.*A practice test/ }).click();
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
  await page.goto('/#/sets');
  const main = page.getByRole('main');
  await main.getByRole('button', { name: 'Add', exact: true }).click();
  await main.getByRole('menu', { name: 'Add' }).getByRole('menuitem', { name: 'Quiz', exact: true }).click();
  await page.getByLabel('Quiz title').fill('Shell history');
  await page.getByLabel('Quiz title').press('Enter');
  await page.getByLabel('Prompt for question 1').fill('Historical shell substitution syntax for the date command?');
  // The double-backtick Markdown delimiters contain real single backticks.
  await page.getByLabel('Choice 1 for question 1').fill('`` `date` ``');
  await page.getByLabel('Choice 2 for question 1').fill('$(date)');
  await page.getByRole('button', { name: 'Add choice' }).click();
  await page.getByLabel('Choice 3 for question 1').fill('date()');
  await page.getByRole('button', { name: 'Save questions' }).click();
  await expect(page.getByText('Quiz saved.')).toBeVisible();
  await page.goto('/#/study');
  await page.getByRole('button', { name: /Learn.*Short rounds/ }).click();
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

  await page.goto('/#/study');
  await page.getByRole('button', { name: /Test.*A practice test/ }).click();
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
