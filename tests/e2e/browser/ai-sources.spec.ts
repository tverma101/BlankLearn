import { expect, test, type Page } from '@playwright/test';
import { MOCK_ORIGIN, connectMock } from './helpers';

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
  await page.goto('/#/create');
}

async function openAttach(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Attach files' }).click();
  await expect(page.getByText('Photos & scans')).toBeVisible();
}

async function ensurePart(page: Page, label: string): Promise<void> {
  const box = page.getByLabel(label);
  if (!(await box.isChecked())) await box.check();
}

test('photo becomes notes, cards and a quiz in one Make, and saves', async ({ page }) => {
  await setup(page, 'mock-vision-create');
  await openAttach(page);
  await page.locator('input[type="file"][accept*="image"]').setInputFiles({ name: 'cells.png', mimeType: 'image/png', buffer: PNG_1X1 });
  await expect(page.getByText('Photo: cells.png')).toBeVisible({ timeout: 15_000 });

  await ensurePart(page, 'Notes');
  await ensurePart(page, 'Flashcards');
  await ensurePart(page, 'Quiz');
  await page.getByRole('button', { name: 'Make', exact: true }).click();

  await expect(page.getByRole('region', { name: 'Notes' })).toContainText('makes ATP', { timeout: 20_000 });
  await expect(page.getByRole('region', { name: 'Flashcards' })).toContainText('1 card');
  await expect(page.getByRole('region', { name: 'Quiz' })).toContainText('What makes ATP?');

  const lastChat = (await mockRequests(page)).filter((r) => r.url === '/v1/chat/completions').at(-1);
  expect(lastChat?.body).toContain('image_url');

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  // The Make screen stays put and links to each saved item.
  const saved = page.getByLabel('Saved items');
  await expect(saved.getByRole('link', { name: 'Open notes' })).toBeVisible({ timeout: 15_000 });
  await expect(saved.getByRole('link', { name: 'Open flashcards' })).toBeVisible();
  await expect(saved.getByRole('link', { name: 'Open quiz' })).toBeVisible();
  await expect(saved.getByRole('link', { name: 'Open transcript' })).toHaveCount(0);
});

test('a model that cannot take pictures is refused before anything is sent', async ({ page }) => {
  await setup(page, 'mock-text');
  await openAttach(page);
  await page.locator('input[type="file"][accept*="image"]').setInputFiles({ name: 'cells.png', mimeType: 'image/png', buffer: PNG_1X1 });
  await expect(page.getByText('Photo: cells.png')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/can’t take pictures/).first()).toBeVisible();

  const before = await chatCount(page);
  await page.getByRole('button', { name: 'Make', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('mock-text can’t take pictures, so nothing was sent');
  expect(await chatCount(page)).toBe(before);
});

test('a YouTube link is refused plainly for a model without video, with no request sent', async ({ page }) => {
  await setup(page, 'mock-text');
  await openAttach(page);
  await page.getByLabel('YouTube link').fill('https://www.youtube.com/watch?v=abc123XYZ_-');
  await page.getByRole('button', { name: 'Add link' }).click();
  await expect(page.getByText(/YouTube:/).first()).toBeVisible();
  await expect(page.getByText(/paste the video’s transcript/).first()).toBeVisible();

  const before = await chatCount(page);
  await page.getByRole('button', { name: 'Make', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('can’t take a YouTube link, so nothing was sent');
  await expect(page.getByRole('alert')).toContainText('paste the video’s transcript instead');
  expect(await chatCount(page)).toBe(before);
});

test('YouTube link goes to a Gemini model as a video part, with a transcript note', async ({ page }) => {
  await setup(page, 'google/gemini-mock-create');
  await openAttach(page);
  await page.getByLabel('YouTube link').fill('https://www.youtube.com/watch?v=abc123XYZ_-');
  await page.getByRole('button', { name: 'Add link' }).click();
  await expect(page.getByText(/YouTube:/).first()).toBeVisible();

  await ensurePart(page, 'Notes');
  await ensurePart(page, 'Flashcards');
  await ensurePart(page, 'Quiz');
  await page.getByRole('button', { name: 'Make', exact: true }).click();

  await expect(page.getByRole('region', { name: 'Transcript' })).toContainText('Ribosomes make proteins', { timeout: 20_000 });
  await expect(page.getByRole('region', { name: 'Notes' })).toContainText('makes ATP');
  const lastChat = (await mockRequests(page)).filter((r) => r.url === '/v1/chat/completions').at(-1);
  expect(lastChat?.body).toContain('video_url');
  expect(lastChat?.body).toContain('abc123XYZ_-');
});

test('a microphone recording becomes a transcript note plus notes, cards and a quiz', async ({ page }) => {
  await setup(page, 'mock-omni-create');
  await openAttach(page);
  await page.getByRole('button', { name: 'Record audio' }).click();
  await expect(page.getByRole('button', { name: 'Stop and attach' })).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(1_500);
  await page.getByRole('button', { name: 'Stop and attach' }).click();
  await expect(page.getByText(/Audio: Recording/).first()).toBeVisible({ timeout: 20_000 });

  await ensurePart(page, 'Notes');
  await ensurePart(page, 'Flashcards');
  await ensurePart(page, 'Quiz');
  await page.getByRole('button', { name: 'Make', exact: true }).click();

  await expect(page.getByRole('region', { name: 'Transcript' })).toContainText('Ribosomes make proteins', { timeout: 25_000 });
  await expect(page.getByRole('region', { name: 'Notes' })).toContainText('makes ATP');
  const lastChat = (await mockRequests(page)).filter((r) => r.url === '/v1/chat/completions').at(-1);
  expect(lastChat?.body).toContain('input_audio');

  // The transcript saves as its own note, linked beside the study notes.
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const saved = page.getByLabel('Saved items');
  await expect(saved.getByRole('link', { name: 'Open notes' })).toBeVisible({ timeout: 15_000 });
  await saved.getByRole('link', { name: 'Open transcript' }).click();
  await expect(page.getByText('Ribosomes make proteins').first()).toBeVisible();
});
