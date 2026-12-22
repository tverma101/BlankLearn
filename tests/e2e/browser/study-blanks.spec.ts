import { expect, test, type Page } from '@playwright/test';
import { goStudy } from './helpers';
import { blankInput, createSetViaHome, jsonKeys, openMode, openModeSettings, setHash, silence } from './study-helpers';

async function openBlanks(page: Page, setId: string) {
  await openMode(page, setId, 'blanks');
  await expect(page.locator('.cloze-document .blank-input').first()).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await silence(page);
});

test('a chloride blank requires the charge in the learner’s notes', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Your notes').fill('# Ionic compounds\n\n- **Cl⁻**: the negatively charged chloride ion.\n');
  await page.getByRole('button', { name: 'Create set' }).click();
  await page.waitForURL(/#\/set\//);
  const setId = page.url().match(/#\/set\/([^/]+)/)![1]!;
  await openBlanks(page, setId);
  const input = page.locator('.cloze-document .blank-input');
  await expect(input).toHaveCount(1);
  await input.fill('Cl');
  await page.getByRole('button', { name: 'Check answers' }).click();
  await expect(page.getByRole('heading', { name: '0 of 1 correct' })).toBeVisible();
  await page.getByRole('button', { name: 'Retry 1 missed' }).click();
  await input.fill('cl−');
  await page.getByRole('button', { name: 'Check again' }).click();
  await expect(page.getByRole('heading', { name: '1 of 1 correct' })).toBeVisible();
});

test('right and wrong answers, corrections, and set-page progress', async ({ page }) => {
  const { setId, blankAnswers } = await createSetViaHome(page);
  expect(blankAnswers.length).toBeGreaterThanOrEqual(3);
  const total = blankAnswers.length;
  await openBlanks(page, setId);

  // Fill two blanks correctly, then check the set page progress line.
  await blankInput(page, blankAnswers[0]!.blankId).fill(blankAnswers[0]!.answer);
  await blankInput(page, blankAnswers[1]!.blankId).fill(blankAnswers[1]!.answer);
  await page.goto(`/${setHash(setId)}`);
  await goStudy(page);
  await expect(page.getByText(new RegExp(`2 of ${total} answered`, 'i'))).toBeVisible();

  // Typed answers survive the trip away and back.
  await openBlanks(page, setId);
  await expect(blankInput(page, blankAnswers[0]!.blankId)).toHaveValue(blankAnswers[0]!.answer);

  // Answer the rest, the last one wrong on purpose.
  for (const blank of blankAnswers.slice(2, -1)) {
    await blankInput(page, blank.blankId).fill(blank.answer);
  }
  const wrongBlank = blankAnswers[blankAnswers.length - 1]!;
  await blankInput(page, wrongBlank.blankId).fill('zzz-not-the-answer');
  await page.getByRole('button', { name: 'Check answers' }).click();

  await expect(page.getByRole('heading', { name: new RegExp(`${total - 1} of ${total} correct`) })).toBeVisible();
  // The missed blank shows the expected answer next to it.
  await expect(page.locator(`[data-blank-id="${wrongBlank.blankId}"] .blank-expected`)).toContainText(wrongBlank.answer);
  await expect(blankInput(page, wrongBlank.blankId)).toHaveAttribute('aria-invalid', 'true');
  // A right blank is marked correct in its label.
  const rightLabel = await blankInput(page, blankAnswers[0]!.blankId).getAttribute('aria-label');
  expect(rightLabel).toContain('correct');

  // Retry the missed blank to a full score.
  await page.getByRole('button', { name: 'Retry 1 missed' }).click();
  await blankInput(page, wrongBlank.blankId).fill(wrongBlank.answer);
  await page.getByRole('button', { name: 'Check again' }).click();
  await expect(page.getByRole('heading', { name: new RegExp(`${total} of ${total} correct`) })).toBeVisible();

  await page.goto(`/${setHash(setId)}`);
  await goStudy(page);
  await expect(page.getByText(new RegExp(`last check ${total} of ${total}`, 'i'))).toBeVisible();
});

test('near-miss handling: case, a small typo, and real misses', async ({ page }) => {
  const { setId, blankAnswers } = await createSetViaHome(page);
  const byAnswer = (frag: string) =>
    blankAnswers.find((b) => b.answer.toLowerCase().includes(frag.toLowerCase()));
  const oxygen = byAnswer('oxygen');
  const sunlight = byAnswer('sunlight');
  const stomata = byAnswer('stomata');
  const carbon = byAnswer('carbon');
  expect(oxygen && sunlight && stomata && carbon, 'fixture blanks present').toBeTruthy();
  await openBlanks(page, setId);

  // Different case is still the right answer.
  await blankInput(page, oxygen!.blankId).fill(oxygen!.answer.toLowerCase());
  // One dropped letter in a long token ("sunlight") is a credited typo.
  await blankInput(page, sunlight!.blankId).fill(sunlight!.answer.replace('sunlight', 'sunligt'));
  // A definition fragment instead of the term is a real miss.
  await blankInput(page, stomata!.blankId).fill('plant pores');
  await blankInput(page, carbon!.blankId).fill('banana');
  await page.getByRole('button', { name: 'Check answers' }).click();

  await expect(page.getByRole('heading', { name: /2 of 4 correct/ })).toBeVisible();
  // The typo is credited, with the exact spelling shown.
  await expect(blankInput(page, sunlight!.blankId)).not.toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator(`[data-blank-id="${sunlight!.blankId}"] .blank-expected`)).toContainText('capture sunlight');
  // Wrong answers are marked incorrect with the answer shown.
  await expect(blankInput(page, stomata!.blankId)).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator(`[data-blank-id="${stomata!.blankId}"] .blank-expected`)).toContainText(stomata!.answer);
});

