/**
 * Ask AI end to end (area 7) through the mock provider: every start tile
 * (new chat and the composer's + menu), a study pack landing in all four
 * homes plus its Undo, Make-from-this attachments from each item type, the
 * old #/create and #/chat links, the one-time blanklearn:create:v2
 * migration, tutor mode, chat history (new/switch/rename/delete), note
 * attachments, friendly work-log labels, and provider-only AI requests.
 * Browsers run headless and silent: --mute-audio plus stubs below.
 */
import { expect, test, type Page } from '@playwright/test';
import { connectMock, MOCK_BASE_URL, notesRegion, openActivity, pickAsk, pickMore, setsRegion } from './helpers';

/** The last chat-completions body the mock server received, as text. */
async function mockLatestRequestBody(page: Page): Promise<string> {
  const origin = MOCK_BASE_URL.replace(/\/v1\/?$/, '');
  const seen = (await (await page.request.get(`${origin}/__requests`)).json()) as Array<{ url: string; body?: unknown }>;
  const last = [...seen].reverse().find((e) => e.url.includes('chat/completions'));
  return JSON.stringify(last?.body ?? {});
}

/** A start tile, or the same choice in the "Make something" row of a chat already going. */
function chip(page: Page, name: string) {
  return page.getByRole('list', { name: 'Start with' }).or(page.getByRole('group', { name: 'Make something' })).getByRole('button', { name, exact: true });
}

/** The empty chat shows a few starts first; More adds the rest. */
async function showAllStarts(page: Page): Promise<void> {
  const more = page.getByRole('list', { name: 'Start with' }).getByRole('button', { name: 'More…' });
  if (await more.count()) await more.click();
}

test.use({ launchOptions: { args: ['--mute-audio'] } });

async function silence(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as {
      speechSynthesis?: { speak: () => void; cancel: () => void; getVoices: () => unknown[] };
      AudioContext?: unknown;
      webkitAudioContext?: unknown;
      mediaDevices?: unknown;
    };
    if (w.speechSynthesis) {
      w.speechSynthesis.speak = () => {};
      w.speechSynthesis.cancel = () => {};
      w.speechSynthesis.getVoices = () => [];
    }
    HTMLMediaElement.prototype.play = function play() {
      return Promise.resolve();
    };
    const node = { connect() {}, disconnect() {}, start() {}, stop() {} };
    class StubAudioContext {
      createOscillator() { return node; }
      createGain() { return { ...node, gain: { value: 0 } }; }
      createBufferSource() { return node; }
      createMediaStreamDestination() { return node; }
      createMediaStreamSource() { return node; }
      decodeAudioData() { return Promise.resolve({}); }
      resume() { return Promise.resolve(); }
      close() { return Promise.resolve(); }
    }
    w.AudioContext = StubAudioContext;
    w.webkitAudioContext = StubAudioContext;
    w.mediaDevices = {
      getUserMedia: () => Promise.resolve({ getTracks: () => [{ stop() {} }] }),
      enumerateDevices: () => Promise.resolve([])
    };
  });
}

async function askPage(page: Page): Promise<Page> {
  await page.goto('/#/ask');
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  return page;
}

async function fillTopic(page: Page, topic: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Message' }).fill(topic);
}

async function newChat(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'New chat' }).click();
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
}

