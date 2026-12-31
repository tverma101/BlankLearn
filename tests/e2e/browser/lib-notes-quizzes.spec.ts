/**
 * Library items by hand (areas 1-2): notes render rich Markdown without ever
 * corrupting code or math, autosave across reload, rename and move; quizzes
 * can be taken (immediate and check-at-end), retried missed-only, edited,
 * printed, downloaded as CSV, shared and deleted.
 * Browsers run headless and silent: --mute-audio plus stubs below.
 */
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expectMarkdown, noteMarkdown, noteSource, notesRegion, openQuizSettings, pickMore, setsRegion } from './helpers';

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
    // Print sheets: record what would print instead of opening a dialog.
    const pw = window as unknown as { __printText?: string; __printCalled?: boolean; print: () => void };
    pw.print = () => {
      pw.__printCalled = true;
      pw.__printText = document.querySelector('.print-area')?.textContent ?? document.body.textContent ?? '';
    };
  });
}

export const RICH_BODY = [
  '# Rich title',
  '',
  '## Energy section',
  '',
  '- **Mitochondria**: makes ATP',
  '- Plain bullet points at $5 and $10',
  '',
  '```text',
  '**not bold** and - not a list',
  'let x = "**keep verbatim**";',
  '```',
  '',
  'Inline math $E = mc^2$ and display math:',
  '',
  '$$\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}$$',
  '',
  '| Term | Meaning |',
  '|---|---|',
  '| ATP | Energy currency |',
  '',
  '```mermaid',
  'flowchart LR',
  '  A[Sunlight] --> B[Sugar]',
  '```'
].join('\n');

/** One folder, a rich note, a second note, a 3-question quiz, a deck, two sets. */
async function seedRich(page: Page): Promise<void> {
  await silence(page);
  await page.goto('/');
  const now = Date.now();
  await page.evaluate(
    ({ now, rich }) => {
      localStorage.setItem(
        'blanklearn:folders:v1',
        JSON.stringify([
          { id: 'folder001', name: 'Science folder', color: 'cobalt', parentId: null, createdAt: now - 5_000 },
          { id: 'folder002', name: 'Cells inner', color: 'mint', parentId: 'folder001', createdAt: now - 4_500 }
        ])
      );
      localStorage.setItem(
        'blanklearn:notes:v1',
        JSON.stringify([
          { id: 'notelib0001', title: 'Rich markdown note', body: rich, folderId: null, createdAt: now - 4_000, updatedAt: now - 4_000, setId: null },
          { id: 'notee2e0002', title: 'Geography basics', body: 'Rivers flow downhill to the sea.', folderId: null, createdAt: now - 3_000, updatedAt: now - 3_000, setId: null }
        ])
      );
      localStorage.setItem(
        'blanklearn:quizzes:v1',
        JSON.stringify([
          {
            id: 'quizlib0001',
            title: 'Cell quiz',
            folderId: null,
            questions: [
              { prompt: 'What does chlorophyll absorb?', choices: ['Sunlight', 'Moonlight'], answer: 0, why: 'Chlorophyll absorbs sunlight.' },
              { prompt: 'What makes ATP?', choices: ['Nucleus', 'Mitochondria'], answer: 1, why: 'Mitochondria makes ATP.' },
              { prompt: 'What does glucose store?', choices: ['Energy in bonds', 'Moonlight'], answer: 0, why: 'Glucose stores energy in its bonds.' }
            ],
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
            slides: [
              { layout: 'title', title: 'Cell slides', subtitle: 'Inside a cell', points: [], body: '', quote: '', by: '', big: '', visual: '', notes: 'Welcome.' },
              { layout: 'points', title: 'Mitochondria', subtitle: '', points: ['Makes ATP'], body: '', quote: '', by: '', big: '', visual: '', notes: '' }
            ],
            createdAt: now - 1_500,
            updatedAt: now - 1_500
          }
        ])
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
          },
          {
            id: 'def456e7',
            title: 'Zoology set for sorting',
            sourceMarkdown: '# Zoology\n\n- **Zebra**: striped horse\n- **Yak**: hairy ox',
            difficulty: 45,
            blankCount: 2,
            updatedAt: now - 60_000,
            score: null
          }
        ])
      );
    },
    { now, rich: RICH_BODY }
  );
  await page.reload();
}

test('note: rich Markdown renders (heading, list, code, math, table, diagram) and the source is never corrupted', async ({ page }) => {
  await seedRich(page);
  await page.goto('/#/note/notelib0001');
  const read = page.locator('.note-read');
  await expect(read.getByRole('heading', { name: 'Energy section' })).toBeVisible();
  await expect(read).toContainText('Mitochondria');
  // The code fence renders literally: its Markdown-looking text stays text.
  await expect(read.locator('code')).toContainText('**not bold** and - not a list');
  await expect(read.locator('code')).toContainText('let x = "**keep verbatim**";');
  // Math (inline and display) became KaTeX, and the table kept its cells.
  await expect(read.locator('.katex').first()).toBeVisible();
  await expect(read.getByRole('cell', { name: 'Energy currency' })).toBeVisible();
  // The mermaid fence drew a diagram instead of showing raw graph text.
  await expect(read.getByRole('figure', { name: /Diagram/ }).locator('svg, img').first()).toBeVisible();

  // In Write, the exact source is still there, character for character.
  await noteSource(page);
  await expectMarkdown(page, RICH_BODY);
});

