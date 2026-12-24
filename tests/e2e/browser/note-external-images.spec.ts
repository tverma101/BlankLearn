import { expect, test } from '@playwright/test';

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
    }]));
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
  await load.click();
  await expect(page.getByRole('img', { name: 'Example diagram' })).toBeVisible();
  await expect.poll(() => requests).toBe(1);
  expect(navigations).toBe(0);
  await expect(page).toHaveURL(/#\/note\/notee2e9001$/);
  expect(page.context().pages()).toHaveLength(1);
});
