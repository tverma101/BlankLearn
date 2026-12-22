import { expect, test } from '@playwright/test';
import { goStudy, studyThese } from './helpers';
import { NOTES, createSetViaHome, silence } from './study-helpers';

test.beforeEach(async ({ page }) => {
  await silence(page);
});

// Hub mode tiles are named "<title> <blurb>", so match on the start of the
// blurb too (the sidebar has its own Flashcards/Review buttons).
const MODES: Array<{ name: RegExp; route: string; marker: (page: import('@playwright/test').Page) => Promise<void> }> = [
  {
    name: /^Fill in blanks Type the missing/,
    route: 'blanks',
    marker: async (page) => {
      await expect(page.locator('.blank-input').first()).toBeVisible();
    }
  },
  {
    name: /^Flashcards Flip cards/,
    route: 'flashcards',
    marker: async (page) => {
      await expect(page.locator('button.flash-card')).toBeVisible();
    }
  },
  {
    name: /^Learn Short rounds/,
    route: 'learn',
    marker: async (page) => {
      await expect(page.locator('#learn-prompt')).toBeVisible();
    }
  },
  {
    name: /^Test A practice test/,
    route: 'test',
    marker: async (page) => {
      await expect(page.getByRole('heading', { name: 'Test', exact: true })).toBeVisible();
    }
  },
  {
    name: /^Recall Write all/,
    route: 'recall',
    marker: async (page) => {
      await expect(page.getByRole('heading', { name: 'Read it through' })).toBeVisible();
    }
  }
];

test('the empty hub offers a start and studies the sample', async ({ page }) => {
  await page.goto('/#/study');
  await expect(page.getByText(/try it on a built-in biology sample/)).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: 'Add sources' }).click();
  await expect(page.getByRole('dialog', { name: 'Add sources' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('navigation', { name: 'Study modes' }).getByRole('button', { name: /^Learn/ }).click();
  await expect(page).toHaveURL(/#\/set\/sample000\/learn$/);
  await expect(page.getByText(/needs/)).toHaveCount(0);
  // Trying the sample does not save it as a set of the learner's own.
  await page.goto('/#/sets');
  await expect(page.getByText('No sets or quizzes here yet')).toBeVisible();
});

test('every study mode opens from the hub for a set', async ({ page }) => {
  await createSetViaHome(page);
  for (const mode of MODES) {
    await page.goto('/#/study');
    await page.getByRole('button', { name: mode.name }).click();
    await page.waitForURL(new RegExp(`#\\/set\\/[^/]+\\/${mode.route}$`));
    await mode.marker(page);
  }
});

test('a tiny set shows why a game is unavailable', async ({ page }) => {
  const { setId } = await createSetViaHome(page, 'Water\n\nWater is H2O and covers'
    + ' most of the Earth.');
  await page.goto(`/#/set/${setId}`);
  await goStudy(page);
  const game = page.getByRole('button', { name: /^Assemble: Assemble needs 3/ });
  await expect(game).toBeDisabled();
  await expect(game).toContainText(/Needs 3/);
});

test('a note can be picked in the hub and studied from', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New note' }).click();
  await page.waitForURL(/#\/note\//);
  await page.getByLabel('Note title').fill('Respiration note');
  await page.getByLabel('Note body').fill(NOTES);

  await page.goto('/#/study');
  await studyThese(page, /^Respiration note/);
  await expect(page.locator('.study-source-name')).toHaveText('Respiration note');
  await page.getByRole('button', { name: /^Flashcards Flip cards/ }).click();
  await page.waitForURL(/#\/set\/[^/]+\/flashcards$/);
  await expect(page.locator('button.flash-card')).toBeVisible();
});

test('a quiz stays a quiz: Study lists it to take, and never studies it as cards', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    const question = { prompt: 'Which method starts a Java program?', choices: ['main', 'run'], answer: 0, why: '' };
    const title = 'Advanced Java_method Practice for Data Structures, Algorithms, Complexity and Systems';
    const quiz = { id: 'quize2e0001', title, folderId: null, questions: [question], createdAt: 1, updatedAt: 2, best: null, last: null };
    // Older versions saved the copy with the plain, clipped Markdown heading as the display title.
    const copy = { id: 'javaset1', title: 'Advanced Javamethod Practice for Data Structures, Algorithm…', sourceMarkdown: `# ${title}\n\n- **Which method starts a Java program?**: main\n`, difficulty: 45, blankCount: 0, updatedAt: 1, score: null };
    localStorage.setItem('blanklearn:quizzes:v1', JSON.stringify([quiz]));
    localStorage.setItem('blanklearn:recent:v1', JSON.stringify([copy]));
  });
  await page.reload();
  const main = page.getByRole('main');

  await page.goto('/#/study');
  await expect(main.getByRole('heading', { name: 'Add something to study' })).toBeVisible();
  await expect(page.locator('.study-source-name')).toHaveCount(0);
  await expect(main.getByText('Recent progress')).toHaveCount(0);

  await main.getByRole('button', { name: /Advanced Java_method Practice/ }).first().click();
  await expect(page).toHaveURL(/#\/quiz\/quize2e0001$/);

  // The old copy is still saved and can be opened directly.
  await page.goto('/#/set/javaset1/flashcards');
  await expect(page.locator('button.flash-card')).toBeVisible();
});
