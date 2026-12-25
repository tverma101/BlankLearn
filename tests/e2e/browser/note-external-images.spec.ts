import { expect, test } from '@playwright/test';
import { pickMore } from './helpers';

test('a saved Markdown note never contacts an external image host before a click', async ({ page }) => {
  const url = 'https://example.invalid/note-image.png';
  // Synthetic imported note; intercept the URL so this test cannot contact a real host.
  await page.addInitScript((image) => {
    if (sessionStorage.getItem('external-image-seeded')) return;
    sessionStorage.setItem('external-image-seeded', '1');
    const now = Date.now();
    localStorage.setItem('blanklearn:notes:v1', JSON.stringify([{
      id: 'notee2e9001', title: 'Imported example',
      body: `Diagram: [![Example diagram](${image})](https://example.invalid/unwanted-navigation)`, folderId: null, createdAt: now, updatedAt: now, setId: null
    },{
      id:'notee2e9002', title:'Second example',
      body:`![Second diagram](${image})`, folderId:null, createdAt:now, updatedAt:now, setId:null
    }]));
    const snapshots: Array<{ urls: string[]; text: string }> = [];
    Object.assign(window, { printSnapshots: snapshots });
    window.print = () => {
      const sheet = document.querySelector('.print-notes-sheet')!;
      snapshots.push({ urls: [...sheet.querySelectorAll('img')].map(img => img.src), text: sheet.textContent ?? '' });
      window.dispatchEvent(new Event('afterprint'));
    };
  }, url);
  let requests = 0;
  let navigations = 0;
  await page.route('https://example.invalid/unwanted-navigation', async (route) => { navigations++; await route.abort(); });
  await page.route(url, async (route) => {
    requests += 1;
    expect(route.request().headers().referer).toBeUndefined();
    await route.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64') });
  });
  await page.goto('/#/note/notee2e9001');
  const load = page.getByRole('button', { name: 'Load external image from example.invalid' });
  await expect(load).toBeVisible();
  expect(requests).toBe(0);
  await expect(page.getByRole('img', { name: 'Example diagram' })).toHaveCount(0);
  const snapshots = () => page.evaluate(() => (window as unknown as { printSnapshots: Array<{ urls: string[]; text: string }> }).printSnapshots);
  await pickMore(page, 'Imported example', 'Print');
  await expect.poll(snapshots).toEqual([{ urls: [], text: expect.stringContaining('external image not loaded') }]);
  expect(requests).toBe(0);
  await load.click();
  await expect(page.getByRole('img', { name: 'Example diagram' })).toBeVisible();
  await expect.poll(() => requests).toBe(1);
  expect(navigations).toBe(0);
  await expect(page).toHaveURL(/#\/note\/notee2e9001$/);
  expect(page.context().pages()).toHaveLength(1);
  await pickMore(page, 'Imported example', 'Print');
  await expect.poll(async () => (await snapshots())[1]?.urls).toEqual([url]);
  const afterApproved = requests;
  await page.goto('/#/note/notee2e9002');
  await expect(page.getByRole('button', {name:'Load external image from example.invalid'})).toBeVisible();
  await pickMore(page, 'Second example', 'Print');
  await expect.poll(async () => (await snapshots())[2]?.urls).toEqual([]);
  expect(requests).toBe(afterApproved);
});
