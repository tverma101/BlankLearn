import { expect, test } from '@playwright/test';

const MOCK = 'http://127.0.0.1:4319/v1';

test('the app uses a local OpenAI-compatible server for discovery, text, tools, 401 and 429', async ({ page, request }) => {
  const openAsk = async () => {
    const ask = page.getByRole('button', { name: 'Ask AI', exact: true });
    if ((await ask.getAttribute('aria-expanded')) !== 'true') await ask.click();
  };

  await page.goto('/#/settings/ai');
  await page.getByRole('button', { name: 'Local server' }).click();
  await page.getByRole('textbox', { name: 'Server', exact: true }).fill(MOCK);
  await page.getByRole('button', { name: 'Load list' }).click();
  await expect(page.getByText('6 models found.')).toBeVisible();

  // Text creation.
  await page.getByRole('checkbox', { name: 'mock-text' }).check();
  await page.getByRole('button', { name: 'Make mock-text the default' }).click();
  await page.goto('/#/create');
  await page.getByLabel('Topic or text').fill('Cells');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByText('Mock reply.', { exact: true }).first()).toBeVisible();

  // A tool call: Ask AI offers list_sets, the mock returns a call, and the
  // second request carries the tool result back to the same server.
  await page.goto('/#/settings/ai');
  await page.getByRole('checkbox', { name: 'mock-tool' }).check();
  await page.getByRole('button', { name: 'Make mock-tool the default' }).click();
  await openAsk();
  await page.getByLabel('Message').fill('What sets do I have?');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Mock reply.', { exact: true }).first()).toBeVisible();

  const seen = (await (await request.get('http://127.0.0.1:4319/__requests')).json()) as Array<{
    url: string;
    body?: { messages?: Array<{ role?: string }> };
  }>;
  expect(seen.some((entry) => entry.body?.messages?.some((message) => message.role === 'tool'))).toBe(true);
  expect(new Set(seen.map((entry) => entry.url))).toEqual(new Set(['/v1/models', '/v1/chat/completions']));

  // 401 and 429 render as errors, not as empty or fabricated answers.
  for (const [model, status] of [
    ['mock-401', 401],
    ['mock-429', 429]
  ] as const) {
    await page.goto('/#/settings/ai');
    await page.getByRole('checkbox', { name: model }).check();
    await page.getByRole('button', { name: `Make ${model} the default` }).click();
    await openAsk();
    await page.getByLabel('Message').fill('Hello');
    await page.getByRole('button', { name: 'Send' }).click();
    const alert = page.getByRole('alert');
    await expect(alert).toContainText(`(${status})`);
  }
});
