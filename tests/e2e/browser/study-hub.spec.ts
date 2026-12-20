import { expect, test } from '@playwright/test';
import { goStudy } from './helpers';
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
      await expect(page.getByRole('heading', { name: 'Practice test' })).toBeVisible();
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

/** Opens the Study page's picker, clears it, and studies the items named. */
async function studyThese(page: import('@playwright/test').Page, ...titles: RegExp[]): Promise<void> {
  await page.getByRole('main').getByRole('button', { name: 'Change' }).click();
  const picker = page.getByRole('dialog', { name: 'What do you want to study?' });
  const ticked = picker.getByRole('checkbox', { checked: true });
  while ((await ticked.count()) > 0) await ticked.first().uncheck();
  for (const title of titles) await picker.getByRole('checkbox', { name: title }).check();
  await picker.getByRole('button', { name: /^Study (this|\d+ together)$/ }).click();
  await expect(picker).toBeHidden();
}

test('the empty hub offers a start and studies the sample', async ({ page }) => {
  await page.goto('/#/study');
  await expect(page.getByText(/try it on a built-in biology sample/)).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: 'Add sources' }).click();
  await expect(page.getByRole('dialog', { name: 'Add sources' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('navigation', { name: 'Study modes' }).getByRole('button', { name: /^Learn/ }).click();
  await expect(page).toHaveURL(/#\/set\/sample000\/learn$/);
  await expect(page.getByText(/needs/)).toHaveCount(0);
  // Trying the sample does not put it in the library as a set of the learner's own.
  await page.goto('/#/library');
  await expect(page.getByText('Nothing saved yet')).toBeVisible();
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

// A quiz reaches the library only from the AI maker or a share link, so this
// test arrives the way a learner with a received link would: open it, save it.
test('a quiz can be picked in the hub and studied from', async ({ page }) => {
  const { deflateSync } = await import('fflate');
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c;
  }
  const crc32 = (bytes: Uint8Array): number => {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  };
  const plain = Buffer.from(
    JSON.stringify({
      v: 1,
      kind: 'quiz',
      title: 'Respiration quiz',
      questions: [
        { prompt: 'What gas do plants release?', choices: ['Oxygen', 'Carbon dioxide'], answer: 0, why: 'Photosynthesis releases oxygen.' },
        { prompt: 'What pigment is green?', choices: ['Haemoglobin', 'Chlorophyll'], answer: 1, why: 'Chlorophyll is the green pigment.' }
      ]
    }),
    'utf8'
  );
  const envelope = Buffer.concat([Buffer.from([(crc32(plain) >>> 24) & 0xff, (crc32(plain) >>> 16) & 0xff, (crc32(plain) >>> 8) & 0xff, crc32(plain) & 0xff]), Buffer.from(deflateSync(plain, { level: 9 }))]);
  const payload = `v1.${envelope.toString('base64url')}`;

  await page.goto(`/#/shared/${payload}`);
  await page.getByRole('button', { name: 'Save to my library' }).click();
  await expect(page.getByText('Saved to your library')).toBeVisible();

  await page.goto('/#/study');
  await studyThese(page, /^Respiration quiz/);
  await expect(page.locator('.study-source-name')).toHaveText('Respiration quiz');
  await page.getByRole('button', { name: /^Flashcards Flip cards/ }).click();
  await page.waitForURL(/#\/set\/[^/]+\/flashcards$/, { timeout: 30_000 });
  await expect(page.locator('button.flash-card')).toBeVisible();
});
