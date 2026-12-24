import { expect, test } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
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
  await page.getByRole('button', { name: /^More for / }).click();
  await page.getByRole('menuitem', { name: 'Make a presentation' }).click();

  // The deck page opens on the new presentation.
  await page.waitForURL(/#\/deck\//);
  await expect(page.getByLabel('Presentation title')).toHaveValue('Photosynthesis');
  await expect(page.getByText('Slide 1 of 3', { exact: true })).toBeVisible();

  // Downloading PowerPoint yields a real .pptx package with the slide text in it.
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download PowerPoint' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('photosynthesis.pptx');
  const parts = unzipSync(readFileSync(await download.path()));
  const slideXml = strFromU8(parts['ppt/slides/slide2.xml'] ?? new Uint8Array());
  expect(slideXml).toContain('How it works');
  expect(slideXml).toContain('Chlorophyll absorbs sunlight');
  expect(strFromU8(parts['ppt/slides/slide3.xml'] ?? new Uint8Array())).toContain('→');
  // The diagram is drawn as a picture: a PNG with something in it.
  const picture = Object.entries(parts).find(([path]) => path.startsWith('ppt/media/'));
  expect([...(picture?.[1].slice(0, 4) ?? [])]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  expect(picture![1].length).toBeGreaterThan(2000);
  await expect(page.getByText('Downloaded “photosynthesis.pptx”.')).toBeVisible();

  // The deck page still fits a phone-width screen.
  await page.setViewportSize({ width: 390, height: 844 });
  // The top bar becomes the phone tabs once the width change lands.
  await expect(page.locator('.stage')).toHaveClass(/is-phone/);
  await expectNoHorizontalScroll(page, 'deck page at 390px');
});
