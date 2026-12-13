/**
 * Shared helpers for the browser specs: a seeded library, the library's own
 * folder and move controls, the local mock AI connection, and the sideways
 * scroll check. Everything is driven by role and label, scoped to the
 * library region where the sidebar has buttons with the same names.
 */
import { expect, type Locator, type Page } from '@playwright/test';

export const MOCK_BASE_URL = process.env.MOCK_AI_BASE_URL ?? 'http://127.0.0.1:4319/v1';
/** The mock server's own address, for its `/__requests` and `/__reset` test hooks. */
export const MOCK_ORIGIN = MOCK_BASE_URL.replace(/\/v1\/?$/, '');

export const SEED = {
  folderId: 'folder001',
  folderName: 'Science folder',
  noteId: 'notee2e0001',
  noteTitle: 'Photosynthesis note',
  setId: 'abc123d4',
  setTitle: 'Photosynthesis set',
  quizId: 'quize2e0001',
  quizTitle: 'Photosynthesis quiz',
  extraNoteTitle: 'Geography basics'
} as const;

/** The library section (its heading is "Library" at the top, a folder name inside one). */
export function libraryRegion(page: Page): Locator {
  return page.getByRole('region', { name: /Library|Science folder|Mock pack/ });
}

/**
 * Seed one note, set and quiz at the top level, plus an unrelated note, in
 * the app's own localStorage stores. Four items in all, so the library
 * search box is shown. With `withFolder`, the quiz starts inside a folder.
 */
export async function seedLibrary(page: Page, { withFolder = false } = {}): Promise<void> {
  await page.goto('/');
  const now = Date.now();
  await page.evaluate(
    ({ now, withFolder }) => {
      const folder = { id: 'folder001', name: 'Science folder', color: 'cobalt', parentId: null, createdAt: now - 4_000 };
      const notes = [
        {
          id: 'notee2e0001',
          title: 'Photosynthesis note',
          body: '- **Chlorophyll**: absorbs sunlight\n- **Glucose**: stores energy from sunlight',
          folderId: null,
          createdAt: now - 3_000,
          updatedAt: now - 3_000,
          setId: null
        },
        {
          id: 'notee2e0002',
          title: 'Geography basics',
          body: 'Rivers flow downhill to the sea.',
          folderId: null,
          createdAt: now - 2_000,
          updatedAt: now - 2_000,
          setId: null
        }
      ];
      const quiz = {
        id: 'quize2e0001',
        title: 'Photosynthesis quiz',
        folderId: withFolder ? 'folder001' : null,
        questions: [{ prompt: 'What does chlorophyll absorb?', choices: ['Sunlight', 'Moonlight'], answer: 0, why: 'Chlorophyll absorbs sunlight.' }],
        createdAt: now - 1_000,
        updatedAt: now - 1_000,
        best: null,
        last: null
      };
      const recent = [
        {
          id: 'abc123d4',
          title: 'Photosynthesis set',
          sourceMarkdown:
            '# Photosynthesis set\n\n- **Chlorophyll**: absorbs sunlight\n- **Glucose**: stores energy\n- **Oxygen**: released from water',
          difficulty: 45,
          blankCount: 3,
          updatedAt: now,
          score: null
        }
      ];
      localStorage.setItem('blanklearn:folders:v1', withFolder ? JSON.stringify([folder]) : '[]');
      localStorage.setItem('blanklearn:notes:v1', JSON.stringify(notes));
      localStorage.setItem('blanklearn:quizzes:v1', JSON.stringify([quiz]));
      localStorage.setItem('blanklearn:recent:v1', JSON.stringify(recent));
    },
    { now, withFolder }
  );
  await page.reload();
}

/** Make a folder from the library's New menu and see its toast. */
export async function createFolderInLibrary(page: Page, name: string): Promise<void> {
  const library = libraryRegion(page);
  await library.getByRole('button', { name: /New/ }).click();
  await library.getByRole('menuitem', { name: 'Folder' }).click();
  await library.getByLabel('New folder name').fill(name);
  await library.getByRole('button', { name: 'Create folder' }).click();
  await expect(page.getByText(`Created folder ${name}.`)).toBeVisible();
}

/** Move one library row into a folder with its Move control, and see the toast. */
export async function moveRowToFolder(page: Page, title: string, folderName: string): Promise<void> {
  const library = libraryRegion(page);
  await library.getByRole('button', { name: `Move ${title} to folder` }).click();
  await library.getByLabel(`Folder for ${title}`).selectOption({ label: folderName });
  await expect(page.getByText(`Moved ${title} to ${folderName}.`)).toBeVisible();
}

/** Connect the local mock AI server in Settings and make one of its models the default. */
export async function connectMock(page: Page, model: string): Promise<void> {
  await page.goto('/#/settings/ai');
  await page.getByRole('button', { name: 'Local server' }).click();
  await page.getByRole('textbox', { name: 'Server', exact: true }).fill(MOCK_BASE_URL);
  await page.getByRole('button', { name: 'Load list' }).click();
  await expect(page.getByText(/models found\./)).toBeVisible();
  await page.getByRole('checkbox', { name: model, exact: true }).check();
  await page.getByRole('button', { name: `Make ${model} the default` }).click();
}

/** Fail unless the page itself cannot scroll sideways (1px of rounding is allowed). */
export async function expectNoHorizontalScroll(page: Page, label: string): Promise<void> {
  const overflow = await page.evaluate(() => {
    const root = document.documentElement;
    const offenders = [...document.querySelectorAll<HTMLElement>('body *')]
      .filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && (rect.right > window.innerWidth + 1 || rect.left < -1);
      })
      .slice(0, 5)
      .map((el) => `${el.tagName.toLowerCase()}.${el.className} right=${Math.round(el.getBoundingClientRect().right)}`);
    return { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth, innerWidth: window.innerWidth, offenders };
  });
  expect(
    overflow.scrollWidth - overflow.clientWidth,
    `${label} scrolls sideways by ${overflow.scrollWidth - overflow.clientWidth}px (viewport ${overflow.innerWidth}px): ${overflow.offenders.join('; ')}`
  ).toBeLessThanOrEqual(1);
}