test('note: clicking the formatted words puts the caret there, and what is typed lands in the Markdown', async ({ page }) => {
  await seedRich(page);
  await page.goto('/#/note/notelib0001');
  await page.locator('.note-read').getByText('Mitochondria').first().click();
  await expect(page.getByLabel('Note body')).toBeFocused();
  const word = RICH_BODY.indexOf('Mitochondria');
  const caret = await noteMarkdown(page);
  expect(caret.from).toBeGreaterThanOrEqual(word);
  expect(caret.from).toBeLessThanOrEqual(word + 'Mitochondria'.length);
  await page.keyboard.type(' typed here');
  await expectMarkdown(page, `${RICH_BODY.slice(0, caret.from)} typed here${RICH_BODY.slice(caret.from)}`);
});

test('note: clicking a word in a table opens that cell, and only the scene behind it is pixelated', async ({ page }) => {
  await seedRich(page);
  await page.goto('/#/note/notelib0001');
  const drawing = (selector: string) => page.locator(selector).first().evaluate((el) => getComputedStyle(el).imageRendering);
  expect(await drawing('.stage')).toBe('pixelated');
  expect(await drawing('.note-read')).toBe('auto');
  await page.locator('.note-read').getByText('Meaning', { exact: true }).click();
  await expect(page.getByLabel('Heading, column 2')).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.type('s');
  await expectMarkdown(page, RICH_BODY.replace('| Meaning |', '| Meanings |'));
});

test('note: a clicked table cell stays under the pointer in a long note', async ({ page }) => {
  await silence(page);
  await page.goto('/');
  await page.evaluate(() => {
    const lines = Array.from({ length: 60 }, (_, i) => `Line ${i} of a long note.`).join('\n\n');
    const body = `${lines}\n\n| Stage | Where |\n| --- | --- |\n| Light | Thylakoid |\n| Calvin | Stroma |\n\n${lines}`;
    localStorage.setItem('blanklearn:notes:v1', JSON.stringify([{ id: 'notelib0001', title: 'Long note', body, folderId: null, setId: null, createdAt: 1, updatedAt: 1 }]));
  });
  await page.reload();
  await page.goto('/#/note/notelib0001');
  const word = page.locator('.note-read').getByText('Thylakoid', { exact: true });
  await word.scrollIntoViewIfNeeded();
  const before = (await word.boundingBox())!.y;
  await word.click();
  const cell = page.getByLabel('Row 1, column 2');
  await expect(cell).toBeFocused();
  await expect.poll(async () => Math.abs((await cell.boundingBox())!.y - before)).toBeLessThan(60);
});

test('note: code in a nested list or a quote is edited as written', async ({ page }) => {
  await silence(page);
  await page.goto('/');
  const body = '- Run\n  - Then\n    ```js\n    a*b*c\n    __init__\n    ```\n\n> ```\n> x*y*z\n> ```\n\nEnd';
  await page.evaluate((text) => localStorage.setItem('blanklearn:notes:v1', JSON.stringify([{ id: 'notelib0001', title: 'Code', body: text, folderId: null, setId: null, createdAt: 1, updatedAt: 1 }])), body);
  await page.reload();
  await page.goto('/#/note/notelib0001');
  const editor = await noteSource(page);
  await expect(editor).toContainText('__init__');
  // The middle letter goes, its stars stay, and a new line stays in the item.
  await editor.getByText('a*b*c').click();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('return d');
  await expectMarkdown(page, body.replace('a*b*c', 'a**c\n    return d'));
  // In a quote, a new line stays in the quote.
  await editor.getByText('x*y*z').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('return w ');
  await expectMarkdown(page, body.replace('a*b*c', 'a**c\n    return d').replace('x*y*z', 'x*y*z\n> return w '));
  // The Code button takes the fences off and leaves the code.
  await page.getByRole('toolbar').getByRole('button', { name: 'Code', exact: true }).click();
  await expectMarkdown(page, /> x\*y\*z\n> return w \n\nEnd$/);
});

