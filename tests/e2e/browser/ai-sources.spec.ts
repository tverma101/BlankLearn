import { expect, test, type Page } from '@playwright/test';
import { MOCK_ORIGIN, connectMock, noteSource } from './helpers';

/**
 * AI sources (issue #294) against the mock AI server, silently: the suite
 * launches Chromium with --mute-audio and a fake microphone (see
 * playwright.config.ts), speech synthesis and media playback are stubbed,
 * and nothing audible or permission-gated is exercised for real.
 */

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const synth = {
      cancel: () => undefined,
      speak: () => undefined,
      pause: () => undefined,
      resume: () => undefined,
      getVoices: () => []
    };
    Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
    HTMLMediaElement.prototype.play = () => Promise.resolve();
    HTMLMediaElement.prototype.pause = () => undefined;
  });
});

async function mockRequests(page: Page): Promise<Array<{ url: string; body: string }>> {
  const entries = await page.evaluate(async (origin) => {
    const response = await fetch(`${origin}/__requests`);
    return (await response.json()) as Array<{ url: string; body?: unknown }>;
  }, MOCK_ORIGIN);
  return entries.map((entry) => ({
    url: entry.url,
    body: typeof entry.body === 'string' ? entry.body : JSON.stringify(entry.body ?? '')
  }));
}

async function chatCount(page: Page): Promise<number> {
  return (await mockRequests(page)).filter((r) => r.url === '/v1/chat/completions').length;
}

async function setup(page: Page, modelId: string): Promise<void> {
  await connectMock(page, modelId);
  await page.evaluate(async (origin) => {
    await fetch(`${origin}/__reset`, { method: 'POST' });
  }, MOCK_ORIGIN);
  await page.goto('/#/ask');
}

async function openAttach(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Study actions' }).click();
  await page.getByRole('menuitem', { name: /Attach files/ }).click();
  await expect(page.getByText('Drop files here')).toBeVisible();
}

/** Ask for a study pack now the source is attached. */
async function makeEverything(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Study pack', exact: true }).click();
}

test('photos added to a folder are a source: Ask AI opens them, and their text can be read out and studied', async ({ page }) => {
  await setup(page, 'mock-vision-library');
  await page.goto('/#/notes');
  await page.getByRole('main').getByRole('button', { name: 'Add sources' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add sources' });
  // Two different pictures: the page's own screenshots, so a real browser decodes and resizes them.
  const board = await page.screenshot({ type: 'jpeg' });
  const slide = await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: 300, height: 200 } });
  await dialog.getByLabel('Source files').setInputFiles([
    { name: 'IMG_2041.jpg', mimeType: 'image/jpeg', buffer: board },
    { name: 'whiteboard.png', mimeType: 'image/png', buffer: slide },
    { name: 'osmosis.md', mimeType: 'text/markdown', buffer: Buffer.from('# Osmosis\n\n- **Osmosis**: water moving across a membrane\n') }
  ]);
  await expect(dialog.getByText('1 note and 2 photos')).toBeVisible({ timeout: 15_000 });
  await dialog.getByLabel('Save in').selectOption({ label: 'New folder…' });
  await dialog.getByLabel('New folder name').fill('Biology');
  await dialog.getByLabel('New folder name').press('Enter');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();

  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: 'Biology' })).toBeVisible();
  await expect(main.getByRole('button', { name: /Osmosis/ }).first()).toBeVisible();
  await expect(main.locator('.photo-thumb img')).toHaveCount(2);

  // The whole folder as the source: the model lists it, opens each photo, and gets the pictures.
  await main.getByRole('button', { name: 'Study folder' }).click();
  await expect(page.getByText('Whole folder · 1 item · 2 photos')).toBeVisible();
  await page.getByRole('button', { name: /^Make a custom set/ }).click();
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('group', { name: /Needs your OK: Look in your folder/ }).getByRole('button', { name: 'Share this result' }).click();
  for (let i = 0; i < 2; i += 1) {
    await page.getByRole('group', { name: /Needs your OK: Read your note/ }).getByRole('button', { name: 'Share this result' }).click();
  }
  await expect(page.getByText('I looked at 2 pictures in that folder.')).toBeVisible({ timeout: 15_000 });

  // Read out, the photos join the folder's study set; after a reload they are still there.
  await page.getByRole('button', { name: 'Close Ask AI' }).click();
  await page.getByRole('button', { name: 'Turn into text' }).click();
  await expect(page.getByText('Text added under 2 photos.')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Whole folder · 3 items')).toBeVisible();
  await page.goto('/#/notes');
  await page.reload();
  await page.getByRole('main').getByRole('button', { name: /Biology/ }).first().click();
  await page.getByRole('button', { name: /IMG 2041/ }).first().click();
  await expect(page.locator('.note-read img')).toBeVisible();
  await expect(page.locator('.note-read')).toContainText('makes proteins');
});

