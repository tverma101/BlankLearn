import { expect, test, type Page } from '@playwright/test';
import { goStudy, expectNoHorizontalScroll, setsRegion } from './helpers';
import { createSetViaHome, openMode, openModeSettings, playCount as flashCount, setHash, setModeOption, silence, spokenTexts } from './study-helpers';

const announce = (page: Page) => page.locator('[data-testid="flash-announce"]');
const flashCard = (page: Page) => page.locator('button.flash-card');

async function openFlashcards(page: Page, setId: string) {
  await openMode(page, setId, 'flashcards');
  await expect(flashCard(page)).toBeVisible();
}

async function rate(page: Page, name: RegExp) {
  await page.getByRole('button', { name }).click();
}

test.beforeEach(async ({ page }) => {
  await silence(page);
});

test('flip by click and by Space shows the other side', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await openFlashcards(page, setId);
  const front = (await announce(page).innerText()).trim();
  await flashCard(page).click();
  // The other side goes on as the card stands edge on.
  await expect(announce(page)).not.toHaveText(front);
  const back = (await announce(page).innerText()).trim();
  // The back face shows the answer text on the card itself.
  await expect(flashCard(page)).toContainText(/chlorophyll|Glucose|Oxygen|Stomata|Chloroplast/);
  expect(back.split(': ').slice(1).join(': ')).toMatch(/chlorophyll|Glucose|Oxygen|Stomata|Chloroplast/);

  // Space on the focused card flips it back (native button activation).
  await page.keyboard.press(' ');
  await expect(announce(page)).toHaveText(new RegExp(front.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('sorting a pass: Again, Good, done summary, study-the-rest, set-page progress', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await openFlashcards(page, setId);
  await expect(flashCount(page)).toHaveText('1 of 5');

  // First card: still learning. The rest: known.
  await flashCard(page).click();
  await rate(page, /Again/);
  await expect(flashCount(page)).toHaveText('2 of 5');
  for (let i = 0; i < 4; i++) {
    await flashCard(page).click();
    await rate(page, /Good/);
  }
  await expect(page.getByRole('heading', { name: /Pass done: 4 known, 1 still learning/ })).toBeVisible();

  // The set page counts the known cards.
  await page.goto(`/${setHash(setId)}`);
  await goStudy(page);
  await expect(page.getByText(/4 of 5 known/i)).toBeVisible();

  // Reopening shows the done summary; study just the still-learning card.
  // The deck stays whole (known cards stay sorted), so the count keeps its
  // deck position and the one remaining card is the missed cloze card.
  await openMode(page, setId, 'flashcards');
  await expect(page.getByRole('heading', { name: /Pass done/ })).toBeVisible();
  await page.getByRole('button', { name: /Study the 1 still learning/ }).click();
  await expect(flashCard(page)).toBeVisible();
  await flashCard(page).click();
  await expect(announce(page)).toContainText('answer: chlorophyll');
  await rate(page, /Good/);
  await expect(page.getByRole('heading', { name: /Pass done: 5 known, 0 still learning/ })).toBeVisible();

  await page.goto(`/${setHash(setId)}`);
  await goStudy(page);
  await expect(page.getByText(/5 of 5 known/i)).toBeVisible();
});

test('keyboard rating: 3 rates, z undoes, s stars', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await openFlashcards(page, setId);
  await flashCard(page).click();
  await page.keyboard.press('3');
  await expect(flashCount(page)).toHaveText('2 of 5');
  await page.waitForTimeout(300);
  // Rating again from the keyboard, without clicking anything first.
  await flashCard(page).click();
  await page.keyboard.press('1');
  await expect(flashCount(page)).toHaveText('3 of 5');
  await page.waitForTimeout(300);
  // Undo brings the last card back.
  await page.keyboard.press('z');
  await expect(flashCount(page)).toHaveText('2 of 5');
  // The shortcut listener re-registers after each sort changes the card;
  // give it a beat so the next key press is not racing the effect.
  await page.waitForTimeout(300);
  // Star the current card from the keyboard (flip first, as a learner would).
  await flashCard(page).click();
  await page.waitForTimeout(300);
  await page.keyboard.press('s');
  await expect(page.getByRole('button', { name: 'Star this card' })).toHaveAttribute('aria-pressed', 'true');
});

test('starred-only filter shows just the starred card', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await openFlashcards(page, setId);
  // With no star yet there is nothing to narrow the deck to.
  const settings = await openModeSettings(page);
  await expect(settings.getByRole('button', { name: 'Starred 0' })).toBeDisabled();
  await settings.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByRole('button', { name: 'Star this card' }).click();
  // The set's own card list shows the star too.
  await page.goto(`/${setHash(setId)}`);
  await expect(page.locator('.card-tile').getByRole('button', { name: /^Star /, pressed: true })).toHaveCount(1);
  await openFlashcards(page, setId);
  await setModeOption(page, 'Cards', 'Starred 1');
  await expect(flashCount(page)).toHaveText('1 of 1');
  // Switching back restores the full deck.
  await setModeOption(page, 'Cards', 'All 5');
  await expect(flashCount(page)).toHaveText(/of 5/);
});