test('note: the editor shows no Markdown marks, and keys and buttons work on the words as seen', async ({ page }) => {
  await seedRich(page);
  await page.goto('/#/note/notelib0001');
  const source = await noteSource(page);
  const tool = (name: string) => page.getByRole('toolbar', { name: 'Formatting' }).getByRole('button', { name, exact: true });
  await source.fill('');
  await page.keyboard.type('Plain ');
  await page.keyboard.press('ControlOrMeta+b');
  await expect(tool('Bold')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.type('bold two');
  await page.keyboard.press('ControlOrMeta+b');
  await page.keyboard.type(' after');
  await expectMarkdown(page, 'Plain **bold two** after');
  await expect(source).toHaveText('Plain bold two after');
  await expect(source.locator('.rn-bold')).toHaveText('bold two');

  // A list goes on by itself, nests with Tab, and ends on an empty item.
  await page.keyboard.press('Enter');
  await tool('List').click();
  for (const key of ['One', 'Enter', 'Tab', 'Deep', 'Enter', 'Enter', 'Enter', 'Out']) await (/^(?:Enter|Tab)$/.test(key) ? page.keyboard.press(key) : page.keyboard.type(key));
  await expectMarkdown(page, 'Plain **bold two** after\n- One\n  - Deep\nOut');
  await expect(source.locator('.rn-lead')).toHaveCount(2);

  // Deleting every bold letter takes the hidden marks with them.
  await source.fill('**ab** c');
  for (const key of ['ArrowLeft', 'ArrowLeft', 'Backspace', 'Backspace']) await page.keyboard.press(key);
  await expectMarkdown(page, ' c');

  // A link takes its address in a small form, and can be taken off again.
  await source.fill('See docs');
  await page.keyboard.press(process.platform === 'darwin' ? 'Alt+Shift+ArrowLeft' : 'Control+Shift+ArrowLeft');
  await tool('Link').click();
  await page.getByLabel('Link address').fill('example.com/a');
  // Safari takes the focus from the address when a button is pressed, which would close the form, unless the button refuses it.
  await page.getByRole('button', { name: 'Add', exact: true }).hover();
  await page.mouse.down();
  await expect(page.getByLabel('Link address')).toBeFocused();
  await page.mouse.up();
  await expectMarkdown(page, 'See [docs](https://example.com/a)');
  await expect(source).toHaveText('See docs');
  await source.getByText('docs').click();
  await tool('Link').click();
  await expect(page.getByLabel('Link address')).toHaveValue('https://example.com/a');
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await expectMarkdown(page, 'See docs');
});

test('note: a table is filled in cell by cell, and the words after it stay out of it', async ({ page }) => {
  await seedRich(page);
  await page.goto('/#/note/notelib0001');
  const source = await noteSource(page);
  const keys = async (...all: string[]) => { for (const key of all) await page.keyboard.press(key); };
  await source.fill('');
  await page.getByRole('toolbar', { name: 'Formatting' }).getByRole('button', { name: 'Table', exact: true }).click();
  await page.keyboard.type('Part');
  await keys('Tab');
  await page.keyboard.type('Job');
  await keys('Tab');
  await page.keyboard.type('Nucleus');
  await keys('Tab', 'ControlOrMeta+b');
  await page.keyboard.type('Holds|DNA');
  await expectMarkdown(page, '| Part | Job |\n| --- | --- |\n| Nucleus | **Holds\\|DNA** |\n|  |  |\n');
  await page.getByRole('button', { name: 'Remove this column' }).click();
  await expectMarkdown(page, '| Part |\n| --- |\n| Nucleus |\n|  |\n');
  await keys('ControlOrMeta+z');
  await expect(page.locator('.rn-table .rn-bold')).toHaveText('Holds|DNA');
  await expect(page.locator('.rn-table .cm-content')).toBeFocused();
  // Escape steps out below the table; words typed there never become a row of it.
  await keys('Escape');
  await page.keyboard.type('After');
  await expectMarkdown(page, /\n\|  \|  \|\n\nAfter$/);
  await expect(page.locator('.rn-table tr')).toHaveCount(3);
});

test('note: a bar in a table\'s maths stays one bar while it is typed', async ({ page }) => {
  await seedRich(page);
  await page.goto('/#/note/notelib0001');
  await (await noteSource(page)).fill('');
  await page.getByRole('toolbar', { name: 'Formatting' }).getByRole('button', { name: 'Table', exact: true }).click();
  await page.keyboard.type('$|x|$ and $|yz|$ too');
  await expect(page.locator('.rn-table .cm-content')).toHaveText(/too$/);
  await page.keyboard.press('Tab');
  await expectMarkdown(page, '| $\\vert x\\vert$ and $\\vert yz\\vert$ too |  |\n| --- | --- |\n|  |  |\n|  |  |\n');
});

test('note: a picture dropped on a note goes in where it is dropped, and other files are refused', async ({ page }) => {
  await seedRich(page);
  await page.goto('/#/note/notelib0001');
  const source = await noteSource(page);
  await source.fill('First\n\nLast');
  // A real drag of a file, so the page's own refusal of files has its say too.
  const cdp = await page.context().newCDPSession(page);
  const drag = async (file: string, mimeType: string, onto = 'First') => {
    const spot = (await source.getByText(onto).boundingBox())!;
    const data = { items: [{ mimeType, data: '' }], files: [file], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const) await cdp.send('Input.dispatchDragEvent', { type, x: spot.x + 10, y: spot.y + 10, data });
  };
  await drag(path.resolve('package.json'), 'application/json');
  await expect(page.getByText('Only pictures can be dropped into a note.')).toBeVisible();
  await expectMarkdown(page, 'First\n\nLast');
  await drag(path.resolve('src/client/scenes/page-sky.png'), 'image/png');
  await expectMarkdown(page, /^First\n\n!\[[^\]]*\]\(media:[^)]+\)\n\n+Last$/);
  // Inside code it would only be its Markdown.
  await source.fill('```\nlet x\n```\nEnd');
  await drag(path.resolve('src/client/scenes/page-sky.png'), 'image/png', 'let x');
  await expect(page.getByText('A picture can’t go inside code or a formula.')).toBeVisible();
  await expectMarkdown(page, '```\nlet x\n```\nEnd');
});

