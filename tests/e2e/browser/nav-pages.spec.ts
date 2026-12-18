import { expect, test } from '@playwright/test';
import { pickMode } from './helpers';
import { BIG_SET_ID, CARDS, DECK_ID, NOTE_ID, QUIZ_ID, TINY_SET_ID, seedGamesLibrary, stubAudio } from './games-helpers';

test.use({ launchOptions: { args: ['--mute-audio'] } });

async function setCount(page: import('@playwright/test').Page): Promise<string> {
  await page.goto('/#/library');
  return (await page.locator('.lib-page .set-meta').textContent()) ?? '';
}

const filterButton = (page: import('@playwright/test').Page, name: RegExp) =>
  page.getByRole('group', { name: 'Filter by type' }).getByRole('button', { name });

test('the old per-type addresses show their type across Library folders', async ({ page }) => {
  await seedGamesLibrary(page, 'botanyfolder');
  await page.goto('/#/library');
  await expect(page.getByRole('heading', { name: 'Library', exact: true })).toBeVisible();
  await expect(page.locator('.item-list .lead-title', { hasText: 'Botany note' })).toHaveCount(0);
  const cases: Array<[string, RegExp, string, string]> = [
    ['#/notes', /^Notes \d/, 'Botany note', 'Botany cards'],
    ['#/sets', /^Study sets \d/, 'Botany cards', 'Botany note'],
    ['#/quizzes', /^Quizzes \d/, 'Botany quiz', 'Botany note'],
    ['#/presentations', /^Presentations \d/, 'Plant parts', 'Botany note']
  ];
  for (const [hash, filter, shown, hidden] of cases) {
    await page.goto(`/${hash}`);
    await expect(page.getByRole('heading', { name: 'Library', exact: true })).toBeVisible();
    await expect(filterButton(page, filter)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.item-list .lead-title', { hasText: shown }).first()).toBeVisible();
    await expect(page.locator('.item-list .lead-title', { hasText: hidden })).toHaveCount(0);
  }
});

test('Review names the filtered Library it returns to', async ({ page }) => {
  await seedGamesLibrary(page);
  await page.goto('/#/notes');
  await expect(filterButton(page, /^Notes \d/)).toHaveAttribute('aria-pressed', 'true');

  await page.getByRole('button', { name: 'Go to…' }).click();
  await page.getByRole('combobox', { name: 'Go to a screen, set or action' }).fill('Review');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/review$/);
  await page.getByRole('button', { name: 'Back to Library' }).click();

  await expect(page).toHaveURL(/#\/notes$/);
  await expect(filterButton(page, /^Notes \d/)).toHaveAttribute('aria-pressed', 'true');
});

test('Library: search, sort, and rows open each kind of item', async ({ page }) => {
  await seedGamesLibrary(page);
  await page.goto('/#/notes');
  await page.getByLabel('Search library').fill('Marine');
  await expect(page.locator('.item-list .lead-title', { hasText: 'Marine basics' })).toBeVisible();
  await expect(page.locator('.item-list .lead-title', { hasText: 'Botany note' })).toHaveCount(0);
  await page.getByLabel('Search library').fill('');
  await page.locator('.lib-page .sort-pick select').selectOption('az');
  await expect(page.locator('.item-list .lead-title').first()).toHaveText('Alpha topics');

  await page.goto('/#/sets');
  await page.locator('.item-list .lead').filter({ has: page.locator('.lead-title', { hasText: /^Tiny set$/ }) }).click();
  await expect(page).toHaveURL(new RegExp(`#/set/${TINY_SET_ID}$`));
  await page.goto('/#/presentations');
  await page.locator('.item-list .lead').filter({ has: page.locator('.lead-title', { hasText: /^Plant parts$/ }) }).click();
  await expect(page).toHaveURL(new RegExp(`#/deck/${DECK_ID}$`));
});

test('Library: the New menu makes each kind, and Import opens the importer', async ({ page }) => {
  await seedGamesLibrary(page);
  const pickNew = async (label: string) => {
    await page.goto('/#/library');
    const main = page.getByRole('main');
    await main.getByRole('button', { name: 'New', exact: true }).click();
    await main.getByRole('menu', { name: 'New' }).getByRole('menuitem', { name: label, exact: true }).click();
  };
  await pickNew('Note');
  await expect(page).toHaveURL(/#\/note\/[a-z0-9]+$/);
  await pickNew('Presentation');
  await expect(page).toHaveURL(/#\/deck\/[a-z0-9]+$/);
  await expect(page.locator('#deck-title')).toBeVisible();
  await pickNew('Import');
  await expect(page.getByRole('button', { name: 'Import set' })).toHaveAttribute('aria-expanded', 'true');
});

test('an empty Library offers ways to start, from any old per-type address', async ({ page }) => {
  await stubAudio(page);
  for (const hash of ['#/notes', '#/sets', '#/quizzes', '#/presentations']) {
    await page.goto(`/${hash}`);
    await expect(page.getByText('Nothing saved yet')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try the sample' })).toBeVisible();
  }
});

test('item pages share one pattern: breadcrumb, title, meta, actions and a Study strip', async ({ page }) => {
  await seedGamesLibrary(page);

  await page.goto(`/#/set/${BIG_SET_ID}`);
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toContainText('Botany cards');
  await expect(page.locator('h2.page-title')).toHaveText('Botany cards');
  await expect(page.locator('.set-meta')).toContainText(/cards/);
  // A set made only of cards edits them as cards.
  await expect(page.getByRole('button', { name: 'Edit cards' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Study', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Games', exact: true })).toBeVisible();

  await page.goto(`/#/note/${NOTE_ID}`);
  const noteCrumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
  await expect(noteCrumbs).toContainText('Library');
  await expect(noteCrumbs).toContainText('Botany note');
  await expect(page.locator('#note-title-input')).toHaveValue('Botany note');
  await expect(page.locator('.note-words')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Make a study set' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Study this note' })).toBeVisible();

  await page.goto(`/#/quiz/${QUIZ_ID}`);
  const quizCrumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
  await expect(quizCrumbs).toContainText('Library');
  await expect(quizCrumbs).toContainText('Botany quiz');
  await expect(page.locator('#quiz-title')).toHaveValue('Botany quiz');
  await expect(page.locator('.quiz-meta')).toContainText(/5 questions/);
  await expect(page.getByRole('button', { name: 'Start quiz' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Study these questions' })).toBeVisible();

  await page.goto(`/#/deck/${DECK_ID}`);
  const deckCrumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
  await expect(deckCrumbs).toContainText('Library');
  await expect(deckCrumbs).toContainText('Plant parts');
  await expect(page.locator('#deck-title')).toHaveValue('Plant parts');
  await expect(page.locator('.deck-meta')).toContainText(/5 slides/);
  await expect(page.getByRole('button', { name: 'Edit slides' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Study these slides' })).toBeVisible();
});

test('a note: the first Study tap makes its set, the second reuses it', async ({ page }) => {
  await seedGamesLibrary(page);
  expect(await setCount(page)).toContain('2 sets');
  await page.goto(`/#/note/${NOTE_ID}`);
  const chips = page.getByRole('group', { name: 'Study this note' });
  await chips.getByRole('button', { name: 'Flashcards', exact: true }).click();
  await expect(page).toHaveURL(/#\/set\/[a-z0-9]+\/flashcards$/);
  const madeId = page.url().match(/#\/set\/([a-z0-9]+)\//)?.[1];
  expect(madeId).toBeTruthy();

  await page.goto(`/#/note/${NOTE_ID}`);
  await expect(page.getByRole('button', { name: 'Open study set' })).toBeVisible();
  await pickMode(page, 'Play this note', 'Memory');
  await expect(page).toHaveURL(new RegExp(`#/set/${madeId}/memory$`));
  expect(await setCount(page)).toContain('3 sets');
});

test('a quiz: Study taps make one set from its questions and reuse it', async ({ page }) => {
  await seedGamesLibrary(page);
  await page.goto(`/#/quiz/${QUIZ_ID}`);
  const chips = page.getByRole('group', { name: 'Study this quiz as flashcards' });
  await chips.getByRole('button', { name: 'Flashcards', exact: true }).click();
  await expect(page).toHaveURL(/#\/set\/[a-z0-9]+\/flashcards$/);
  const madeId = page.url().match(/#\/set\/([a-z0-9]+)\//)?.[1];

  await page.goto(`/#/quiz/${QUIZ_ID}`);
  await pickMode(page, 'Play this quiz as flashcards', 'Match');
  await expect(page).toHaveURL(new RegExp(`#/set/${madeId}/match$`));
  expect(await setCount(page)).toContain('3 sets');
});

test('a presentation: Study these slides makes a set once and reuses it', async ({ page }) => {
  await seedGamesLibrary(page);
  await page.goto(`/#/deck/${DECK_ID}`);
  await page.getByRole('group', { name: 'Study these slides as flashcards' }).getByRole('button', { name: 'Flashcards', exact: true }).click();
  await expect(page).toHaveURL(/#\/set\/[a-z0-9]+\/flashcards$/);
  const madeId = page.url().match(/#\/set\/([a-z0-9]+)\//)?.[1];

  await page.goto(`/#/deck/${DECK_ID}`);
  await page.getByRole('group', { name: 'Study these slides as flashcards' }).getByRole('button', { name: 'Flashcards', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`#/set/${madeId}/flashcards$`));
  expect(await setCount(page)).toContain('3 sets');
});

test('Home: Continue shows the most recent item, its Games menu opens one, and Study opens every way', async ({ page }) => {
  await seedGamesLibrary(page);
  await page.goto('/#/');
  await expect(page.getByRole('heading', { name: /Continue: Botany cards/ })).toBeVisible();
  await page.getByRole('navigation', { name: 'Ways to study' }).getByRole('button', { name: /^Study\b/ }).click();
  await expect(page).toHaveURL(/#\/study$/);
  await page.goto('/#/');
  await pickMode(page, 'Play Botany cards', 'Crossword');
  await expect(page).toHaveURL(new RegExp(`#/set/${BIG_SET_ID}/crossword$`));
});

test('Home: start tiles, Recent opening and Clear history', async ({ page }) => {
  await seedGamesLibrary(page);
  await page.goto('/#/');
  await page.getByRole('button', { name: /Chat about anything/ }).click();
  await expect(page).toHaveURL(/#\/ask$/);

  await page.goto('/#/');
  await page.locator('.home-recent .lead', { hasText: 'Botany quiz' }).click();
  await expect(page).toHaveURL(new RegExp(`#/quiz/${QUIZ_ID}$`));

  await page.goto('/#/');
  await page.getByRole('button', { name: /Write it down, keep it/ }).click();
  await expect(page).toHaveURL(/#\/note\/[a-z0-9]+$/);

  await page.goto('/#/');
  await page.getByRole('button', { name: /Quizlet, Anki or a sheet/ }).click();
  await expect(page).toHaveURL(/#\/library$/);

  await page.goto('/#/');
  await page.getByRole('button', { name: 'Clear history' }).click();
  await expect(page.getByRole('heading', { name: 'Recent' })).toHaveCount(0);
});

test('Home: pasting notes makes a set through the UI, and Save as note keeps a note', async ({ page }) => {
  await stubAudio(page);
  await page.goto('/#/');
  const markdown = `# Rivers\n\n${CARDS.map((c) => `- **${c.term}**: ${c.definition}`).join('\n')}`;
  await page.locator('#feedback-input').fill(markdown);
  await page.getByRole('button', { name: 'Create set' }).click();
  await expect(page).toHaveURL(/#\/set\/[a-z0-9]+$/);
  await expect(page.locator('h2.page-title')).toBeVisible();

  await page.goto('/#/');
  await page.locator('#feedback-input').fill('# Hills\n\n- **Slope**: rises gently');
  await page.getByRole('button', { name: 'Save as note' }).click();
  await expect(page).toHaveURL(/#\/note\/[a-z0-9]+$/);
});