/** One folder, note, set, quiz and deck to attach and make things from. */
async function seedItems(page: Page): Promise<void> {
  await silence(page);
  await page.goto('/');
  const now = Date.now();
  await page.evaluate((now) => {
    localStorage.setItem('blanklearn:folders:v1', JSON.stringify([{ id: 'folder001', name: 'Science folder', color: 'cobalt', parentId: null, createdAt: now - 5_000 }]));
    localStorage.setItem(
      'blanklearn:notes:v1',
      JSON.stringify([{ id: 'notee2e0002', title: 'Geography basics', body: 'Rivers flow downhill to the sea.', folderId: null, createdAt: now - 4_000, updatedAt: now - 4_000, setId: null }])
    );
    localStorage.setItem(
      'blanklearn:recent:v1',
      JSON.stringify([
        {
          id: 'abc123d4',
          title: 'Photosynthesis set',
          sourceMarkdown: '# Photosynthesis set\n\n- **Chlorophyll**: absorbs sunlight\n- **Glucose**: stores energy\n- **Oxygen**: released from water',
          difficulty: 45,
          blankCount: 3,
          updatedAt: now,
          score: null
        }
      ])
    );
    localStorage.setItem(
      'blanklearn:quizzes:v1',
      JSON.stringify([
        {
          id: 'quizlib0001',
          title: 'Cell quiz',
          folderId: null,
          questions: [{ prompt: 'What makes ATP?', choices: ['Mitochondria', 'Nucleus'], answer: 0, why: 'Mitochondria.' }],
          createdAt: now - 2_000,
          updatedAt: now - 2_000,
          best: null,
          last: null
        }
      ])
    );
    localStorage.setItem(
      'blanklearn:decks:v1',
      JSON.stringify([
        {
          id: 'decklib0001',
          title: 'Cell slides',
          folderId: null,
          theme: 'ocean',
          slides: [{ layout: 'title', title: 'Cell slides', subtitle: 'Inside a cell', points: [], body: '', quote: '', by: '', big: '', visual: '', notes: '' }],
          createdAt: now - 1_500,
          updatedAt: now - 1_500
        }
      ])
    );
  }, now);
  await page.reload();
}

const QUICKMAKE = 'mock-quickmake';

test('tiles: a new chat offers every start, and Flashcards saves a set', async ({ page }) => {
  await silence(page);
  await connectMock(page, QUICKMAKE);
  await askPage(page);
  await showAllStarts(page);
  for (const label of ['Study pack', 'Flashcards', 'Quiz', 'Notes', 'Presentation', 'Explain', 'Tutor me', 'Study plan']) {
    await expect(chip(page, label)).toBeVisible();
  }
  await fillTopic(page, 'cell energy');
  await chip(page, 'Flashcards').click();
  await expect((await openActivity(page)).getByRole('group', { name: /Quickmake cards/ })).toBeVisible();

  // The set is on the Flashcards home. (Move the pointer off the chip first, or the
  // new row lands under it and its hover card repeats the title.)
  await page.mouse.move(0, 0);
  await page.goto('/#/sets');
  await expect(page.getByText('Quickmake cards', { exact: true })).toBeVisible();

  // The work log on the saved reply speaks learner, with no raw tool ids.
  await page.goto('/#/ask');
  const log = await openActivity(page);
  await expect(log.getByText('call_quick_set')).toHaveCount(0);
  await expect(log.getByText('create_set')).toHaveCount(0);
});

test('tiles: Quiz saves a quiz to Quizzes, Notes saves a note, Presentation saves slides', async ({ page }) => {
  await silence(page);
  await connectMock(page, QUICKMAKE);
  await askPage(page);

  await fillTopic(page, 'cell energy');
  await chip(page, 'Quiz').click();
  await expect((await openActivity(page)).getByRole('group', { name: /Quickmake quiz/ })).toBeVisible();
  await page.goto('/#/quizzes');
  await expect(page.getByText('Quickmake quiz', { exact: true })).toBeVisible();
  await page.getByText('Quickmake quiz', { exact: true }).click();
  await expect(page.getByText('10 questions', { exact: true })).toBeVisible();

  await askPage(page);
  await newChat(page);
  await fillTopic(page, 'cell energy');
  await chip(page, 'Notes').click();
  await expect((await openActivity(page)).getByRole('group', { name: /Quickmake notes/ })).toBeVisible();
  await page.goto('/#/notes');
  await expect(page.getByText('Quickmake notes', { exact: true })).toBeVisible();

  await askPage(page);
  await newChat(page);
  await fillTopic(page, 'cell energy');
  await showAllStarts(page);
  await chip(page, 'Presentation').click();
  await expect((await openActivity(page)).getByRole('group', { name: /Quickmake slides/ })).toBeVisible();
  await page.goto('/#/presentations');
  await expect(page.getByText('Quickmake slides', { exact: true })).toBeVisible();
});