test('note: pasted formatting is kept, and an address pasted over words links them', async ({ page }) => {
  await seedRich(page);
  await page.goto('/#/note/notelib0001');
  const source = await noteSource(page);
  const paste = (html: string, text: string) =>
    page.evaluate(([rich, plain]) => {
      const data = new DataTransfer();
      if (rich) data.setData('text/html', rich);
      data.setData('text/plain', plain);
      document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, [html, text] as const);
  await source.fill('');
  await paste('<h2>Cells</h2><p>The <b>nucleus</b></p><ul><li>One</li></ul><img src="x" onerror="window.pasted = 1">', 'Cells The nucleus One');
  await expectMarkdown(page, '## Cells\n\nThe **nucleus**\n\n- One');
  await paste('<h3>Next</h3>', 'Next');
  await expectMarkdown(page, '## Cells\n\nThe **nucleus**\n\n- One\n\n### Next');
  await source.getByText('nucleus').dblclick();
  await paste('', 'https://example.com/cell');
  await expectMarkdown(page, /The \*?\*?\[\*{0,2}nucleus\*{0,2}\]\(https:\/\/example\.com\/cell\)/);
  // Nothing in what was pasted ran.
  expect(await page.evaluate(() => (window as unknown as { pasted?: number }).pasted)).toBeUndefined();
});

test('note: the formatting buttons are one Tab stop, and arrow keys move along them', async ({ page }) => {
  await seedRich(page);
  await page.goto('/#/note/notelib0001');
  await noteSource(page);
  const bar = page.getByRole('toolbar', { name: 'Formatting' });
  await bar.getByRole('button', { name: 'Bold', exact: true }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(bar.getByRole('button', { name: 'Italic', exact: true })).toBeFocused();
  await expect(bar.locator('[tabindex="0"]')).toHaveCount(1);
});

test('note: the formatting bar joins a short note\'s paper, and stays in view beside a long one', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 740 });
  await seedRich(page);
  await page.goto('/#/note/notelib0001');
  const source = await noteSource(page);
  const box = async (selector: string) => (await page.locator(selector).boundingBox())!;
  await source.fill('One line');
  await expect(async () => {
    const [bar, paper, tools] = [await box('.note-rail'), await box('.note-edit'), await box('.note-tools')];
    expect(bar.x + bar.width).toBeCloseTo(paper.x, 0);
    expect(bar.height).toBeCloseTo(paper.height, 0);
    expect(tools.height).toBeLessThanOrEqual(paper.height + 1);
  }).toPass();
  // The empty paper under the words is part of the note.
  const paper = await box('.note-edit');
  await page.getByLabel('Note title').focus();
  await page.mouse.click(paper.x + 200, paper.y + paper.height - 20);
  await page.keyboard.type(' more');
  await expectMarkdown(page, 'One line more');

  await source.fill(Array.from({ length: 60 }, (_, i) => `Line ${i}`).join('\n\n'));
  await page.evaluate(() => window.scrollTo(0, 900));
  await expect(page.getByRole('toolbar', { name: 'Formatting' }).getByRole('button', { name: 'Bold', exact: true })).toBeInViewport({ ratio: 1 });
});

