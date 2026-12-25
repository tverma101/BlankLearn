import { expect, test } from '@playwright/test';
import { connectMock, notesRegion, pickAsk, pickMore, seedLibrary, SEED } from './helpers';

// Silent by construction: no audio output, and speech plus media playback are
// stubbed in-page so the spec hears nothing and asserts on the calls instead.
test.use({ launchOptions: { args: ['--mute-audio'] } });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const voices = [
      { lang: 'en-US', name: 'Stub Host', default: true },
      { lang: 'en-US', name: 'Stub Guest' }
    ];
    const spoken: string[] = [];
    (window as unknown as { __spoken: string[] }).__spoken = spoken;
    class StubUtterance {
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      lang = '';
      voice: unknown = null;
      rate = 1;
      constructor(public text: string) {}
    }
    (window as unknown as { SpeechSynthesisUtterance: typeof StubUtterance }).SpeechSynthesisUtterance = StubUtterance;
    const synth = {
      onvoiceschanged: null as (() => void) | null,
      getVoices: () => voices,
      speak: (u: InstanceType<typeof StubUtterance>) => {
        spoken.push(u.text);
        setTimeout(() => u.onend?.(), 0);
      },
      cancel: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    };
    Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
    HTMLMediaElement.prototype.play = () => Promise.resolve();
  });
});

test('a cited answer links to the passage, and a fabricated citation is marked unverified', async ({ page }) => {
  await seedLibrary(page);
  await connectMock(page, 'mock-citations');

  // Ask AI with the seeded note attached, so its text is the cited material.
  await page.goto('/#/ask');
  await page.getByRole('button', { name: 'Study actions' }).click();
  await page.getByRole('menuitem', { name: /Attach notes/ }).click();
  await page.getByRole('menuitem', { name: /Photosynthesis note/ }).click();
  await expect(page.getByText('Note: Photosynthesis note')).toBeVisible();

  await page.getByRole('textbox', { name: 'Message' }).fill('What does chlorophyll absorb?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();

  await expect(page.getByText('Chlorophyll absorbs sunlight to drive photosynthesis.')).toBeVisible();
  const source = page.getByRole('button', { name: 'Source 1: Photosynthesis note' });
  await expect(source).toBeVisible();
  // One paragraph: a citation never breaks the reply.
  await expect(page.locator('.chat-md:has(.cite-chip) > p')).toHaveCount(1);

  // The invented quote says it was not found, never a source link.
  await page.getByRole('button', { name: 'Not found in your notes' }).click();
  const quote = page.locator('.cite-quote');
  await expect(quote).toContainText('This quote is not in your notes.');
  await expect(quote).toContainText('Penguins photosynthesise by moonlight in winter');
  await expect(quote.getByRole('button')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Penguins/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Penguins/ })).toHaveCount(0);

  // Following the verified citation lands on the note with the passage marked.
  await source.click();
  await expect(page.locator('.cite-claim')).toHaveText('Chlorophyll absorbs sunlight to drive photosynthesis.');
  await quote.getByRole('button', { name: 'Open note' }).click();
  await expect(page).toHaveURL(new RegExp(`#/note/${SEED.noteId}`));
  // Painted with the CSS Custom Highlight API: the note's DOM is left alone.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const h = (CSS as unknown as { highlights?: Map<string, Iterable<Range>> }).highlights?.get('blanklearn-cite');
        return h ? [...h].map((r) => r.toString()).join(' ') : '';
      })
    )
    .toContain('absorbs sunlight');
  await expect(page.locator('.note-read mark')).toHaveCount(0);
  await expect(page.getByText(/Highlighted from Ask AI/)).toBeVisible();
  await expect(notesRegion(page)).toHaveCount(0);
});

test('note page buttons start a quiz in one click and play an audio overview aloud', async ({ page }) => {
  await seedLibrary(page);
  await connectMock(page, 'mock-citations');

  await page.goto(`/#/note/${SEED.noteId}`);

  // Audio overview: present with stub voices, and playing talks to the stub.
  await pickMore(page, 'Photosynthesis note', 'Audio overview');
  const player = page.getByRole('region', { name: /Audio overview: Photosynthesis note/ });
  await expect(player).toBeVisible();
  await player.getByRole('button', { name: 'Play audio overview' }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken.join(' ')))
    .toContain('go through Photosynthesis note together');

  // Quiz me: one click opens Ask AI and sends, with the note attached.
  await pickAsk(page, 'Quiz me');
  await expect(page.getByText('Chlorophyll absorbs sunlight to drive photosynthesis.')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Source 1: Photosynthesis note' })).toBeVisible();
});