test('front and starred filter survive reload and returning to Flashcards', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await openFlashcards(page, setId);
  await page.getByRole('button', { name: 'Star this card' }).click();
  await setModeOption(page, 'Cards', 'Starred 1');
  await setModeOption(page, 'Front', 'Definition');

  const checkPrefs = async () => {
    await expect(flashCount(page)).toHaveText('1 of 1');
    const settings = await openModeSettings(page);
    await expect(settings.getByRole('button', { name: 'Starred 1' })).toHaveAttribute('aria-pressed', 'true');
    await expect(settings.getByRole('button', { name: 'Definition', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await settings.getByRole('button', { name: 'Done', exact: true }).click();
  };
  await page.reload();
  await checkPrefs();
  await page.goto(`/${setHash(setId)}`);
  await openFlashcards(page, setId);
  await checkPrefs();

  await setModeOption(page, 'Cards', 'All 5');
  await setModeOption(page, 'Front', 'Term');
  await page.reload();
  const settings = await openModeSettings(page);
  await expect(settings.getByRole('button', { name: 'All 5' })).toHaveAttribute('aria-pressed', 'true');
  await expect(settings.getByRole('button', { name: 'Term', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('Listen records a speak() call for the showing side', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await openFlashcards(page, setId);
  const shownText = (await announce(page).innerText()).split(': ').slice(1).join(': ').trim();
  await page.getByRole('button', { name: 'Listen', exact: true }).click();
  await expect.poll(async () => (await spokenTexts(page)).length).toBeGreaterThan(0);
  const spoken = await spokenTexts(page);
  expect(spoken[0]).toBe(shownText);
});

test('Spell mode speaks the term and grades the typing', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' }).catch(() => undefined);
  const { setId } = await createSetViaHome(page);
  await openFlashcards(page, setId);
  await setModeOption(page, 'Practise', 'Spell');
  const input = page.locator('#spell-input');
  await expect(input).toBeFocused();
  // Entering Spell speaks the answer side aloud (recorded, never heard).
  await expect.poll(async () => (await spokenTexts(page)).length).toBeGreaterThan(0);
  const heard = (await spokenTexts(page)).at(-1) ?? '';
  await page.keyboard.type('definitely-not-it');
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await expect(page.locator('.play-verdict')).toContainText('The');
  expect(heard.length).toBeGreaterThan(0);
  await expect(page.getByRole('button', { name: 'Next' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(input).toBeFocused();
  await page.keyboard.type('second');
  await expect(input).toHaveValue('second');
});

test('Spell rejects the opposite charge of a chemistry term', async ({ page }) => {
  await page.goto('/#/sets');
  const sets = setsRegion(page);
  await sets.getByRole('button', { name: 'Add', exact: true }).click();
  await sets.getByRole('menuitem', { name: 'Import cards' }).click();
  const panel = page.getByRole('region', { name: 'Import cards' });
  await panel.getByLabel('Cards to import').fill('Fe²⁺\tIron(II) cation in a redox half-reaction');
  await panel.getByLabel('Title', { exact: true }).fill('Electrochemistry');
  await panel.getByRole('button', { name: 'Create set with 1 card' }).click();
  await page.waitForURL(/#\/set\//);
  const setId = page.url().match(/#\/set\/([^/]+)/)![1]!;
  await openFlashcards(page, setId);
  await setModeOption(page, 'Practise', 'Spell');
  await expect.poll(async () => (await spokenTexts(page)).at(-1)).toBe('Fe²⁺');
  await page.locator('#spell-input').fill('Fe²⁻');
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await expect(page.locator('.play-verdict')).toContainText('The term is Fe²⁺.');
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByRole('heading', { name: /Pass done: 0 known, 1 still learning/ })).toBeVisible();
});

for (const [term, typed, definition] of [
  ['Vitamin B-12', 'vitamin B12', 'Cobalamin, a water-soluble nutrient'],
  ['COVID-19', 'COVID19', 'Disease caused by SARS-CoV-2'],
  ['x+y', 'x+y.', 'The sum of two variables'],
  ['World War II (1939–1945)', 'World War II 1939–1945', 'Global conflict between Allied and Axis powers'],
  ['The 3.14 rule (approximation)', 'The 3.14 rule approximation', 'A mnemonic for an estimate of pi to two decimal places'],
] as const) {
  test('Spell accepts a harmless punctuation variant of ' + term, async ({ page }) => {
    await page.goto('/#/sets');
    const sets = setsRegion(page);
    await sets.getByRole('button', { name: 'Add', exact: true }).click();
    await sets.getByRole('menuitem', { name: 'Import cards' }).click();
    const panel = page.getByRole('region', { name: 'Import cards' });
    await panel.getByLabel('Cards to import').fill(term + '\t' + definition);
    await panel.getByLabel('Title', { exact: true }).fill('Spelling practice');
    await panel.getByRole('button', { name: 'Create set with 1 card' }).click();
    await page.waitForURL(/#\/set\//);
    const setId = page.url().match(/#\/set\/([^/]+)/)![1]!;
    await openFlashcards(page, setId);
    await setModeOption(page, 'Practise', 'Spell');
    await page.locator('#spell-input').fill(typed);
    await page.getByRole('button', { name: 'Check', exact: true }).click();
    await expect(page.locator('.play.is-right')).toBeVisible();
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByRole('heading', { name: /Pass done: 1 known, 0 still learning/ })).toBeVisible();
  });
}

test('shuffle turns on and off', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await openFlashcards(page, setId);
  const settings = await openModeSettings(page);
  const picked = (name: string) => settings.getByRole('button', { name, exact: true });
  await expect(picked('In order')).toHaveAttribute('aria-pressed', 'true');
  await picked('Shuffled').click();
  await expect(picked('Shuffled')).toHaveAttribute('aria-pressed', 'true');
  await expect(flashCard(page)).toBeVisible();
  await picked('In order').click();
  await expect(picked('In order')).toHaveAttribute('aria-pressed', 'true');
});

test('an edited card term shows up in the deck', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await page.goto(`/${setHash(setId)}`);
  await page.getByRole('button', { name: 'Edit Glucose', exact: true }).click();
  await page.getByLabel('Term').fill('Glucose-X');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Glucose-X')).toBeVisible();

  await openFlashcards(page, setId);
  const seen: string[] = [];
  for (let i = 0; i < 5; i++) {
    await expect(flashCount(page)).toHaveText(`${i + 1} of 5`);
    // The card button's label says which face is showing; wait for the front
    // face, read it, flip, wait for the back face, read that.
    await expect(flashCard(page)).toHaveAttribute('aria-label', 'Flip card');
    seen.push(await flashCard(page).innerText());
    await flashCard(page).click();
    await expect(flashCard(page)).toHaveAttribute('aria-label', 'Show front');
    seen.push(await flashCard(page).innerText());
    await rate(page, /Good/);
  }
  expect(seen.join('\n')).toContain('Glucose-X');
});

test('phone width: flashcards flip, sort, and do not scroll sideways', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { setId } = await createSetViaHome(page);
  await openFlashcards(page, setId);
  await expectNoHorizontalScroll(page, 'Flashcards before flip');
  await flashCard(page).click();
  await expect(announce(page)).not.toHaveText('');
  await rate(page, /Good/);
  await expect(flashCount(page)).toHaveText('2 of 5');
  await expectNoHorizontalScroll(page, 'Flashcards after sort');
});