test('the composer + menu makes flashcards the same way', async ({ page }) => {
  await silence(page);
  await connectMock(page, QUICKMAKE);
  await askPage(page);
  await page.getByRole('button', { name: 'Study actions' }).click();
  await page.getByRole('menuitem', { name: /^Flashcards/ }).click();
  // The action puts its request in the box, ending where the topic goes.
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue(/Make 10 flashcards about $/);
  await page.getByRole('textbox', { name: 'Message' }).pressSequentially('cell energy');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect((await openActivity(page)).getByRole('group', { name: /Quickmake cards/ })).toBeVisible();
});

test('study pack: note, set, quiz and presentation land in their homes; Undo removes the pack', async ({ page }) => {
  await silence(page);
  await connectMock(page, QUICKMAKE);
  await askPage(page);
  await fillTopic(page, 'energy basics');
  await chip(page, 'Study pack').click();
  const sheet = await openActivity(page);
  await expect(sheet.getByRole('group', { name: /Create 1 study pack/ })).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Undo' }).first()).toBeVisible();

  // The pack may sit in its own folder, so find its notes by search, which looks in every folder.
  await page.goto('/#/notes');
  await page.getByLabel('Search notes').fill('Energy basics');
  for (const title of ['Energy basics notes', 'Energy basics slides']) {
    await expect(notesRegion(page).getByText(title, { exact: true })).toBeVisible();
  }
  await page.getByLabel('Search notes').fill('');
  // Its set and quiz are with the rest of the sets and quizzes.
  await page.goto('/#/sets');
  for (const title of ['Energy basics cards', 'Energy basics quiz']) {
    await expect(setsRegion(page).getByText(title, { exact: true })).toBeVisible();
  }

  // Undo on the pack card takes the whole pack back out again.
  await askPage(page);
  await (await openActivity(page)).getByRole('button', { name: 'Undo' }).first().click();
  await page.goto('/#/sets');
  await expect(setsRegion(page)).toBeVisible();
  await expect(page.getByText('Energy basics cards', { exact: true })).toHaveCount(0);
  await page.goto('/#/notes');
  await expect(notesRegion(page)).toBeVisible();
  await expect(page.getByText('Energy basics notes', { exact: true })).toHaveCount(0);
});

test('make-from-this: note, set, quiz and presentation open Ask AI with the item attached', async ({ page }) => {
  await seedItems(page);
  await connectMock(page, QUICKMAKE);
  const panel = page.getByRole('complementary', { name: 'Ask AI' });

  // From a note.
  await page.goto('/#/note/notee2e0002');
  await pickAsk(page, 'Make something from it');
  await expect(panel).toBeVisible();
  await expect(panel.getByText('Note: Geography basics')).toBeVisible();
  await panel.getByRole('button', { name: 'Close Ask AI' }).click();

  // From a saved set.
  await page.goto('/#/set/abc123d4');
  await pickAsk(page, 'Make something from it');
  await expect(panel).toBeVisible();
  await expect(panel.getByText(/Photosynthesis set/).first()).toBeVisible();
  await panel.getByRole('button', { name: 'Close Ask AI' }).click();

  // From a quiz.
  await page.goto('/#/quiz/quizlib0001');
  await pickMore(page, 'Cell quiz', 'Make more with Ask AI');
  await expect(panel).toBeVisible();
  await expect(panel.getByText('Quiz: Cell quiz')).toBeVisible();
  await panel.getByRole('button', { name: 'Close Ask AI' }).click();

  // From a presentation.
  await page.goto('/#/deck/decklib0001');
  await pickAsk(page, 'Make something from it');
  await expect(panel).toBeVisible();
  await expect(panel.getByText('Presentation: Cell slides')).toBeVisible();
  await panel.getByRole('button', { name: 'Close Ask AI' }).click();

  // From inside a folder: Ask AI opens aimed at that folder (new saves land there).
  await page.goto('/#/notes');
  const notes = notesRegion(page);
  await notes.getByRole('button', { name: 'Science folder', exact: true }).click();
  await notes.getByRole('button', { name: 'Add', exact: true }).click();
  await notes.getByRole('menuitem', { name: 'Ask AI' }).click();
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('textbox', { name: 'Message' })).toBeVisible();
});

