/**
 * Shared helpers for the browser specs: a seeded library, the Notes
 * page's folder and move controls, the local mock AI connection, and the sideways
 * scroll check. Everything is driven by role and label, scoped to the
 * page's own region where the navigation has buttons with the same names.
 */
import { expect, type Locator, type Page } from '@playwright/test';

export const MOCK_BASE_URL = `http://127.0.0.1:${Number(process.env.E2E_MOCK_PORT || '4319') + Number(process.env.TEST_PARALLEL_INDEX || '0')}/v1`;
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

/** The Notes page: folders, notes and presentations. Its heading is "Notes" at the top, a folder's name inside one. */
export function notesRegion(page: Page): Locator {
  return page.locator('section.library').and(page.getByRole('region', { name: /^(?!Sets and quizzes$)/ }));
}

/** Every saved set and quiz, the page behind "See all" on Study. */
export function setsRegion(page: Page): Locator {
  return page.getByRole('region', { name: 'Sets and quizzes', exact: true });
}

/**
 * Seed one note, set and quiz at the top level, plus an unrelated note, in
 * the app's own localStorage stores. Four items in all, so the
 * search box is shown on Notes. With `withFolder`, the quiz starts inside a folder.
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

/** Make a folder from the Notes page's Add menu and see its toast. */
export async function createFolderInNotes(page: Page, name: string): Promise<void> {
  const notes = notesRegion(page);
  await notes.getByRole('button', { name: 'Add', exact: true }).click();
  await notes.getByRole('menuitem', { name: 'Folder' }).click();
  await notes.getByLabel('New folder name').fill(name);
  await notes.getByRole('button', { name: 'Create folder' }).click();
  await expect(page.getByText(`Created folder ${name}.`)).toBeVisible();
}

/** Every piece of text in these bars stands on one line, inside its bar and clear of the others. */
export async function expectOneLine(page: Page, bars: string): Promise<void> {
  const problems = await page.locator(bars).evaluateAll((found) =>
    found.flatMap((bar) => {
      const box = bar.getBoundingClientRect();
      const words = [...bar.querySelectorAll('*')]
        .filter((el) => el.children.length === 0 && el.textContent?.trim() && !el.closest('.sr-only') && el.getBoundingClientRect().width > 2)
        .map((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return { text: el.textContent!, box: el.getBoundingClientRect(), lines: new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size };
        });
      return [
        ...words.filter((w) => w.lines > 1).map((w) => `two lines: ${w.text}`),
        ...words.filter((w) => w.box.right > box.right + 1 || w.box.left < box.left - 1).map((w) => `outside: ${w.text}`),
        ...words.flatMap((a, i) => words.slice(i + 1).filter((b) => a.box.right > b.box.left + 1 && b.box.right > a.box.left + 1 && a.box.bottom > b.box.top + 1 && b.box.bottom > a.box.top + 1).map((b) => `overlap: ${a.text} / ${b.text}`))
      ];
    })
  );
  expect(problems).toEqual([]);
}

/** Open an item's ⋯ menu and pick one entry. */
export async function pickMore(page: Page, title: string, item: string): Promise<void> {
  await page.getByRole('button', { name: `More for ${title}`, exact: true }).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

/** A written note opens formatted; switch to Write and return its editor. */
export async function noteSource(page: Page): Promise<Locator> {
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Write' }).click();
  await expect(page.locator('.note-edit.is-rich')).toBeVisible();
  return page.getByLabel('Note body');
}

type EditorView = { state: { doc: { toString(): string }; selection: { main: { from: number; to: number } } } };

/** The Markdown behind the open editor, which shows none of its marks, with where the caret is. */
export async function noteMarkdown(page: Page): Promise<{ text: string; from: number; to: number }> {
  return page.getByLabel('Note body').evaluate((el) => {
    const { state } = (el as unknown as { cmTile: { view: EditorView } }).cmTile.view;
    return { text: state.doc.toString(), from: state.selection.main.from, to: state.selection.main.to };
  });
}

/** Wait for the open note to hold this Markdown. */
export async function expectMarkdown(page: Page, want: string | RegExp, timeout?: number): Promise<void> {
  const poll = expect.poll(async () => (await noteMarkdown(page)).text, { timeout });
  await (typeof want === 'string' ? poll.toBe(want) : poll.toMatch(want));
}

/** Count window keydown registrations from the next document onward. */
export async function watchWindowKeydown(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const counted = window as unknown as { __keydownListeners?: number };
    counted.__keydownListeners = 0;
    const add = window.addEventListener;
    window.addEventListener = function (this: Window, type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) {
      if (type === 'keydown') counted.__keydownListeners = (counted.__keydownListeners ?? 0) + 1;
      return add.call(this, type, listener, options);
    } as typeof window.addEventListener;
  });
}

/** Wait until the app has registered a window keydown listener before sending global keys. */
export async function waitForWindowKeydown(page: Page): Promise<void> {
  await page.waitForFunction(() => (((window as unknown as { __keydownListeners?: number }).__keydownListeners ?? 0) as number) > 0);
}

/** Open a Study or Games menu by its accessible name and pick a mode. */
export async function pickMode(page: Page, menu: string, mode: string): Promise<void> {
  await page.getByRole('button', { name: menu, exact: true }).click();
  await page.getByRole('menuitem', { name: mode, exact: true }).click();
}

