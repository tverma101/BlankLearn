import { expect, test } from '@playwright/test';
import { goStudy, ownStudyButton, pickMode, pickMore, studyThese, studyTile } from './helpers';
import { BIG_SET_ID, CARDS, DECK_ID, NOTE_ID, QUIZ_ID, TINY_SET_ID, seedGamesLibrary, stubAudio } from './games-helpers';

test.use({ launchOptions: { args: ['--mute-audio'] } });

/** The "Study sets" count on Sets and quizzes. */
async function setCount(page: import('@playwright/test').Page): Promise<string> {
  await page.goto('/#/sets');
  return (await page.getByRole('group', { name: 'Filter by type' }).getByRole('button', { name: /^Study sets/ }).textContent()) ?? '';
}

test('each kind of item has one home, and its own address', async ({ page }) => {
  await seedGamesLibrary(page, 'botanyfolder');
  const title = (text: string) => page.getByRole('main').getByText(text, { exact: true });
  // Notes show their folders first, so a note in a folder is not at the top level.
  await page.goto('/#/notes');
  await expect(page.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible();
  await expect(title('Alpha topics')).toBeVisible();
  await expect(title('Botany note')).toHaveCount(0);
  await page.getByRole('main').getByRole('button', { name: 'Botany folder', exact: true }).click();
  await expect(title('Botany note')).toBeVisible();
  await expect(title('Plant parts')).toBeVisible();
  await expect(title('Botany cards')).toHaveCount(0);

  const cases: Array<[string, string, string, string]> = [
    ['#/sets', 'Sets and quizzes', 'Botany cards', 'Botany note'],
    ['#/quizzes', 'Sets and quizzes', 'Botany quiz', 'Botany cards'],
    ['#/presentations', 'Presentations', 'Plant parts', 'Botany note']
  ];
  for (const [hash, heading, shown, hidden] of cases) {
    await page.goto(`/${hash}`);
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    await expect(title(shown)).toBeVisible();
    await expect(title(hidden)).toHaveCount(0);
  }
});

test('Review names the page it returns to', async ({ page }) => {
  await seedGamesLibrary(page);
  for (const [hash, name] of [['#/notes', 'Notes'], ['#/sets', 'Sets and quizzes']] as const) {
    await page.goto(`/${hash}`);
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
    await page.getByRole('button', { name: /^Search/ }).click();
    await page.getByRole('combobox', { name: 'Go to a screen, set or action' }).fill('Review');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#\/review$/);
    await page.getByRole('button', { name: `Back to ${name}` }).click();
    await expect(page).toHaveURL(new RegExp(`${hash}$`));
  }
});

test('search, sort, and each kind of item opens', async ({ page }) => {
  await seedGamesLibrary(page);
  const notes = page.locator('.note-card-title');
  await page.goto('/#/notes');
  await page.getByLabel('Search notes').fill('Marine');
  await expect(notes.filter({ hasText: 'Marine basics' })).toBeVisible();
  await expect(notes.filter({ hasText: 'Botany note' })).toHaveCount(0);
  await page.getByLabel('Search notes').fill('');
  await page.locator('.lib-page .sort-pick select').selectOption('az');
  await expect(notes.first()).toHaveText('Alpha topics');

  await page.goto('/#/sets');
  await page.locator('.item-list .lead').filter({ has: page.locator('.lead-title', { hasText: /^Tiny set$/ }) }).click();
  await expect(page).toHaveURL(new RegExp(`#/set/${TINY_SET_ID}$`));
  await page.goto('/#/presentations');
  await page.locator('.item-list .lead').filter({ has: page.locator('.lead-title', { hasText: /^Plant parts$/ }) }).click();
  await expect(page).toHaveURL(new RegExp(`#/deck/${DECK_ID}$`));
});

test('the Add menus make what their page holds', async ({ page }) => {
  await seedGamesLibrary(page);
  const pickNew = async (hash: string, label: string) => {
    await page.goto(`/${hash}`);
    const main = page.getByRole('main');
    await main.getByRole('button', { name: 'Add', exact: true }).click();
    await main.getByRole('menu', { name: 'Add' }).getByRole('menuitem', { name: label, exact: true }).click();
  };
  await pickNew('#/notes', 'Note');
  await expect(page).toHaveURL(/#\/note\/[a-z0-9]+$/);
  await pickNew('#/notes', 'Presentation');
  await expect(page).toHaveURL(/#\/deck\/[a-z0-9]+$/);
  await expect(page.locator('#deck-title')).toBeVisible();
  await pickNew('#/sets', 'Import cards');
  await expect(page.getByRole('region', { name: 'Import cards' })).toBeVisible();
  await pickNew('#/notes', 'Add sources');
  await expect(page.getByRole('dialog', { name: 'Add sources' })).toBeVisible();
});

test('with nothing saved, every page says what goes there and how to start', async ({ page }) => {
  await stubAudio(page);
  const cases: Array<[string, string, string]> = [
    ['#/notes', 'Nothing saved yet', 'Try the sample'],
    ['#/sets', 'No sets or quizzes here yet', 'Import cards'],
    ['#/quizzes', 'No sets or quizzes here yet', 'New quiz']
  ];
  for (const [hash, text, button] of cases) {
    await page.goto(`/${hash}`);
    await expect(page.getByText(text)).toBeVisible();
    await expect(page.getByRole('main').getByRole('button', { name: button })).toBeVisible();
  }
});

test('item pages share one pattern: breadcrumb, title, meta, actions and one way to start', async ({ page }) => {
  await seedGamesLibrary(page);
  // An item's own page only stores it: the modes and games are on the Study page.
  const expectOnlyStudyButton = async () => {
    await expect(ownStudyButton(page)).toBeVisible();
    await expect(page.locator('.mode-card')).toHaveCount(0);
    await expect(page.getByRole('main').getByRole('button', { name: /Flashcards|Match/ })).toHaveCount(0);
  };

  await page.goto(`/#/set/${BIG_SET_ID}`);
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toContainText('Botany cards');
  await expect(page.locator('h2.page-title')).toHaveText('Botany cards');
  await expect(page.locator('.set-meta')).toContainText(/cards/);
  // A set made only of cards edits them as cards.
  await expect(page.getByRole('button', { name: 'Edit cards' })).toBeVisible();
  await expectOnlyStudyButton();

  await page.goto(`/#/note/${NOTE_ID}`);
  const noteCrumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
  await expect(noteCrumbs).toContainText('Notes');
  await expect(noteCrumbs).toContainText('Botany note');
  await expect(page.locator('#note-title-input')).toHaveValue('Botany note');
  await expect(page.locator('.note-words')).toBeVisible();
  await expectOnlyStudyButton();

  await page.goto(`/#/quiz/${QUIZ_ID}`);
  const quizCrumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
  await expect(quizCrumbs).toContainText('Sets and quizzes');
  await expect(quizCrumbs).toContainText('Botany quiz');
  await expect(page.locator('#quiz-title')).toHaveValue('Botany quiz');
  await expect(page.locator('.quiz-meta')).toContainText(/5 questions/);
  await expect(page.getByRole('button', { name: 'Ready', exact: true })).toBeVisible();
  // A quiz is taken right here, so its page has Ready where the others have Study.
  await expect(ownStudyButton(page)).toHaveCount(0);

  await page.goto(`/#/deck/${DECK_ID}`);
  const deckCrumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
  await expect(deckCrumbs).toContainText('Notes');
  await expect(deckCrumbs).toContainText('Plant parts');
  await expect(page.locator('#deck-title')).toHaveValue('Plant parts');
  await expect(page.locator('.deck-meta')).toContainText(/5 slides/);
  await expect(page.getByRole('button', { name: 'Edit slides' })).toBeVisible();
  await expectOnlyStudyButton();
});

const STUDIED: Array<[string, string, string]> = [
  ['note', NOTE_ID, 'Botany note'],
  ['quiz', QUIZ_ID, 'Botany quiz'],
  ['deck', DECK_ID, 'Plant parts']
];

for (const [kind, id, title] of STUDIED) {
  test(`a ${kind} opens on the Study page, and every mode reuses one set`, async ({ page }) => {
    await seedGamesLibrary(page);
    expect(await setCount(page)).toContain('2');
    if (kind === 'quiz') {
      // A quiz is taken on its own page; as cards it is picked on the Study page.
      await page.goto('/#/study');
      await studyThese(page, /^Botany quiz/);
    } else {
      await page.goto(`/#/${kind}/${id}`);
      await goStudy(page);
    }
    await expect(page.locator('.study-source-name')).toHaveText(title);
    await studyTile(page, 'Flashcards').click();
    await expect(page).toHaveURL(/#\/set\/[a-z0-9]+\/flashcards$/);
    const madeId = page.url().match(/#\/set\/([a-z0-9]+)\//)?.[1];
    expect(madeId).toBeTruthy();

    // Back lands on Study, still on the same item.
    await goStudy(page);
    await expect(page.locator('.study-source-name')).toHaveText(title);
    await studyTile(page, 'Match').click();
    await expect(page).toHaveURL(new RegExp(`#/set/${madeId}/match$`));
    expect(await setCount(page)).toContain('3');

    if (kind === 'note') {
      await page.goto(`/#/note/${NOTE_ID}`);
      await pickMore(page, title, 'Open study set');
      await expect(page).toHaveURL(new RegExp(`#/set/${madeId}$`));
    }
  });
}

test('Home: Continue shows the most recent item, opens it, and its Games menu opens a game', async ({ page }) => {
  await seedGamesLibrary(page);
  await page.goto('/#/');
  await expect(page.getByRole('heading', { name: 'Continue: Botany cards' })).toBeVisible();
  // The count comes from the set's own cards.
  await expect(page.locator('.home-go-meta')).toHaveText(/^\d+ cards to learn$/);
  await pickMode(page, 'Play Botany cards', 'Crossword');
  await expect(page).toHaveURL(new RegExp(`#/set/${BIG_SET_ID}/crossword$`));
  await page.goto('/#/');
  await page.getByRole('main').getByRole('button', { name: 'Botany cards', exact: true }).click();
  // Continue picks the open set up in the mode it was left in.
  await expect(page).toHaveURL(new RegExp(`#/set/${BIG_SET_ID}/crossword$`));
});

test('Home: start buttons, Recent opening and Clear history', async ({ page }) => {
  await seedGamesLibrary(page);
  const main = page.getByRole('main');
  await page.goto('/#/');
  await main.getByRole('button', { name: 'Ask AI' }).click();
  await expect(page).toHaveURL(/#\/ask$/);

  await page.goto('/#/');
  await main.getByRole('region', { name: 'Recent' }).getByRole('button', { name: /Botany quiz/ }).click();
  await expect(page).toHaveURL(new RegExp(`#/quiz/${QUIZ_ID}$`));

  await page.goto('/#/');
  await main.getByRole('button', { name: 'New note' }).click();
  await expect(page).toHaveURL(/#\/note\/[a-z0-9]+$/);

  await page.goto('/#/');
  await main.getByRole('button', { name: 'Add sources' }).click();
  await expect(page.getByRole('dialog', { name: 'Add sources' })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.goto('/#/');
  await page.getByRole('button', { name: 'Clear history' }).click();
  await expect(main.getByRole('heading', { name: 'Recent' })).toHaveCount(0);
  await main.getByRole('button', { name: 'Choose something to study' }).click();
  await expect(page).toHaveURL(/#\/study$/);
});

test('Home: folders are listed only while the sidebar is folded, and a new one is named in place', async ({ page }) => {
  await seedGamesLibrary(page, 'folder001');
  await page.goto('/#/');
  const folders = page.getByRole('main').getByRole('region', { name: 'Folders' });
  await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();
  await expect(folders).toHaveCount(0);
  await page.getByRole('button', { name: 'Close sidebar' }).click();
  await expect(folders.getByRole('button', { name: /^Botany folder/ })).toBeVisible();
  await folders.getByRole('button', { name: 'New folder' }).click();
  await page.keyboard.type('Chemistry');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/folder\/[a-z0-9]+$/);
  await expect(page.getByRole('main').getByRole('heading', { name: 'Chemistry' })).toBeVisible();
});

test('Ask AI beside the page leaves the whole page in view', async ({ page }) => {
  await seedGamesLibrary(page);
  await page.goto('/#/');
  await expect(page.getByRole('region', { name: 'Today' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+j');
  const dock = page.locator('.assistant-dock');
  await expect(dock).toBeVisible();
  const right = await page.locator('.home').evaluate((el) => el.getBoundingClientRect().right);
  expect(right).toBeLessThanOrEqual((await dock.boundingBox())!.x);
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
