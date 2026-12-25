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

  await page.goto('/#/settings');
  await page.getByRole('button', { name: 'Answers a day: other number' }).click();
  await page.getByRole('spinbutton').fill('5');
  await page.getByRole('button', { name: 'Set', exact: true }).click();
  await expect(page.getByRole('radio', { name: '5', exact: true }).first()).toBeChecked();

  await page.goto('/#/dashboard');
  await expect(statValue(page, 'Today')).toContainText('5/5');
  await expect(page.getByRole('progressbar', { name: 'Daily goal' }).locator('.is-lit')).toHaveCount(10);
});

test('an exam date on the Study page produces a revision plan', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await page.goto(`/${setHash(setId)}`);
  await goStudy(page);
  await page.getByRole('button', { name: 'Set exam date' }).click();
  const calendar = page.getByRole('group', { name: 'Exam date', exact: true });
  // With the keyboard: ten days on from today.
  await calendar.locator('[aria-current="date"]').focus();
  await page.keyboard.press('ArrowDown');
  for (let i = 0; i < 3; i += 1) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  // Picking puts the calendar away; the link has the focus and says how long is left.
  await expect(calendar).toHaveCount(0);
  const link = page.getByRole('button', { name: /^Exam .* 10 days left$/ });
  await expect(link).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(calendar.locator('[aria-pressed="true"]')).toBeVisible();
  await expect(page.locator('.exam-left')).toContainText('10 days left');
  await expect(page.locator('.exam-ok')).toContainText('20 a day is enough.');
});

test('past days cannot be picked, and an exam can be changed and removed on sets and folders (#386)', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await page.goto(`/${setHash(setId)}`);
  await goStudy(page);
  const calendar = page.getByRole('group', { name: 'Exam date', exact: true });
  const picked = page.locator('.exam-day[aria-pressed="true"]');
  // The calendar is put away until it is asked for.
  await expect(calendar).toHaveCount(0);
  await page.getByRole('button', { name: 'Set exam date' }).click();
  await expect(page.getByRole('button', { name: 'Earlier weeks' })).toBeDisabled();
  // Every day before today is off.
  expect(await calendar.locator('button').evaluateAll((days) => days.findIndex((d) => !(d as HTMLButtonElement).disabled) === days.findIndex((d) => d.getAttribute('aria-current') === 'date'))).toBe(true);
  await calendar.locator('[aria-current="date"]').click();
  await expect(calendar).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: /^Exam / }).click();
  await expect(picked).toHaveAttribute('aria-current', 'date');
  await expect(page.locator('.exam-left')).toContainText('Today');
  await page.getByRole('button', { name: 'Remove exam' }).click();
  await expect(page.getByRole('button', { name: 'Set exam date' })).toBeFocused();

  await page.goto(`/${setHash(setId)}`);
  await pickMore(page, 'Photosynthesis basics', 'Move to folder');
  await page.getByLabel('Folder', { exact: true }).selectOption({ label: 'New folder…' });
  await page.getByLabel('New folder name').fill('Biology');
  await page.getByRole('button', { name: 'Create folder' }).click();
  await page.goto('/#/notes');
  await page.getByRole('main').getByRole('button', { name: 'Biology', exact: true }).click();
  await page.getByRole('button', { name: 'Set exam date' }).click();
  // A later page of weeks keeps the choice after a reload, and opens on it.
  await page.getByRole('button', { name: 'Later weeks' }).click();
  const folderCalendar = page.getByRole('group', { name: 'Folder exam date' });
  const later = folderCalendar.locator('button').nth(20);
  const day = await later.getAttribute('data-day');
  await later.click();
  await page.reload();
  await page.getByRole('button', { name: /^Exam / }).click();
  await expect(picked).toHaveAttribute('data-day', day!);
  // The set in it follows the folder's date.
  await page.goto(`/${setHash(setId)}`);
  await goStudy(page);
  await page.getByRole('button', { name: /^Exam / }).click();
  await expect(picked).toHaveAttribute('data-day', day!);
  await expect(page.locator('.exam-left')).toContainText('From Biology');
  await expect(page.getByRole('button', { name: 'Remove exam' })).toHaveCount(0);
});

test('on a phone the exam calendar is a sheet that leaves the page where it was', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 760 });
  const { setId } = await createSetViaHome(page);
  await page.goto(`/${setHash(setId)}`);
  await goStudy(page);
  const link = page.getByRole('button', { name: 'Set exam date' });
  const sheet = page.getByRole('dialog', { name: 'Exam plan' });
  const before = await link.boundingBox();

  // Escape, the close button and the page behind each put it away, and the link has the focus again.
  for (const close of [() => page.keyboard.press('Escape'), () => sheet.getByRole('button', { name: 'Close' }).click(), () => page.mouse.click(195, 20)]) {
    await link.click();
    await expect(sheet).toBeVisible();
    await expect(sheet.locator('[aria-current="date"]')).toBeFocused();
    const box = (await sheet.boundingBox())!;
    expect([box.x, box.width, Math.round(box.y + box.height)]).toEqual([0, 390, 760]);
    await close();
    await expect(sheet).toHaveCount(0);
    await expect(link).toBeFocused();
    expect(await link.boundingBox()).toEqual(before);
  }

  await link.click();
  await sheet.locator('[aria-current="date"]').click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Exam / })).toBeFocused();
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