/** An item page's own way to the Study page: its Study button, a mode's back arrow, or a set's Modes tab. A breadcrumb that says Study is left out. */
export function ownStudyButton(page: Page): Locator {
  return page.locator('main button:not(nav button)').and(page.getByRole('button', { name: /^(Back to )?Study$/ })).or(page.locator('.study-tabs').getByRole('button', { name: 'Modes' }));
}

/** Press Study on an item's own page, or the way back from a mode, and land on the Study page. */
export async function goStudy(page: Page): Promise<void> {
  await ownStudyButton(page).click();
  await expect(page).toHaveURL(/#\/study$/);
}

/** A mode's or game's tile on the Study page. */
export function studyTile(page: Page, mode: string): Locator {
  return page.getByRole('main').getByRole('navigation', { name: /^(Study modes|Games)$/ }).getByRole('button', { name: new RegExp(`^${mode}\\b`) });
}

/** On the Study page: open "Change", tick exactly these rows, and confirm. */
export async function studyThese(page: Page, ...titles: RegExp[]): Promise<void> {
  await page.getByRole('main').getByRole('button', { name: 'Change' }).click();
  const picker = page.getByRole('dialog', { name: 'What do you want to study?' });
  const ticked = picker.getByRole('checkbox', { checked: true });
  while ((await ticked.count()) > 0) await ticked.first().uncheck();
  for (const title of titles) await picker.getByRole('checkbox', { name: title }).check();
  await picker.getByRole('button', { name: /^Study (this|\d+ together)$/ }).click();
  await expect(picker).toBeHidden();
}

/** Open an item page's "Ask AI" menu and pick one entry. */
export async function pickAsk(page: Page, item: string): Promise<void> {
  await page.getByRole('main').getByRole('button', { name: /^Ask AI about this/ }).click();
  await page.getByRole('menuitem', { name: item }).click();
}

/** Open a quiz's Settings, and with `more` the tools under More. */
export async function openQuizSettings(page: Page, more = false): Promise<Locator> {
  const panel = page.getByRole('region', { name: 'Quiz settings' });
  if (!(await panel.isVisible())) await page.getByRole('main').getByRole('button', { name: 'Settings', exact: true }).click();
  const toggle = panel.getByRole('button', { name: 'More', exact: true });
  if (more && (await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
  return panel;
}

/** Move one saved item into a folder from its ⋯ menu, on Notes or on Sets and quizzes, and see the toast. */
export async function moveRowToFolder(page: Page, title: string, folderName: string): Promise<void> {
  await pickMore(page, title, `Move to folder: ${title}`);
  await page.getByRole('main').getByLabel(`Folder for ${title}`).selectOption({ label: folderName });
  await expect(page.getByText(`Moved ${title} to ${folderName}.`)).toBeVisible();
}

/** Add a connection by its provider's name: the full list waits behind one button. */
export async function pickProvider(page: Page, name: string): Promise<void> {
  const add = page.getByRole('group', { name: 'Add a connection' });
  await add.getByRole('button', { name: /^(Choose an AI|Add another AI)/ }).click();
  await add.getByRole('button', { name, exact: true }).click();
}

/** On Settings → AI, open a connection's tile and its model list. */
export async function openModels(page: Page, name = 'Local server'): Promise<void> {
  await page.getByRole('button', { name: new RegExp(`^${name} `), expanded: false }).click();
  await page.getByRole('button', { name: 'Change model' }).click();
}

/** Connect the local mock AI server in Settings and make one of its models the default. */
export async function connectMock(page: Page, model: string): Promise<void> {
  await page.goto('/#/settings/ai');
  await pickProvider(page, 'Local server');
  await page.getByRole('textbox', { name: 'Server', exact: true }).fill(MOCK_BASE_URL);
  await page.getByRole('button', { name: 'Load list' }).click();
  await expect(page.getByText(/models found\./)).toBeVisible();
  await page.getByRole('checkbox', { name: model, exact: true }).check();
  await page.getByRole('button', { name: `Make ${model} the default` }).click();
}

/**
 * Fail unless the page itself cannot scroll sideways (1px of rounding is allowed).
 * Right after a viewport resize, CSS switches layout a frame before the React
 * media-query state does, so give the layout up to 2s to settle; overflow that
 * stays still fails, naming the elements that stick out.
 */
export async function expectNoHorizontalScroll(page: Page, label: string): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), { timeout: 2_000 })
    .toBeLessThanOrEqual(1)
    .catch(() => undefined);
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

/**
 * Open the newest Ask AI turn's activity sheet, where its saves (with Open
 * and Undo), failures and thinking are listed. The chat itself shows one
 * line at the top of each reply, naming the step under way while it runs.
 */
export async function openActivity(page: Page): Promise<Locator> {
  const sheet = page.getByRole('dialog', { name: 'Activity' });
  if (!(await sheet.isVisible().catch(() => false))) {
    // The reply's status line: "Worked for…" when done, the step under way while it runs.
    await page.locator('.worklog-toggle').last().click();
  }
  await expect(sheet).toBeVisible();
  return sheet;
}

/** Close the activity sheet so the chat behind it can be used again. */
export async function closeActivity(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Activity' })).toHaveCount(0);
}