test('make-from-this: the attached note reaches the provider, and no AI request goes to the app server', async ({ page }) => {
  await seedItems(page);
  const completionUrls: string[] = [];
  page.on('request', (req) => {
    const url = req.url();
    if (url.includes('/chat/completions')) completionUrls.push(url);
  });
  await connectMock(page, QUICKMAKE);
  await page.goto('/#/note/notee2e0002');
  await pickAsk(page, 'Make something from it');
  await expect(page.getByText('Note: Geography basics')).toBeVisible();
  await fillTopic(page, 'cell energy');
  await chip(page, 'Flashcards').click();
  await expect((await openActivity(page)).getByRole('group', { name: /Quickmake cards/ })).toBeVisible();

  // The attached note's words were in the request to the mock provider...
  const body = await mockLatestRequestBody(page);
  expect(body).toContain('Geography basics');
  expect(body).toContain('downhill');
  // ...and every chat-completion request went to the configured provider,
  // never to the app server (which has no chat endpoint at all).
  expect(completionUrls.length).toBeGreaterThan(0);
  const appOrigin = new URL(page.url()).origin;
  for (const url of completionUrls) {
    expect(url.startsWith(MOCK_BASE_URL)).toBe(true);
    expect(url.startsWith(appOrigin)).toBe(false);
  }
});