test('photo becomes notes, cards and a quiz in one Ask AI make, and saves', async ({ page }) => {
  await setup(page, 'mock-vision-create');
  await openAttach(page);
  await page.getByRole('region', { name: 'Files' }).locator('input[type="file"]').setInputFiles({ name: 'cells.png', mimeType: 'image/png', buffer: PNG_1X1 });
  await expect(page.getByText('Photo: cells.png')).toBeVisible({ timeout: 15_000 });

  await makeEverything(page);

  await expect(page.getByText('makes ATP').first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('group', { name: '1 card' })).toBeVisible();
  await expect(page.getByText('What makes ATP?').first()).toBeVisible();

  const lastChat = (await mockRequests(page)).filter((r) => r.url === '/v1/chat/completions').at(-1);
  expect(lastChat?.body).toContain('image_url');

  // The cards save from the chat preview, through the editor.
  await page.getByRole('button', { name: 'Save to a set' }).click();
  await page.getByRole('button', { name: /Save 1 card/ }).click();
  await expect(page.getByText(/saved/i).first()).toBeVisible({ timeout: 15_000 });
});

test('a model that cannot take pictures is refused before anything is sent', async ({ page }) => {
  await setup(page, 'mock-text');
  await openAttach(page);
  await page.getByRole('region', { name: 'Files' }).locator('input[type="file"]').setInputFiles({ name: 'cells.png', mimeType: 'image/png', buffer: PNG_1X1 });
  await expect(page.getByText('Photo: cells.png')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/can’t take pictures/).first()).toBeVisible();

  const before = await chatCount(page);
  await makeEverything(page);
  await expect(page.getByRole('alert')).toContainText('mock-text can’t take pictures, so nothing was sent');
  expect(await chatCount(page)).toBe(before);
});

test('a YouTube link is refused plainly for a model without video, with no request sent', async ({ page }) => {
  await setup(page, 'mock-text');
  await openAttach(page);
  await page.getByLabel('Paste text or a YouTube link').fill('https://www.youtube.com/watch?v=abc123XYZ_-');
  await page.getByRole('button', { name: 'Add link' }).click();
  await expect(page.getByText(/YouTube:/).first()).toBeVisible();
  await expect(page.getByText(/paste the video’s transcript/).first()).toBeVisible();

  const before = await chatCount(page);
  await makeEverything(page);
  await expect(page.getByRole('alert')).toContainText('can’t take a YouTube link, so nothing was sent');
  await expect(page.getByRole('alert')).toContainText('paste the video’s transcript instead');
  expect(await chatCount(page)).toBe(before);
});

test('YouTube link goes to a Gemini model as a video part, with a transcript note', async ({ page }) => {
  await setup(page, 'google/gemini-mock-create');
  await openAttach(page);
  await page.getByLabel('Paste text or a YouTube link').fill('https://www.youtube.com/watch?v=abc123XYZ_-');
  await page.getByRole('button', { name: 'Add link' }).click();
  await expect(page.getByText(/YouTube:/).first()).toBeVisible();

  await makeEverything(page);

  await expect(page.getByText('Ribosomes make proteins').first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('makes ATP').first()).toBeVisible();
  const lastChat = (await mockRequests(page)).filter((r) => r.url === '/v1/chat/completions').at(-1);
  expect(lastChat?.body).toContain('video_url');
  expect(lastChat?.body).toContain('abc123XYZ_-');
});

test('a microphone recording becomes a transcript note plus notes, cards and a quiz', async ({ page }) => {
  await setup(page, 'mock-omni-create');
  await openAttach(page);
  // Recording lives in the one drop zone, next to Choose files.
  await page.getByRole('region', { name: 'Files' }).getByRole('button', { name: 'Record audio' }).click();
  await expect(page.getByRole('button', { name: 'Stop and attach' })).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(1_500);
  await page.getByRole('button', { name: 'Stop and attach' }).click();
  await expect(page.getByText(/Audio: Recording/).first()).toBeVisible({ timeout: 20_000 });

  await makeEverything(page);

  await expect(page.getByText('Ribosomes make proteins').first()).toBeVisible({ timeout: 25_000 });
  await expect(page.getByText('makes ATP').first()).toBeVisible();
  const lastChat = (await mockRequests(page)).filter((r) => r.url === '/v1/chat/completions').at(-1);
  expect(lastChat?.body).toContain('input_audio');

  // The reply (transcript included) saves as a note from the chat.
  await page.getByRole('button', { name: 'Save as note' }).click();
  await expect(page.getByText(/saved/i).first()).toBeVisible({ timeout: 15_000 });
  await page.goto('/#/notes');
  await expect(page.getByRole('region', { name: 'Notes' })).toBeVisible();
  await page.getByRole('region', { name: 'Notes' }).getByRole('button', { name: /Untitled note/ }).first().click();
  await expect(await noteSource(page)).toHaveValue(/Ribosomes make proteins/, { timeout: 15_000 });
});