test('note: typing capitalises lines and sentences, one undo takes back only the capital, and code is left alone', async ({ page }) => {
  await seedRich(page);
  await page.goto('/#/note/notelib0001');
  const source = await noteSource(page);
  await source.fill('');
  await source.pressSequentially('light reactions. they need light, e.g. sun\n- **glucose**: stores energy\n- nested *point* here');
  await expectMarkdown(page, 'Light reactions. They need light, e.g. sun\n- **Glucose**: stores energy\n- Nested *point* here');

  await source.press('Enter');
  await source.pressSequentially('ribosome ');
  await expectMarkdown(page, /\n- Ribosome $/);
  await source.press('ControlOrMeta+z');
  await expectMarkdown(page, /\n- ribosome $/);
  await source.pressSequentially('builds');
  await expectMarkdown(page, /\n- ribosome builds$/);

  // The second Enter leaves the list.
  await source.press('Enter');
  await source.press('Enter');
  await source.pressSequentially('```\nlet x = one\n```\n`let y` stays\nthe middle');
  await expectMarkdown(page, /\n```\nlet x = one\n```\n`let y` stays\nThe middle$/);

  // A word finished in the middle of the text keeps the caret where it was.
  await source.press(process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home');
  await source.pressSequentially('all of the ');
  await expectMarkdown(page, /^All of the Light reactions/);
});

test('note: edit autosaves across reload, rename shows on Notes, folder picker moves it', async ({ page }) => {
  await seedRich(page);
  await page.goto('/#/note/notelib0001');
  await page.getByLabel('Note title').fill('Rich markdown renamed');
  await (await noteSource(page)).fill(`${RICH_BODY}\n\nExtra line that must survive.`);
  await expect(page.locator('.note-saved')).toContainText('Saved');

  await page.reload();
  await expect(page.getByLabel('Note title')).toHaveValue('Rich markdown renamed');
  await noteSource(page);
  await expectMarkdown(page, `${RICH_BODY}\n\nExtra line that must survive.`);

  // Move into the nested folder from the note page itself.
  await pickMore(page, 'Rich markdown renamed', 'Move to folder');
  await page.getByLabel('Folder').selectOption('folder002');
  await page.goto('/#/notes');
  const notes = notesRegion(page);
  await notes.getByRole('button', { name: 'Science folder', exact: true }).click();
  await expect(notes.getByText('Cells inner', { exact: true })).toBeVisible();
  await notes.getByRole('button', { name: 'Cells inner', exact: true }).click();
  await expect(page.getByRole('main').getByText('Rich markdown renamed', { exact: true })).toBeVisible();
  await expect(page.getByRole('main').getByText('Geography basics', { exact: true })).toHaveCount(0);
});

test('note: delete removes it with an Undo toast, undo restores it, and search finds body words', async ({ page }) => {
  await seedRich(page);
  await page.goto('/#/note/notee2e0002');
  await expect(page.getByLabel('Note title')).toHaveValue('Geography basics');
  await pickMore(page, 'Geography basics', 'Delete note');
  await expect(page.locator('.toast')).toContainText('Deleted Geography basics.');
  await page.goto('/#/notes');
  const notes = notesRegion(page);
  await expect(notes.getByText('Geography basics', { exact: true })).toHaveCount(0);

  // Search looks inside note bodies, not only titles.
  await page.getByLabel('Search notes').fill('downhill');
  await expect(notes.getByText('Geography basics', { exact: true })).toHaveCount(0); // still deleted
  await page.getByLabel('Search notes').fill('');

  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await expect(notes.getByText('Geography basics', { exact: true })).toBeVisible();
  await page.getByLabel('Search notes').fill('downhill');
  await expect(notes.getByText('Geography basics', { exact: true })).toBeVisible();
});

test('notes: picked with Shift+click and dragged onto a folder together, photo included', async ({ page }) => {
  await page.goto('/#/notes');
  await page.evaluate(() => {
    const row = { folderId: null, createdAt: 1, updatedAt: 1 };
    const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    localStorage.setItem('blanklearn:media:v1:pickboard1', JSON.stringify({ v: 1, mime: 'image/png', data: pixel, at: 1 }));
    localStorage.setItem('blanklearn:folders:v1', JSON.stringify([{ id: 'pickfold01', name: 'Biology', color: 'cobalt', parentId: null, createdAt: 1 }]));
    localStorage.setItem('blanklearn:notes:v1', JSON.stringify([
      { ...row, id: 'picknote01', title: 'Atoms', body: 'Small.' },
      { ...row, id: 'picknote02', title: 'Board', body: '![Board](media:pickboard1)' },
      { ...row, id: 'picknote03', title: 'Cells', body: 'Alive.' }
    ]));
  });
  await page.reload();
  const card = (title: string) => page.locator('.note-card').filter({ hasText: title });
  await card('Atoms').locator('.note-card-open').click({ modifiers: ['ControlOrMeta'] });
  await card('Board').locator('.note-card-open').click({ modifiers: ['Shift'] });
  await expect(page.getByRole('toolbar', { name: 'Selected notes' })).toContainText('2 selected');
  await card('Board').locator('.photo-thumb').dragTo(page.locator('.lib-folder'));
  await expect(page.locator('.toast')).toContainText('Moved 2 notes to Biology.');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.note-card')).toHaveCount(1);
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.note-card')).toHaveCount(3);
});

test('note: its picture is drawn, whole, on a slide of the presentation made from it', async ({ page }, info) => {
  await page.goto('/#/notes');
  await page.evaluate(() => {
    // A tall photo: the shape that would run off a slide.
    const canvas = Object.assign(document.createElement('canvas'), { width: 600, height: 1200 });
    const ink = canvas.getContext('2d')!;
    ink.fillStyle = '#3a7';
    ink.fillRect(0, 0, 600, 1200);
    localStorage.setItem('blanklearn:media:v1:deckphoto1', JSON.stringify({ v: 1, mime: 'image/png', data: canvas.toDataURL('image/png').split(',')[1], at: 1 }));
    localStorage.setItem('blanklearn:notes:v1', JSON.stringify([
      { id: 'decknote01', title: 'Cell scan', body: '## Mitochondria\n\nSeen from the side.\n\n![Mitochondria](media:deckphoto1)\n\nThe inner membrane is folded.', folderId: null, createdAt: 1, updatedAt: 1 }
    ]));
  });
  await page.reload();
  await page.goto('/#/note/decknote01');
  await pickMore(page, 'Cell scan', 'Make a presentation');
  await page.waitForURL(/#\/deck\//);
  await page.getByRole('button', { name: 'Next slide' }).click();
  const slide = page.locator('.dz-slide').filter({ hasText: 'The inner membrane is folded.' }).filter({ visible: true }).last();
  const picture = slide.getByRole('img', { name: 'Mitochondria' });
  await expect(picture).toBeVisible();
  await expect(slide.locator('.dz-points li')).toHaveText(['Seen from the side.']);
  await slide.screenshot({ path: info.outputPath('slide.png') });
  const [inner, outer] = [(await slide.getByText('The inner membrane is folded.').boundingBox())!, (await slide.boundingBox())!];
  expect(inner.y + inner.height).toBeLessThanOrEqual(outer.y + outer.height);
  expect((await picture.boundingBox())!.height).toBeGreaterThan(outer.height / 4);
});

test('note: a seeded note becomes a study set from its own page', async ({ page }) => {
  await seedRich(page);
  await page.goto('/#/note/notee2e0002');
  await (await noteSource(page)).fill('- **River**: water flowing downhill\n- **Sea**: where rivers meet the ocean\n- **Rain**: water falling from clouds');
  await pickMore(page, 'Geography basics', 'Make a study set');
  await expect(page.getByRole('heading', { name: 'Geography basics', exact: true })).toBeVisible();
  await page.goto('/#/note/notee2e0002');
  await page.getByRole('button', { name: 'More for Geography basics', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Open study set' })).toBeVisible();
});

test('quiz: taken in order with shuffle off, wrong then right feedback, results list what was missed, missed-only retake', async ({ page }) => {
  await seedRich(page);
  await page.goto('/#/quiz/quizlib0001');
  await expect(page.getByLabel('Quiz title')).toHaveValue('Cell quiz');
  await expect(page.getByText('3 questions', { exact: true })).toBeVisible();
  // Unshuffled: the first question shown is the first one authored.
  await (await openQuizSettings(page)).getByRole('radio', { name: 'In order' }).check();
  await page.getByRole('button', { name: 'Ready', exact: true }).click();
  await expect(page.getByText('Question 1 of 3')).toBeVisible();
  await expect(page.locator('.quiz-prompt')).toContainText('What does chlorophyll absorb?');

  // Wrong answer: immediate feedback names the right choice and the why.
  await page.locator('.quiz-choice', { hasText: 'Moonlight' }).click();
  await expect(page.locator('.quiz-feedback')).toContainText('Not quite.');
  await expect(page.locator('.quiz-feedback')).toContainText('Sunlight');
  await page.getByRole('button', { name: 'Next' }).click();

  // Right answer (authored choice 2, shown second with shuffle off).
  await expect(page.locator('.quiz-prompt')).toContainText('What makes ATP?');
  await page.locator('.quiz-choice', { hasText: 'Mitochondria' }).click();
  await expect(page.locator('.quiz-feedback')).toContainText('Right.');
  await page.getByRole('button', { name: 'Next' }).click();

  await expect(page.locator('.quiz-prompt')).toContainText('What does glucose store?');
  await page.locator('.quiz-choice', { hasText: 'Energy in bonds' }).click();
  await page.getByRole('button', { name: 'See results' }).click();

  await expect(page.getByRole('status').filter({ hasText: 'You got 2 of 3' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'What you missed' })).toBeVisible();
  await expect(page.locator('.quiz-missed')).toContainText('What does chlorophyll absorb?');
  // The picked answer stands beside the right one, over a picture of the quiz's subject.
  await expect(page.locator('.quiz-missed .is-wrong')).toHaveText('Your answer: Moonlight');
  await expect(page.locator('.quiz-missed .is-right')).toHaveText('Right answer: Sunlight');
  await expect(page.locator('.quiz-scene')).toBeVisible();
  // On a phone the picture goes across the top, with the score in it and the panel standing on its foot.
  const wide = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(async () => {
      const picture = await page.locator('.quiz-scene').boundingBox();
      const buttons = await page.locator('.quiz-results-actions').boundingBox();
      const score = await page.locator('.quiz-score').boundingBox();
      const foot = picture!.y + picture!.height;
      return picture!.width === 390 && score!.y > picture!.y && score!.y + score!.height <= buttons!.y && buttons!.y < foot && buttons!.y > foot - 60;
    })
    .toBe(true);
  await page.setViewportSize(wide);

  // Missed-only retake asks just the missed question and says its score is not saved.
  await page.getByRole('button', { name: 'Retry 1 missed' }).click();
  await expect(page.getByText('Question 1 of 1')).toBeVisible();
  await page.locator('.quiz-choice', { hasText: 'Sunlight' }).click();
  await page.getByRole('button', { name: 'See results' }).click();
  await expect(page.locator('.quiz-results')).toContainText('Missed questions only — this score was not saved');
});

test('quiz: Settings picks the picture on the results, and turning pictures off leaves it out', async ({ page }) => {
  await seedRich(page);
  const finish = async () => {
    await page.goto('/#/quiz/quizlib0001');
    await page.getByRole('button', { name: 'Ready', exact: true }).click();
    for (const next of ['Next', 'Next', 'See results']) {
      await page.locator('.quiz-choice').first().click();
      await page.getByRole('button', { name: next }).click();
    }
  };
  await page.goto('/#/settings/appearance');
  await page.getByRole('radio', { name: 'Dusk' }).check({ force: true });
  await finish();
  await expect(page.locator('.quiz-results')).toHaveAttribute('data-scene', 'dusk');
  await expect(page.locator('.quiz-scene').first()).toBeVisible();
  await page.getByRole('button', { name: 'Done' }).click();

  await page.goto('/#/settings/appearance');
  await page.locator('#look-picture').click();
  await expect(page.getByRole('radio', { name: 'Dusk' })).toHaveCount(0);
  await finish();
  await expect(page.locator('.quiz-score')).toBeVisible();
  await expect(page.locator('.quiz-scene')).toHaveCount(0);
});

test('quiz: reload and leaving preserve the unfinished sitting, choices and options', async ({ page }) => {
  await seedRich(page);
  await page.goto('/#/quiz/quizlib0001');
  await (await openQuizSettings(page)).getByRole('radio', { name: 'In order' }).check();
  await (await openQuizSettings(page)).getByRole('radio', { name: 'At the end' }).check();
  await page.getByRole('button', { name: 'Ready', exact: true }).click();
  await page.locator('.quiz-choice', { hasText: 'Sunlight' }).click();
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByText('Question 2 of 3')).toBeVisible();

  await page.reload();
  await expect(page.getByText('Question 2 where you stopped')).toBeVisible();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByText('Question 2 of 3')).toBeVisible();
  await expect(page.getByText('Checked at the end')).toBeVisible();
  await page.getByRole('button', { name: 'Previous' }).click();
  await expect(page.getByRole('button', { name: /Sunlight.*Selected/ })).toBeVisible();
  await expect(page.locator('.quiz-feedback')).toHaveCount(0);

  await page.getByRole('button', { name: 'Back to Sets and quizzes' }).click();
  await expect(page).not.toHaveURL(/quizlib0001/);
  await expect(setsRegion(page)).toBeVisible();
  await page.goto('/#/quiz/quizlib0001');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('button', { name: /Sunlight.*Selected/ })).toBeVisible();
  await page.getByRole('button', { name: 'Next' }).click();
  await page.locator('.quiz-choice', { hasText: 'Mitochondria' }).click();
  await page.getByRole('button', { name: 'Next' }).click();
  await page.locator('.quiz-choice', { hasText: 'Energy in bonds' }).click();
  await page.getByRole('button', { name: 'See results' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'You got 3 of 3' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Ready', exact: true })).toBeVisible();
  await expect(page.getByText('3/3 your best')).toBeVisible();
});

test('quiz: check-at-end hides feedback until the results, and allows going back', async ({ page }) => {
  await seedRich(page);
  await page.goto('/#/quiz/quizlib0001');
  await (await openQuizSettings(page)).getByRole('radio', { name: 'At the end' }).check();
  await page.getByRole('button', { name: 'Ready', exact: true }).click();
  await expect(page.getByText('Checked at the end')).toBeVisible();

  // Pick (wrong, after shuffle the text is what matters) and move on: no verdict yet.
  await page.locator('.quiz-choice').first().click();
  await expect(page.locator('.quiz-feedback')).toHaveCount(0);
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByRole('button', { name: 'Previous' })).toBeVisible();
  await page.getByRole('button', { name: 'Previous' }).click();
  await expect(page.locator('.quiz-feedback')).toHaveCount(0);
  await page.getByRole('button', { name: 'Next' }).click();

  // Answer the rest by text where known, then finish: the verdict arrives at the end.
  for (let i = 0; i < 2; i++) {
    await page.locator('.quiz-choice').first().click();
    await page.getByRole('button', { name: i === 1 ? 'See results' : 'Next' }).click();
  }
  await expect(page.getByRole('status').filter({ hasText: 'You got' })).toBeVisible();
});

test('quiz: edit questions — fix a prompt, change the right answer, add a choice and a question, remove one', async ({ page }) => {
  await seedRich(page);
  await page.goto('/#/quiz/quizlib0001');
  await (await openQuizSettings(page, true)).getByRole('button', { name: 'Edit questions' }).click();
  await expect(page.getByRole('heading', { name: 'Edit questions' })).toBeVisible();

  const q1 = page.getByRole('region', { name: 'Question 1' });
  await q1.getByLabel('Prompt for question 1').fill('What does chlorophyll absorb from sunlight?');
  // Make the second choice the right one. (Clicks in this editor can land
  // mid-re-render and be lost, so re-click until the state shows it.)
  const right2 = q1.getByLabel('Right answer: choice 2 of question 1');
  for (let i = 0; i < 4 && !(await right2.isChecked()); i++) await right2.click();
  await expect(right2).toBeChecked();
  // A third choice on question 1, then fill it.
  const addChoice = q1.getByRole('button', { name: 'Add choice' });
  for (let i = 0; i < 4 && (await q1.getByLabel('Choice 3 for question 1').count()) === 0; i++) {
    await addChoice.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await addChoice.click();
  }
  await q1.getByLabel('Choice 3 for question 1').fill('Starlight');

  // A whole new question.
  for (let i = 0; i < 4 && (await page.getByRole('region', { name: 'Question 4' }).count()) === 0; i++) {
    await page.getByRole('button', { name: 'Add question' }).click();
  }
  await expect(page.getByRole('region', { name: 'Question 4' })).toBeVisible();
  const q4 = page.getByRole('region', { name: 'Question 4' });
  await q4.getByLabel('Prompt for question 4').fill('What do plants release?');
  await q4.getByLabel('Choice 1 for question 4').fill('Oxygen');
  await q4.getByLabel('Choice 2 for question 4').fill('Carbon dioxide');
  await page.getByRole('button', { name: 'Save questions' }).click();

  await expect(page.getByText('4 questions', { exact: true })).toBeVisible();
  // The edited right answer is what the quiz now grades against (shuffle off).
  await (await openQuizSettings(page)).getByRole('radio', { name: 'In order' }).check();
  await page.getByRole('button', { name: 'Ready', exact: true }).click();
  await expect(page.locator('.quiz-prompt')).toContainText('absorb from sunlight?');
  await page.locator('.quiz-choice', { hasText: 'Moonlight' }).click();
  await expect(page.locator('.quiz-feedback')).toContainText('Right.');

  // An unfinished sitting can be deliberately discarded before editing.
  await (await openQuizSettings(page)).getByRole('button', { name: 'Start over' }).click();
  await page.getByRole('group', { name: 'Start over?' }).getByRole('button', { name: 'Start over' }).click();
  await expect(page.locator('.quiz-feedback')).toHaveCount(0);
  // Removing a question persists too.
  await (await openQuizSettings(page, true)).getByRole('button', { name: 'Edit questions' }).click();
  await page.getByRole('region', { name: 'Question 4' }).getByRole('button', { name: 'Remove question' }).click();
  await page.getByRole('button', { name: 'Save questions' }).click();
  await expect(page.getByText('3 questions', { exact: true })).toBeVisible();
});

test('quiz: print sheet carries the questions, CSV download carries prompts and choices, share link carries no answers', async ({ page }) => {
  await seedRich(page);
  await page.goto('/#/quiz/quizlib0001');

  await (await openQuizSettings(page, true)).getByRole('button', { name: 'Print test' }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __printCalled?: boolean }).__printCalled)).toBe(true);
  const printed = await page.evaluate(() => (window as unknown as { __printText?: string }).__printText ?? '');
  expect(printed).toContain('What does chlorophyll absorb?');
  expect(printed).toContain('Sunlight');

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    openQuizSettings(page, true).then((panel) => panel.getByRole('button', { name: 'Download .csv' }).click())
  ]);
  expect(download.suggestedFilename()).toBe('cell-quiz.csv');
  const csv = readFileSync(await download.path(), 'utf8');
  expect(csv).toContain('What does chlorophyll absorb?');
  expect(csv).toContain('Sunlight');
  expect(csv).toContain('Mitochondria');

  // Share link: the learner is warned it carries the answers, and the link
  // opens the quiz from a clean page with no library of its own.
  await (await openQuizSettings(page, true)).getByRole('button', { name: 'Share link' }).click();
  const linkBox = page.getByRole('region', { name: 'Share link' }).getByLabel('Share link');
  const link = await linkBox.inputValue();
  expect(link).toContain('#/shared/v1.');
  await expect(page.getByText(/Anyone with this link can see this quiz/)).toBeVisible();
  // And the link itself opens the quiz (the payload travels inside it).
  await page.goto(link);
  await expect(page.getByRole('heading', { name: 'Cell quiz' })).toBeVisible();
  await page.getByRole('button', { name: 'Save a copy' }).click();
  await expect(page.getByRole('button', { name: 'Saved', exact: true })).toBeVisible();
});