test('old links: #/create (deep) and #/chat both open Ask AI with its start tiles', async ({ page }) => {
  await silence(page);
  await connectMock(page, 'mock-text');
  await page.goto('/#/create/leftovers/deeper');
  await expect(page).toHaveURL(/#\/ask$/);
  await expect(chip(page, 'Study pack')).toBeVisible();
  await page.goto('/#/chat');
  await expect(page).toHaveURL(/#\/ask$/);
});

test('migration: a legacy Make creation becomes one "Made with AI" chat, once', async ({ page }) => {
  await silence(page);
  await page.goto('/');
  const now = Date.now();
  await page.evaluate((now) => {
    localStorage.setItem(
      'blanklearn:create:v2',
      JSON.stringify([
        {
          id: 'legacy1',
          title: 'Cells pack',
          createdAt: now - 10_000,
          updatedAt: now - 9_000,
          state: {
            kind: 'complete',
            count: 20,
            topic: 'cell energy',
            setId: null,
            parts: ['notes', 'cards', 'quiz'],
            turns: [
              { role: 'user', content: 'Make a cells pack' },
              { role: 'assistant', content: '# Cells\n\n- **Mitochondria**: makes ATP' }
            ]
          }
        }
      ])
    );
  }, now);
  await page.reload();

  await page.goto('/#/ask');
  await page.getByRole('button', { name: 'History', exact: true }).click();
  const migrated = page.getByRole('button', { name: 'Made with AI: Cells pack', exact: true });
  await expect(migrated).toBeVisible();
  await migrated.first().click();
  await expect(page.getByRole('article', { name: 'AI' }).last()).toContainText('Mitochondria');

  // Once only: a reload must not make a second copy.
  await page.reload();
  await page.goto('/#/ask');
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Made with AI: Cells pack', exact: true })).toHaveCount(1);
  await expect(page.getByRole('button', { name: /Made with AI: Cells pack \d/ })).toHaveCount(1);
});

test('tutor mode: the + menu arms it, the chip shows, and the instruction reaches the provider', async ({ page }) => {
  await silence(page);
  await connectMock(page, 'mock-text');
  await askPage(page);
  await page.getByRole('button', { name: 'Study actions' }).click();
  await page.getByRole('menuitemcheckbox', { name: /^Tutor mode/ }).click();
  await expect(page.getByText('Tutor mode: questions, not answers')).toBeVisible();
  await fillTopic(page, 'What is ATP?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('article', { name: 'AI' }).last()).toContainText('Mock reply.');
  const body = await mockLatestRequestBody(page);
  expect(body).toContain('reach the answer themselves');
});

test('history: two chats, switch back, rename one, delete the other, and it stays deleted', async ({ page }) => {
  await silence(page);
  await connectMock(page, 'mock-text');
  await askPage(page);
  await fillTopic(page, 'First topic about cells');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('article', { name: 'AI' }).last()).toContainText('Mock reply.');

  await newChat(page);
  await fillTopic(page, 'Second topic about rivers');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('article', { name: 'AI' }).last()).toContainText('Mock reply.');

  await page.getByRole('button', { name: 'History', exact: true }).click();
  await expect(page.getByRole('button', { name: /First topic about cells \d/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Second topic about rivers \d/ })).toBeVisible();

  // Switch back to the first chat.
  await page.getByRole('button', { name: /First topic about cells \d/ }).click();
  await expect(page.getByRole('article', { name: 'You' }).first()).toContainText('First topic about cells');

  // Rename it in history.
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await page.getByRole('button', { name: 'Rename First topic about cells' }).click();
  await page.getByLabel('Conversation name').fill('Renamed cells chat');
  await page.getByLabel('Conversation name').press('Enter');
  await expect(page.getByRole('button', { name: /Renamed cells chat \d/ })).toBeVisible();

  // Delete the second chat (two-step confirm in the row).
  await page.getByRole('button', { name: 'Delete Second topic about rivers' }).click();
  await page.getByRole('button', { name: 'Confirm delete Second topic about rivers' }).click();
  await expect(page.getByRole('button', { name: /Second topic about rivers \d/ })).toHaveCount(0);

  await page.reload();
  await askPage(page);
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await expect(page.getByRole('button', { name: /Renamed cells chat \d/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Second topic about rivers \d/ })).toHaveCount(0);
});

test('attachments: a note attached with + Study actions reaches the provider on send', async ({ page }) => {
  await seedItems(page);
  await connectMock(page, 'mock-text');
  await askPage(page);
  await page.getByRole('button', { name: 'Study actions' }).click();
  await page.getByRole('menuitem', { name: 'Attach notes' }).click();
  await page.getByRole('menuitem', { name: /Geography basics/ }).click();
  await expect(page.getByText('Note: Geography basics')).toBeVisible();
  await fillTopic(page, 'Summarise the attached note');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('article', { name: 'AI' }).last()).toContainText('Mock reply.');
  const body = await mockLatestRequestBody(page);
  expect(body).toContain('downhill');
});

test('mid-reply: opening the saved set while the reply streams still completes on the Ask page', async ({ page }) => {
  await silence(page);
  await connectMock(page, 'mock-robust-slow');
  await askPage(page);
  await fillTopic(page, 'Make a set about this topic');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const saved = (await openActivity(page)).getByRole('group', { name: /Slow reply set/ });
  await expect(saved).toBeVisible();
  // Leave mid-reply, look at the set, come back: the reply still lands.
  await saved.getByRole('link', { name: 'Open' }).click();
  await expect(page.getByRole('heading', { name: 'Slow reply set' })).toBeVisible();
  await page.goto('/#/ask');
  await expect(page.getByRole('article', { name: 'AI' }).last()).toContainText('All done now.', { timeout: 10_000 });
});
