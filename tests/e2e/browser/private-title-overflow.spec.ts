// Layout regression for unbroken, user-owned titles (#440).
import { expect, test } from '@playwright/test';
import { expectNoHorizontalScroll } from './helpers';

const cases = [
  { route: 'set', id: 'longset001', title: 'W'.repeat(60), action: /^Learn/ },
  { route: 'folder', id: 'longfolder1', title: 'F'.repeat(60), action: /^New/ },
  { route: 'note', id: 'longnote01', title: 'N'.repeat(120), action: 'Write' },
  { route: 'quiz', id: 'longquiz01', title: 'Q'.repeat(120), action: 'Start quiz' },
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
        await page.goto(`/#/${route}/${id}`);
        const breadcrumb = page.getByRole('navigation', { name: 'Breadcrumb' }).filter({ hasText: title });
        await expect(breadcrumb.locator('[aria-current=page]')).toHaveText(title);
        if (route === 'set' || route === 'folder') await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
        await expectNoHorizontalScroll(page, route);
        await page.getByRole('button', { name: action }).first().click({ trial: true });
        await breadcrumb.getByRole('button', { name: 'Library', exact: true }).press('Enter');
        await expect(page).toHaveURL(/#\/library$/);
      });
    }
  });
}