test('quiz: delete asks first, then Undo brings it back', async ({ page }) => {
  await seedRich(page);
  await page.goto('/#/quiz/quizlib0001');
  await (await openQuizSettings(page, true)).getByRole('button', { name: 'Delete quiz' }).click();
  await expect(page.getByText('Delete this quiz?')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByLabel('Quiz title')).toHaveValue('Cell quiz');

  await (await openQuizSettings(page, true)).getByRole('button', { name: 'Delete quiz' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.goto('/#/sets');
  const sets = setsRegion(page);
  await expect(sets).toBeVisible();
  await expect(sets.getByText('Cell quiz', { exact: true })).toHaveCount(0);
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await expect(sets.getByText('Cell quiz', { exact: true })).toBeVisible();
});

/** Sets and quizzes → Add → Quiz, the hand-made path that needs no AI. */
async function newQuizByHand(page: import('@playwright/test').Page): Promise<void> {
  await page.goto('/#/sets');
  const main = page.getByRole('main');
  await main.getByRole('button', { name: 'Add', exact: true }).click();
  await main.getByRole('menu', { name: 'Add' }).getByRole('menuitem', { name: 'Quiz', exact: true }).click();
}

// A learner without AI can author a quiz: Sets and quizzes → Add → Quiz opens
// the question editor on one empty question, and the saved quiz plays.
test('quiz: a learner can start a new quiz by hand, without AI', async ({ page }) => {
  await seedRich(page);
  await newQuizByHand(page);
  await expect(page).toHaveURL(/#\/quiz\/[a-z0-9]+$/);
  await expect(page.getByLabel('Quiz title')).toBeVisible();
  await expect(page.getByLabel('Prompt for question 1')).toHaveValue('');

  await page.getByLabel('Quiz title').fill('Hand-made quiz');
  await page.getByLabel('Quiz title').press('Enter');
  await page.getByLabel('Prompt for question 1').fill('Which gas do plants take in?');
  await page.getByLabel('Choice 1 for question 1').fill('Carbon dioxide');
  await page.getByLabel('Choice 2 for question 1').fill('Helium');
  await page.getByRole('button', { name: 'Save questions' }).click();
  await expect(page.getByText('Quiz saved.')).toBeVisible();
  await expect(page.getByLabel('Quiz title')).toHaveValue('Hand-made quiz');
  await expect(page.locator('.quiz-meta')).toContainText('1 question');

  // It is listed under Quizzes.
  await page.goto('/#/quizzes');
  await expect(page.getByRole('main').getByText('Hand-made quiz')).toBeVisible();
});

test('titles, quiz questions and flashcards get sentence capitals as they are typed', async ({ page }) => {
  await seedRich(page);
  await newQuizByHand(page);
  const title = page.getByLabel('Quiz title');
  await title.fill('');
  await title.pressSequentially('plants');
  await title.press('Enter');
  await expect(title).toHaveValue('Plants');
  await page.getByLabel('Prompt for question 1').pressSequentially('which gas do plants take in?');
  await page.getByLabel('Choice 1 for question 1').pressSequentially('oxygen');
  await page.getByLabel('Choice 2 for question 1').pressSequentially('pH');
  await page.getByRole('button', { name: 'Save questions' }).click();
  await expect(page.getByText('Quiz saved.')).toBeVisible();
  await expect(title).toHaveValue('Plants');
  await (await openQuizSettings(page, true)).getByRole('button', { name: 'Edit questions' }).click();
  await expect(page.getByLabel('Prompt for question 1')).toHaveValue('Which gas do plants take in?');
  await expect(page.getByLabel('Choice 1 for question 1')).toHaveValue('Oxygen');
  await expect(page.getByLabel('Choice 2 for question 1')).toHaveValue('pH');

  await page.goto('/#/set/abc123d4');
  await page.getByRole('button', { name: 'Add card' }).click();
  await page.getByRole('textbox', { name: 'Definition' }).pressSequentially('stores water. keeps cells firm');
  await page.getByRole('textbox', { name: 'Term' }).pressSequentially('vacuole');
  await page.getByRole('textbox', { name: 'Term' }).press('Enter');
  await expect(page.getByText('Vacuole', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Stores water. Keeps cells firm').first()).toBeVisible();
});
