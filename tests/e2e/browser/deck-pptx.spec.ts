import { expect, test } from '@playwright/test';
import { unzipSync } from 'fflate';
import { readFileSync } from 'node:fs';
import { expectNoHorizontalScroll } from './helpers';

/**
 * A saved note becomes a presentation with "Make a presentation", and the
 * deck downloads as a real PowerPoint file with "Download PowerPoint".
 * Browsers run headless and silent: no audio, no speech.
 */

test.use({ launchOptions: { args: ['--mute-audio'] } });

const NOTE_BODY = [
  '## How it works',
  '',
  'Plants take in **sunlight** and turn it into food.',
  '',
  '- Chlorophyll absorbs sunlight',
  '- Water splits and releases oxygen',
  '',
  '```mermaid',
  'graph TD',
  'A[Sunlight] --> B[Sugar]',
  '```',
  '',
  '## Why it matters',
  '',
  '$$6CO_2 + 6H_2O \\rightarrow C_6H_{12}O_6 + 6O_2$$'
].join('\n');

test('makes a presentation from a note and downloads its PowerPoint file', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as {
      speechSynthesis?: unknown;
      HTMLMediaElement: typeof HTMLMediaElement;
    };
    w.speechSynthesis = {
      speak() {},
      cancel() {},
      getVoices: () => [],
      speaking: false,
      pending: false,
      paused: false,
      addEventListener() {},
      removeEventListener() {}
    };
    w.HTMLMediaElement.prototype.play = function play() {
      return Promise.resolve();
    };
  });

  await page.goto('/');
  await page.evaluate((body) => {
    localStorage.clear();
    localStorage.setItem(
      'blanklearn:notes:v1',
      JSON.stringify([
        {
          id: 'notepptx01',
          title: 'Photosynthesis',
          body,
          folderId: null,
          createdAt: 1767225600000,
          updatedAt: 1767225600000
        }
      ])
    );
    localStorage.setItem('blanklearn:folders:v1', '[]');
    localStorage.setItem('blanklearn:recent:v1', '[]');
  }, NOTE_BODY);

  // The note opens, and its action builds the deck on this device.
  // (Reloaded first so the seeded library is picked up, as in seedLibrary.)
  await page.reload();
  await page.goto('/#/note/notepptx01');
  await expect(page.getByLabel('Note title')).toHaveValue('Photosynthesis');
  await page.getByRole('button', { name: 'Make a presentation' }).click();

  // The deck page opens on the new presentation.
  await page.waitForURL(/#\/deck\//);
  await expect(page.getByLabel('Presentation title')).toHaveValue('Photosynthesis');
  await expect(page.getByText(/3 slides/)).toBeVisible();
  await page.screenshot({ path: '/tmp/blanklearn-deck-page.png' });

  // Downloading PowerPoint yields a real .pptx package with the slide text in it.
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download PowerPoint' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('photosynthesis.pptx');
  const filePath = await download.path();
  expect(filePath).toBeTruthy();
  const savedPath = '/tmp/blanklearn-e2e.pptx';
  await download.saveAs(savedPath);

  const parts = unzipSync(readFileSync(savedPath));
  const slideXml = new TextDecoder().decode(parts['ppt/slides/slide2.xml'] ?? new Uint8Array());
  expect(slideXml).toContain('How it works');
  expect(slideXml).toContain('Chlorophyll absorbs sunlight');
  expect(slideXml).toContain('not in PowerPoint');
  expect(parts['ppt/presentation.xml']).toBeTruthy();
  expect(parts['[Content_Types].xml']).toBeTruthy();

  // The learner is told a visual became a text box.
  await expect(page.getByText(/shown as labelled text boxes/)).toBeVisible();

  // The deck page still fits a phone-width screen.
  await page.setViewportSize({ width: 390, height: 844 });
  await expectNoHorizontalScroll(page, 'deck page at 390px');
  await page.screenshot({ path: '/tmp/blanklearn-deck-page-390.png' });
});