test('hints by difficulty: Gentle shows first letters, Demanding hides them', async ({ page }) => {
  const { setId, blankAnswers } = await createSetViaHome(page);
  await openBlanks(page, setId);
  const oxygen = blankAnswers.find((b) => b.answer.toLowerCase() === 'oxygen');
  expect(oxygen).toBeTruthy();
  // Default (Demanding) shows lengths, not first letters.
  await expect(blankInput(page, oxygen!.blankId)).not.toHaveAttribute('placeholder', /.+/);

  // Click the visible Gentle label (the radio input itself is clipped away).
  const settings = await openModeSettings(page);
  await settings.getByRole('radiogroup', { name: 'Difficulty' }).getByText('Gentle', { exact: true }).click();
  await expect(page.getByRole('radio', { name: 'Gentle' })).toBeChecked();
  // After regenerating at Gentle, blanks hint their first letter.
  await expect
    .poll(async () => {
      const placeholders = await page.locator('.cloze-document .blank-input').evaluateAll((els) =>
        els.map((e) => e.getAttribute('placeholder'))
      );
      return placeholders.some((p) => p !== null && /^[A-Z]…$/.test(p));
    })
    .toBe(true);
});

test('reload keeps typed answers, marks, and set-page progress', async ({ page }) => {
  const { setId, blankAnswers } = await createSetViaHome(page);
  const total = blankAnswers.length;
  await openBlanks(page, setId);
  await blankInput(page, blankAnswers[0]!.blankId).fill(blankAnswers[0]!.answer);
  await blankInput(page, blankAnswers[1]!.blankId).fill('wrong-guess');
  await page.getByRole('button', { name: 'Check answers' }).click();
  await expect(page.getByRole('heading', { name: new RegExp(`1 of ${total} correct`) })).toBeVisible();

  await page.reload();
  await expect(page.locator('.cloze-document .blank-input').first()).toBeVisible();
  await expect(blankInput(page, blankAnswers[0]!.blankId)).toHaveValue(blankAnswers[0]!.answer);
  // Grading marks are progress too: they survive the reload.
  await expect(page.getByRole('heading', { name: new RegExp(`1 of ${total} correct`) })).toBeVisible();

  await page.goto(`/${setHash(setId)}`);
  await goStudy(page);
  await expect(page.getByText(/last check 1 of 4/i)).toBeVisible();
});

test('code and math spans are never blanked', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await openBlanks(page, setId);
  const doc = page.locator('.cloze-document');
  await expect(doc.locator('code')).toContainText('chlorophyll = pigment');
  await expect(doc.locator('code .blank-input')).toHaveCount(0);
  await expect(doc.locator('.katex').first()).toBeVisible();
  await expect(doc.locator('.katex .blank-input')).toHaveCount(0);
  // Bold terms the engine kept stay readable in the text.
  await expect(doc).toContainText('Plants use chlorophyll to');
});

test('the generate response carries no answers', async ({ page }) => {
  const { blankAnswers, generateBody } = await createSetViaHome(page);
  const keys = jsonKeys(generateBody);
  for (const forbidden of ['answer', 'expected', 'correct', 'answerIndex', 'solution']) {
    expect(keys.has(forbidden), `generate response must not contain "${forbidden}"`).toBe(false);
  }
  const cloze = String(generateBody.clozeMarkdown ?? '');
  expect(cloze).toContain('⟦BL');
  for (const blank of blankAnswers) {
    expect(cloze.toLowerCase()).not.toContain(blank.answer.toLowerCase());
  }
});

test('Reset answers keeps typed blanks until the learner confirms', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { setId, blankAnswers } = await createSetViaHome(page);
  await openBlanks(page, setId);
  const first = blankInput(page, blankAnswers[0]!.blankId);
  const second = blankInput(page, blankAnswers[1]!.blankId);
  await first.fill('First answer');
  await second.fill('Second answer');

  const reset = page.getByRole('button', { name: 'Reset answers', exact: true });
  const confirmation = page.getByRole('alertdialog', { name: 'Reset answers?' });
  await openModeSettings(page);
  await reset.click();
  await expect(confirmation).toBeVisible();
  await expect(first).toHaveValue('First answer');
  const cancel = confirmation.getByRole('button', { name: 'Cancel' });
  await expect(cancel).toBeFocused();
  await cancel.click();
  await expect(confirmation).toHaveCount(0);
  await expect(reset).toBeFocused();
  await page.reload();
  await expect(first).toHaveValue('First answer');
  await expect(second).toHaveValue('Second answer');

  await openModeSettings(page);
  await reset.click();
  await confirmation.getByRole('button', { name: 'Clear answers' }).click();
  await expect(first).toHaveValue('');
  await expect(second).toHaveValue('');
  await page.reload();
  await expect(first).toHaveValue('');
  await expect(second).toHaveValue('');
});
