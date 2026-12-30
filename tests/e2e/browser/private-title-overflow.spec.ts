// Layout regression for unbroken, user-owned titles (#440).
import { expect, test } from '@playwright/test';
import { expectNoHorizontalScroll, goStudy } from './helpers';

const cases = [
  { route: 'set', id: 'longset001', title: 'W'.repeat(60), action: 'Modes' },
  { route: 'folder', id: 'longfolder1', title: 'F'.repeat(60), action: /^Add$/ },
  { route: 'note', id: 'longnote01', title: 'N'.repeat(120), action: 'Write' },
  { route: 'quiz', id: 'longquiz01', title: 'Q'.repeat(120), action: /^Ready$/ },
  { route: 'deck', id: 'longdeck01', title: 'D'.repeat(120), action: /^Edit/ },
] as const;

for (const width of [320, 390, 1280]) {
  test.describe(`private titles at ${width}px`, () => {
    test.use({ viewport: { width, height: width <= 390 ? 844 : 900 }, isMobile: width <= 390, hasTouch: width <= 390 });
    for (const { route, id, title, action } of cases) {
      test(`${route} stays inside the viewport`, async ({ page }) => {
        await page.addInitScript((items) => {
          const [set, folder, note, quiz, deck] = items;
          const updatedAt = Date.now();
          const common = { folderId: folder.id, updatedAt, createdAt: updatedAt };
          const data = {
            folders: [{ ...common, id: folder.id, name: folder.title, parentId: null }],
            recent: [{ ...common, id: set.id, title: set.title, sourceMarkdown: `# ${set.title}\n\n- **Sky**: The atmosphere\n- **Land**: Solid ground`, difficulty: 45, blankCount: 2, score: null }],
            notes: [{ ...common, id: note.id, title: note.title, body: 'A saved note.' }],
            quizzes: [{ ...common, id: quiz.id, title: quiz.title, questions: [{ prompt: 'Which color is the sky?', choices: ['Blue', 'Green'], answer: 0, why: '' }] }],
            decks: [{ ...common, id: deck.id, title: deck.title, theme: 'ocean', slides: [{ layout: 'title', title: 'Sky', subtitle: '', points: [], body: '', quote: '', by: '', big: '', visual: '', notes: '' }] }],
          };
          for (const [key, value] of Object.entries(data)) localStorage.setItem(`blanklearn:${key}:v1`, JSON.stringify(value));
        }, cases.map(({ id, title }) => ({ id, title })));
        const expectStudyPage = async () => {
          await goStudy(page);
          await expect(page.locator('.study-source-name')).toHaveText(title);
          await expectNoHorizontalScroll(page, `${route} on the Study page`);
        };
        await page.goto(`/#/${route}/${id}`);
        // On a phone a folder has a back button in place of the trail.
        const backButton = route === 'folder' && width <= 390;
        const breadcrumb = page.getByRole('navigation', { name: 'Breadcrumb' }).filter({ hasText: route === 'deck' || route === 'note' ? 'Notes' : title });
        // A quiz fills the window, with its name and an arrow back in one bar.
        if (route === 'quiz') await expect(page.locator('.play-back h2')).toHaveText(title);
        // A presentation's title is said once, in its own field.
        else if (route === 'deck') await expect(page.getByLabel('Presentation title')).toHaveValue(title);
        else if (route === 'note') await expect(page.getByLabel('Note title')).toHaveValue(title);
        else if (!backButton && route !== 'set') await expect(breadcrumb.locator('[aria-current=page]')).toHaveText(title);
        if (route === 'set' || route === 'folder') await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
        await expectNoHorizontalScroll(page, route);
        await page.getByRole('main').getByRole('button', { name: action }).first().click({ trial: true });
        // Sets and quizzes belong to Study; folders, notes and presentations to Notes.
        const inStudy = route === 'quiz';
        if (route === 'set') return expectStudyPage();
        const up = route === 'quiz' ? page.getByRole('button', { name: 'Back to Sets and quizzes' }) : backButton ? page.getByRole('button', { name: 'Back to Notes' }) : breadcrumb.getByRole('button', { name: inStudy ? 'Sets and quizzes' : 'Notes', exact: true });
        await up.press('Enter');
        await expect(page).toHaveURL(inStudy ? /#\/sets$/ : /#\/notes$/);
        if (route === 'folder') return;
        await page.goto(`/#/${route}/${id}`);
        // A quiz is taken on its own page; the Study page opens on it from the picker.
        if (route === 'quiz') return;
        await expectStudyPage();
      });
    }
  });
}
