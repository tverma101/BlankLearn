import { expect, test } from '@playwright/test';
import { MOCK_BASE_URL, expectNoHorizontalScroll } from './helpers';

const MOCK = MOCK_BASE_URL;
/** The mock server's own origin, for its /__requests log. */
const MOCK_ORIGIN = MOCK.replace(/\/v1\/?$/, '');

test('the app uses a local OpenAI-compatible server for discovery, text, tools, 401 and 429', async ({ page, request }) => {
  const openAsk = () => page.goto('/#/ask');

  await page.goto('/#/settings/ai');
  await page.getByRole('button', { name: 'Local server' }).click();
  await page.getByRole('textbox', { name: 'Server', exact: true }).fill(MOCK);
  await page.getByRole('button', { name: 'Load list' }).click();
  await expect(page.getByText('21 models found.')).toBeVisible();

  // Text creation.
  await page.getByRole('checkbox', { name: 'mock-text' }).check();
  await page.getByRole('button', { name: 'Make mock-text the default' }).click();
  await page.goto('/#/create');
  await page.getByLabel('What are you studying?').fill('Cells');
  await page.getByRole('button', { name: 'Make', exact: true }).click();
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

  const seen = (await (await request.get(`${MOCK_ORIGIN}/__requests`)).json()) as Array<{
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

test('Ask AI draws a streamed diagram, chart, graph and progress view without loading anything else', async ({ page }) => {
  const outside: string[] = [];
  page.on('request', (req) => {
    const url = new URL(req.url());
    // The app's own web fonts are the only other origin it uses.
    if (!['localhost', '127.0.0.1', 'fonts.googleapis.com', 'fonts.gstatic.com'].includes(url.hostname)) outside.push(req.url());
  });

  await page.goto('/#/settings/ai');
  await page.getByRole('button', { name: 'Local server' }).click();
  await page.getByRole('textbox', { name: 'Server', exact: true }).fill(MOCK);
  await page.getByRole('button', { name: 'Load list' }).click();
  await page.getByRole('checkbox', { name: 'mock-visuals' }).check();
  await page.getByRole('button', { name: 'Make mock-visuals the default' }).click();

  await page.goto('/#/ask');
  await page.getByRole('textbox', { name: 'Message' }).fill('Show me');
  await page.getByRole('button', { name: 'Send', exact: true }).click();

  const diagram = page.getByRole('figure', { name: 'Diagram · flowchart' });
  await expect(diagram.getByRole('img', { name: 'Diagram · flowchart' })).toBeVisible();
  await expect(diagram).toContainText('Calvin cycle');

  const chart = page.getByRole('figure', { name: 'Chart · Boiling points of alkanes' });
  await expect(chart.getByRole('img', { name: 'Chart · Boiling points of alkanes' })).toBeVisible();
  await chart.getByRole('button', { name: 'Data' }).click();
  await expect(chart.getByRole('cell', { name: '-162' })).toBeVisible();

  const graph = page.getByRole('figure', { name: 'Graph · sin x and its derivative' });
  await expect(graph.getByRole('img', { name: 'Graph · sin x and its derivative' })).toBeVisible();
  await graph.getByRole('button', { name: 'Expand graph' }).click();
  const dialog = page.getByRole('dialog', { name: 'Graph · sin x and its derivative' });
  await expect(dialog.getByRole('img')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await expect(page.getByRole('figure', { name: 'Your progress · All sets' })).toContainText('Nothing is scheduled yet');
  await expect(page.getByText(/Couldn’t draw/)).toHaveCount(0);
  expect(outside).toEqual([]);
});

test('Ask AI memory: a save shows its card with Undo, the next chat sends the snapshot, and this-chat off omits it', async ({ page, request }) => {
  const requests = async () =>
    (await (await request.get(`${MOCK_ORIGIN}/__requests`)).json()) as Array<{
      url: string;
      body?: { messages?: Array<{ role?: string; content?: unknown }>; tools?: Array<{ function?: { name?: string } }> };
    }>;
  const chats = (list: Awaited<ReturnType<typeof requests>>) => list.filter((r) => r.url === '/v1/chat/completions');

  await page.goto('/#/settings/ai');
  await page.getByRole('button', { name: 'Local server' }).click();
  await page.getByRole('textbox', { name: 'Server', exact: true }).fill(MOCK);
  await page.getByRole('button', { name: 'Load list' }).click();
  await page.getByRole('checkbox', { name: 'mock-memory' }).check();
  await page.getByRole('button', { name: 'Make mock-memory the default' }).click();
  await page.goto('/#/ask');

  // The model saves a memory: the card shows the entry with Undo.
  await page.getByLabel('Message').fill('____memory_add____ Please remember my exam');
  await page.getByRole('button', { name: 'Send' }).click();
  // Scoped to the card: the work log's screen-reader status briefly says the same words.
  await expect(page.getByRole('group', { name: /^Done: Remembered:/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Undo' }).first()).toBeVisible();
  await expect(page.getByText('Saved to memory.', { exact: true }).first()).toBeVisible();
  const firstChat = chats(await requests());
  const firstBody = JSON.stringify(firstChat[firstChat.length - 2]?.body ?? {});
  expect(firstBody).not.toContain('Learner is studying cell biology'); // frozen snapshot predates the save

  // Undo really removes the entry, and asking again saves it again.
  await page.getByRole('button', { name: 'Undo' }).first().click();
  await expect(page.getByText('Undone.', { exact: true }).first()).toBeVisible();
  await page.getByLabel('Message').fill('____memory_add____ Once more');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Saved to memory.', { exact: true }).last()).toBeVisible();

  // A new chat's first request carries the frozen snapshot and offers the tool.
  await page.getByRole('button', { name: 'New chat' }).click();
  const beforeNew = chats(await requests()).length;
  await page.getByLabel('Message').fill('____memory_add____ What am I studying?');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Saved to memory.', { exact: true }).last()).toBeVisible();
  const newChatBody = JSON.stringify(chats(await requests())[beforeNew]?.body ?? {});
  expect(newChatBody).toContain('Learner is studying cell biology and has an exam on 12 June');
  expect(newChatBody).toContain('"name":"memory"');

  // "Don't use memory in this chat": no snapshot and no memory tool offered.
  await page.getByRole('button', { name: 'New chat' }).click();
  await page.getByRole('button', { name: 'Study actions' }).click();
  await page.getByRole('menuitem', { name: /use memory in this chat/i }).click();
  const beforeOff = chats(await requests()).length;
  await page.getByLabel('Message').fill('____memory_add____ Anything?');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Saved to memory.', { exact: true }).last()).toBeVisible();
  const offBody = JSON.stringify(chats(await requests())[beforeOff]?.body ?? {});
  expect(offBody).not.toContain('Learner is studying cell biology and has an exam on 12 June');
  expect(offBody).not.toContain('"name":"memory"');
  expect(offBody).not.toContain('"name":"search_past_chats"');
});

test('chat work log, a tapped choice and an inline quiz play through one conversation', async ({ page }) => {
  await page.goto('/#/settings/ai');
  await page.getByRole('button', { name: 'Local server' }).click();
  await page.getByRole('textbox', { name: 'Server', exact: true }).fill(MOCK);
  await page.getByRole('button', { name: 'Load list' }).click();
  await page.getByRole('checkbox', { name: 'mock-chatux', exact: true }).check();
  await page.getByRole('button', { name: 'Make mock-chatux the default' }).click();

  await page.goto('/#/ask');
  await page.getByLabel('Message').fill('Teach me cells, then quiz me');
  await page.getByRole('button', { name: 'Send' }).click();

  // The finished turn folds to one work-log line; expanding shows the tool row.
  const workLog = page.getByRole('button', { name: /Worked for/ });
  await expect(workLog).toBeVisible();
  await expect(workLog).toContainText('thought, used 1 tool');
  await workLog.click();
  await expect(page.getByText('Look at your sets')).toBeVisible();

  // The inline quiz plays in the chat: pick, check, next, score.
  await page.getByRole('radio', { name: 'Mitochondria' }).click();
  await page.getByRole('button', { name: 'Check' }).click();
  await expect(page.getByText(/Right\./)).toBeVisible();
  await page.getByRole('button', { name: 'Next question' }).click();
  await expect(page.getByText('Question 2 of 2')).toBeVisible();
  await page.getByRole('radio', { name: '9' }).click();
  await page.getByRole('button', { name: 'Check' }).click();
  await page.getByRole('button', { name: 'See score' }).click();
  await expect(page.getByText('You got 2 of 2 right.')).toBeVisible();

  // Tapping a choice sends it as the learner's message; the row then spends.
  await page.getByRole('button', { name: 'Make 10 flashcards' }).click();
  await expect(page.locator('.chat-msg.is-user', { hasText: 'Make 10 flashcards' })).toBeVisible();
  await expect(page.getByText('Here are your flashcards — ten cells cards, saved as a set.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Make 10 flashcards', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Quiz me again' })).toBeDisabled();
});

test('Ask AI design tools: a deck presents full screen, a poster tests the learner, a concept map hides its labels', async ({ page }) => {
  await page.goto('/#/settings/ai');
  await page.getByRole('button', { name: 'Local server' }).click();
  await page.getByRole('textbox', { name: 'Server', exact: true }).fill(MOCK);
  await page.getByRole('button', { name: 'Load list' }).click();
  await page.getByRole('checkbox', { name: 'mock-design', exact: true }).check();
  await page.getByRole('button', { name: 'Make mock-design the default' }).click();

  await page.goto('/#/ask');
  await page.getByLabel('Message').fill('Make me slides, a poster and a concept map on cells');
  await page.getByRole('button', { name: 'Send' }).click();

  // The deck: step through, then present and leave with Escape.
  const deck = page.getByRole('figure', { name: 'Slides · Photosynthesis' });
  await expect(deck.getByRole('group', { name: 'Slide 1 of 4: Photosynthesis' })).toBeVisible();
  await deck.getByRole('button', { name: 'Next slide' }).click();
  await expect(deck.getByText('Calvin cycle fixes CO₂')).toBeVisible();
  await deck.getByRole('button', { name: 'Present' }).click();
  const show = page.getByRole('dialog', { name: 'Presenting Photosynthesis' });
  await expect(show).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(show.getByRole('group', { name: 'Slide 3 of 4: Rate vs light' })).toBeVisible();
  await expect(show.getByRole('img', { name: /Rate/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(show).toBeHidden();
  await expect(deck.getByRole('group', { name: 'Slide 3 of 4: Rate vs light' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible(); // Escape didn't close the chat

  // The poster: cover the points, uncover one.
  const poster = page.getByRole('figure', { name: 'Poster · Cell organelles' });
  await poster.getByRole('button', { name: 'Cover the points and test me' }).click();
  await expect(poster.getByText('Holds DNA')).toBeHidden();
  await poster.getByRole('button', { name: /What’s under “Nucleus”/ }).click();
  await expect(poster.getByText('Holds DNA')).toBeVisible();

  // The concept map: drag an idea, hide the labels, find one.
  const map = page.getByRole('figure', { name: 'Concept map · Cell' });
  const dna = map.getByRole('button', { name: /^DNA, from Nucleus/ });
  await dna.scrollIntoViewIfNeeded(); // the chat log scrolls; notices above the composer can clip it
  const box = (await dna.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 30, { steps: 5 });
  await page.mouse.up();
  const moved = (await dna.boundingBox())!;
  expect(Math.abs(moved.x - box.x)).toBeGreaterThan(20);
  await map.getByRole('button', { name: 'Hide the labels and test me' }).click();
  await expect(map.getByRole('button', { name: /^Hidden idea/ })).toHaveCount(8);
  await map.getByRole('button', { name: /^Hidden idea under Ribosome/ }).click();
  await expect(map.getByText('7 still hidden. Say each one, then tap it to check.')).toBeVisible();
  await expect(page.getByText(/Couldn’t draw/)).toHaveCount(0);

  // The deck saves to the library once; its link opens it as a presentation that survives a reload.
  await deck.getByRole('button', { name: 'Save to Library' }).click();
  const saved = deck.getByRole('link', { name: 'Saved · Open in Library' });
  await expect(saved).toBeVisible();
  await saved.click();
  await expect(page).toHaveURL(/#\/deck\/[a-z0-9]+$/);
  await page.reload();
  await expect(page.getByLabel('Presentation title')).toHaveValue('Photosynthesis');
  await expect(page.getByRole('group', { name: 'Slide 1 of 4: Photosynthesis' })).toBeVisible();
  await page.getByLabel('Slide colours').selectOption('night');
  await expect(page.locator('.deck-stage .dz-theme-night')).toBeVisible();
  await page.goto('/#/library');
  const row = page.locator('li', { hasText: /4 slides/ });
  await expect(row.getByText('Photosynthesis', { exact: true })).toBeVisible();
  await expectNoHorizontalScroll(page, 'Library with a presentation');
});

/** A stereo 44.1 kHz 16-bit WAV of a tone, as an uploaded file would be. */
function toneWav(seconds: number): Buffer {
  const rate = 44_100;
  const frames = Math.round(seconds * rate);
  const out = Buffer.alloc(44 + frames * 4);
  out.write('RIFF', 0, 'latin1');
  out.writeUInt32LE(36 + frames * 4, 4);
  out.write('WAVEfmt ', 8, 'latin1');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(2, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 4, 28);
  out.writeUInt16LE(4, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 'latin1');
  out.writeUInt32LE(frames * 4, 40);
  for (let i = 0; i < frames; i += 1) {
    const v = Math.round(Math.sin((i / rate) * 2 * Math.PI * 440) * 8000);
    out.writeInt16LE(v, 44 + i * 4);
    out.writeInt16LE(v, 46 + i * 4);
  }
  return out;
}

test('Ask AI audio: a clip is re-encoded to 16 kHz WAV, sent as input_audio, and blocked for a model that can’t hear', async ({ page }) => {
  await page.goto('/#/settings/ai');
  await page.getByRole('button', { name: 'Local server' }).click();
  await page.getByRole('textbox', { name: 'Server', exact: true }).fill(MOCK);
  await page.getByRole('button', { name: 'Load list' }).click();
  await page.getByRole('checkbox', { name: 'mock-text', exact: true }).check();
  await page.getByRole('checkbox', { name: 'mock-omni', exact: true }).check();
  await page.getByRole('button', { name: 'Make mock-text the default' }).click();

  await page.goto('/#/ask');
  const picker = page.locator('input[type="file"][accept*="audio"]');
  await picker.setInputFiles({ name: 'lecture.wav', mimeType: 'audio/wav', buffer: toneWav(2) });
  const chips = page.getByRole('list', { name: 'Audio attached' });
  await expect(chips.getByRole('figure', { name: 'Audio: lecture.wav, 0:02' })).toBeVisible();

  // mock-text can't hear: nothing is sent until the learner decides, and a
  // clip with no words leaves nothing to send without it.
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'This model can’t hear audio, so nothing was sent.' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send without audio' })).toBeDisabled();
  await page.getByLabel('Message').fill('What note is this?');
  await expect(page.getByRole('button', { name: 'Send without audio' })).toBeEnabled();
  await page.getByRole('button', { name: 'Keep audio attached' }).click();

  await page.getByRole('combobox', { name: 'Model' }).click();
  await page.getByRole('option', { name: /mock-omni/ }).click();
  await page.getByRole('button', { name: 'Send' }).click();
  // 2 s at 16 kHz mono 16-bit: 64,000 bytes of samples plus the 44-byte header.
  await expect(page.getByText('Heard 1 clip: wav RIFF 16000 Hz, 64044 bytes.')).toBeVisible();
  const sent = page.locator('.chat-msg.is-user', { hasText: 'What note is this?' });
  await expect(sent.getByRole('figure', { name: 'Audio: lecture.wav, 0:02' }).locator('audio')).toHaveAttribute('src', /^blob:/);
  await expect(chips).toHaveCount(0);

  // The clip survives a reload as a playable reference.
  await page.reload();
  await expect(page.locator('.chat-msg.is-user').getByRole('figure', { name: 'Audio: lecture.wav, 0:02' }).locator('audio')).toHaveAttribute('src', /^blob:/);
});
