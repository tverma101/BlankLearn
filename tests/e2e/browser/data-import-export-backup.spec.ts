/**
 * Data in and out (area 5): paste and file imports (Quizlet-style text,
 * CSV/TSV, Anki .apkg, Obsidian .zip, .md/.txt/.docx/.pdf notes), Anki
 * export, print sheets, storage in IndexedDB across reload, and a full
 * backup downloaded then restored into a fresh browser context where every
 * item type, the folder, progress and the chat history come back.
 * Browsers run headless and silent: --mute-audio plus stubs below.
 */
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { goStudy, libraryRegion, noteSource, studyTile } from './helpers';

test.use({ launchOptions: { args: ['--mute-audio'] } });

const FIX = join(process.cwd(), 'tests/fixtures/import');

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
    const pw = window as unknown as { __printText?: string; __printCalled?: boolean; print: () => void };
    pw.print = () => {
      pw.__printCalled = true;
      pw.__printText = document.querySelector('.print-area')?.textContent ?? document.body.textContent ?? '';
    };
  });
}

function tmpFile(name: string, data: Buffer | string): string {
  const dir = join(tmpdir(), 'blanklearn-e2e-data');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, data);
  return path;
}

/** A minimal one-page PDF whose text pdf.js can extract. */
function pdfWithText(text: string): Buffer {
  const stream = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefAt = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

/** Open the Library import panel (cards import by default). */
async function openImport(page: Page) {
  await page.goto('/#/library');
  const library = libraryRegion(page);
  await library.getByRole('button', { name: 'Add', exact: true }).click();
  await library.getByRole('menuitem', { name: 'Import cards' }).click();
  const panel = page.getByRole('region', { name: 'Import cards' });
  await expect(panel).toBeVisible();
  return { library, panel };
}

test('import: pasted Quizlet-style text previews, then becomes a set with those cards', async ({ page }) => {
  await silence(page);
  const { panel } = await openImport(page);
  await panel.getByLabel('Cards to import').fill('Mitochondria\tmakes ATP\nRibosome\tmakes proteins\nNucleus\tholds DNA');
  await expect(panel.getByText(/3 cards/).first()).toBeVisible();
  await panel.getByLabel('Title', { exact: true }).fill('Pasted cells');
  await panel.getByRole('button', { name: 'Create set with 3 cards' }).click();
  // Importing opens the new set.
  await expect(page.getByRole('main').getByRole('heading', { name: 'Pasted cells' })).toBeVisible();
  await goStudy(page);
  await studyTile(page, 'Flashcards').click();
  await expect(page.getByRole('main').getByText('1 / 3')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Flip card' })).toContainText('Mitochondria');
});

test('import: oversized TSV previews six deduplicated rows and becomes importable after replacement', async ({ page }) => {
  await silence(page);
  const { panel } = await openImport(page);
  const editor = panel.getByLabel('Cards to import');
  const rows = Array.from({ length: 900 }, (_, i) => `Synthetic term ${i}	Unique definition number ${i}`);
  await editor.fill([...rows, rows[0]].join('\n'));

  const preview = panel.locator('.import-preview');
  await expect(preview.getByText(/900 cards · 1 line will be skipped/)).toBeVisible();
  await expect(preview.getByRole('listitem')).toHaveCount(6);
  await expect(preview.getByText('and 894 more', { exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Create set with 900 cards' })).toBeDisabled();

  // Eight rows are valid and exceed the six-row display, so saving must use
  // the complete result rather than the rows shown in the preview.
  await editor.fill(rows.slice(0, 8).join('\n'));
  await panel.getByLabel('Title', { exact: true }).fill('Replacement TSV set');
  const save = panel.getByRole('button', { name: 'Create set with 8 cards' });
  await expect(save).toBeEnabled();
  await save.click();
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: 'Replacement TSV set' })).toBeVisible();
  await goStudy(page);
  await studyTile(page, 'Flashcards').click();
  await expect(main.getByText('1 / 8', { exact: true })).toBeVisible();
});

test('import: a CSV file and a TSV file both preview and import', async ({ page }) => {
  await silence(page);
  const { library, panel } = await openImport(page);
  const csv = tmpFile('cells.csv', 'Term,Definition\nChlorophyll,absorbs sunlight\nGlucose,stores energy\n');
  await panel.locator('input[type="file"]').first().setInputFiles(csv);
  await expect(panel.getByText(/2 cards/).first()).toBeVisible();
  await panel.getByLabel('Title', { exact: true }).fill('CSV cells');
  await panel.getByRole('button', { name: 'Create set with 2 cards' }).click();
  await expect(page.getByRole('main').getByRole('heading', { name: 'CSV cells' })).toBeVisible();

  const again = await openImport(page);
  const tsv = tmpFile('animals.tsv', 'Zebra\tstriped horse\nYak\thairy ox\n');
  await again.panel.locator('input[type="file"]').first().setInputFiles(tsv);
  await expect(again.panel.getByText(/2 cards/).first()).toBeVisible();
  await again.panel.getByLabel('Title', { exact: true }).fill('TSV animals');
  await again.panel.getByRole('button', { name: 'Create set with 2 cards' }).click();
  await expect(page.getByRole('main').getByRole('heading', { name: 'TSV animals' })).toBeVisible();
});

test('import: the Anki .apkg fixture previews its decks, says what it skips, and lands as sets', async ({ page }) => {
  await silence(page);
  const { library, panel } = await openImport(page);
  await panel.locator('input[type="file"]').first().setInputFiles(join(FIX, 'anki-bio.apkg'));
  // Grouped by deck, with the too-few-cards decks skipped and named.
  await expect(panel.getByText(/Biology/).first()).toBeVisible();
  await expect(panel.getByText(/skipped/i).first()).toBeVisible();
  await panel.getByRole('button', { name: 'Create set with 6 cards' }).click();
  await library.getByLabel('Search library').fill('Cell energy');
  await expect(library.getByText('Cell energy', { exact: true }).first()).toBeVisible();
});

test('import: the Obsidian vault zip becomes notes and lists the image it skipped', async ({ page }) => {
  await silence(page);
  const { library, panel } = await openImport(page);
  await panel.locator('input[type="file"]').first().setInputFiles(join(FIX, 'obsidian-vault.zip'));
  await expect(panel.getByText(/skipped/i).first()).toBeVisible();
  await expect(panel.getByText('diagram.png').first()).toBeVisible();
  await panel.getByRole('button', { name: /Import/ }).click();
  await library.getByLabel('Search library').fill('Cells');
  await expect(library.getByText('Cells', { exact: true }).first()).toBeVisible();
  await library.getByText('Cells', { exact: true }).first().click();
  await expect(await noteSource(page)).toHaveValue(/smallest unit of life/);
});

/** Add one notes file from Home and open the note it became. */
async function importNoteFile(page: Page, filePath: string): Promise<void> {
  await page.goto('/');
  await page.getByRole('main').getByRole('button', { name: 'Add sources' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add sources' });
  await dialog.getByLabel('Source files').setInputFiles(filePath);
  await dialog.getByRole('button', { name: 'Add to library' }).click();
  // The Library opens on what was added.
  await page.locator('.item-list .lead-title').first().click();
  await expect(page.locator('.note-read')).toBeVisible({ timeout: 20_000 });
  await noteSource(page);
}

test('import: a .md buffer opened from Home becomes a note with its Markdown intact', async ({ page }) => {
  await silence(page);
  const md = tmpFile('garden.md', '# Garden notes\n\n- **Tomato**: loves sun\n- **Basil**: beside the tomato\n');
  await importNoteFile(page, md);
  await expect(page.getByLabel('Note body')).toHaveValue(/\*\*Tomato\*\*: loves sun/);
});

test('import: a .txt buffer opened from Home becomes a note', async ({ page }) => {
  await silence(page);
  const txt = tmpFile('rivers.txt', 'Rivers carry water downhill to the sea.\n');
  await importNoteFile(page, txt);
  await expect(page.getByLabel('Note body')).toHaveValue(/Rivers carry water downhill/);
});

test('import: the .docx fixture opened from Home becomes a note with the document text', async ({ page }) => {
  await silence(page);
  await importNoteFile(page, join(FIX, 'google-docs-notes.docx'));
  await expect(page.getByLabel('Note body')).toHaveValue(/Glycolysis/);
  await expect(page.getByLabel('Note body')).toHaveValue(/Mitochondria/);
});

test('import: a generated .pdf opened from Home becomes a note with the page text', async ({ page }) => {
  await silence(page);
  const pdf = tmpFile('plant-power.pdf', pdfWithText('Plants turn sunlight into sugar'));
  await importNoteFile(page, pdf);
  await expect(page.getByLabel('Note body')).toHaveValue(/Plants turn sunlight into sugar/);
});

test('import: undoing a repeated card import preserves the first set after reload', async ({ page }) => {
  await silence(page);
  await page.goto('/#/library');
  const cardFile = tmpFile('Repeatable cards.tsv', 'Osmosis\twater crosses a membrane\nNADH\tcarries electrons\n');
  const add = async () => {
    await page.getByRole('main').getByRole('button', { name: 'Add sources' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Add sources' });
    await dialog.getByLabel('Source files').setInputFiles(cardFile);
    await expect(dialog.getByText('1 card set', { exact: true }).first()).toBeVisible();
    await dialog.getByRole('button', { name: 'Add to library', exact: true }).click();
    await expect(dialog).toHaveCount(0);
  };
  const saved = page.locator('.item-list .lead-title').filter({ hasText: /^Repeatable cards$/ });
  await add();
  await expect(saved).toHaveCount(1);
  await add();
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
  await expect(saved).toHaveCount(1);
  await page.reload();
  await expect(saved).toHaveCount(1);
});

test('import: a whole class at once lands in the Library, and "Add and study" studies all of it', async ({ page }) => {
  await silence(page);
  await page.goto('/#/library');
  await page.getByRole('main').getByRole('button', { name: 'Add sources' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add sources' });
  await dialog.getByLabel('Source files').setInputFiles([
    tmpFile('cells.md', '# Cells\n\n- **Mitochondria**: makes ATP\n- **Ribosome**: builds proteins\n'),
    tmpFile('rivers.txt', 'Rivers carry water downhill to the sea.\n'),
    join(FIX, 'google-docs-notes.docx'),
    tmpFile('plant-power.pdf', pdfWithText('Plants turn sunlight into sugar')),
    tmpFile('terms.csv', 'Osmosis,water moving across a membrane\nDiffusion,particles spreading out\n')
  ]);
  await expect(dialog.getByText('4 notes and 1 card set')).toBeVisible({ timeout: 20_000 });
  await dialog.getByRole('button', { name: 'Add and study' }).click();
  await expect(page).toHaveURL(/#\/study$/);
  await expect(page.locator('.study-source-name')).toContainText('+ 3 more');
  await page.goto('/#/library');
  for (const title of ['Cells', 'rivers', 'plant-power', 'terms']) await expect(libraryRegion(page).getByText(title, { exact: true })).toBeVisible();
});

test('export: flashcards Export downloads a real .apkg for Anki, and Print cards prints the terms', async ({ page }) => {
  await silence(page);
  await page.goto('/');
  await page.evaluate(() => {
    const now = Date.now();
    localStorage.setItem(
      'blanklearn:recent:v1',
      JSON.stringify([
        {
          id: 'abc123d4',
          title: 'Exportable set',
          sourceMarkdown: '# Exportable set\n\n- **Chlorophyll**: absorbs sunlight\n- **Oxygen**: released from water',
          difficulty: 45,
          blankCount: 2,
          updatedAt: now,
          score: null
        }
      ])
    );
  });
  await page.reload();
  await page.goto('/#/set/abc123d4');
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download .apkg for Anki' }).click()
  ]);
  expect(download.suggestedFilename()).toContain('.apkg');
  const path = await download.path();
  expect(path).toBeTruthy();
  const { unzipSync } = await import('fflate');
  const zip = unzipSync(new Uint8Array(readFileSync(path as string)));
  expect(zip['collection.anki2']).toBeTruthy();

  await page.getByRole('button', { name: 'Print cards' }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __printCalled?: boolean }).__printCalled)).toBe(true);
  const printed = await page.evaluate(() => (window as unknown as { __printText?: string }).__printText ?? '');
  expect(printed).toContain('Chlorophyll');
});

/** Seed one of everything, including chat history and a saved score. */
async function seedEverything(page: Page): Promise<void> {
  await silence(page);
  await page.goto('/');
  const now = Date.now();
  await page.evaluate((now) => {
    localStorage.setItem('blanklearn:folders:v1', JSON.stringify([{ id: 'folder001', name: 'Science folder', color: 'cobalt', parentId: null, createdAt: now - 5_000 }]));
    localStorage.setItem(
      'blanklearn:notes:v1',
      JSON.stringify([{ id: 'notelib0001', title: 'Backup note', body: '# Backup note\n\n- **ATP**: energy', folderId: 'folder001', createdAt: now - 4_000, updatedAt: now - 4_000, setId: null }])
    );
    localStorage.setItem(
      'blanklearn:quizzes:v1',
      JSON.stringify([
        {
          id: 'quizlib0001',
          title: 'Backup quiz',
          folderId: null,
          questions: [{ prompt: 'What makes ATP?', choices: ['Mitochondria', 'Nucleus'], answer: 0, why: 'Mitochondria.' }],
          createdAt: now - 2_000,
          updatedAt: now - 2_000,
          best: 1,
          last: 1
        }
      ])
    );
    localStorage.setItem(
      'blanklearn:decks:v1',
      JSON.stringify([
        {
          id: 'decklib0001',
          title: 'Backup slides',
          folderId: null,
          theme: 'ocean',
          slides: [{ layout: 'title', title: 'Backup slides', subtitle: '', points: [], body: '', quote: '', by: '', big: '', visual: '', notes: '' }],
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
          title: 'Backup set',
          sourceMarkdown: '# Backup set\n\n- **Chlorophyll**: absorbs sunlight\n- **Glucose**: stores energy',
          difficulty: 45,
          blankCount: 2,
          updatedAt: now,
          score: { correct: 2, total: 2 },
          folderId: 'folder001'
        }
      ])
    );
    localStorage.setItem('blanklearn:set:v1:abc123d4', JSON.stringify({ testBest: 100 }));
    localStorage.setItem(
      'blanklearn:chat:v2',
      JSON.stringify([
        {
          id: 'conv0001',
          title: 'Backup chat',
          createdAt: now - 1_000,
          updatedAt: now - 1_000,
          messages: [
            { role: 'user', content: 'Hello backup', id: 'm1', at: now - 1_000 },
            { role: 'assistant', content: 'Saved reply about cells', id: 'm2', at: now - 900 }
          ]
        }
      ])
    );
  }, now);
  await page.reload();
}

test('backup: full backup downloads, restores into a fresh context, and everything comes back', async ({ page, browser }) => {
  await seedEverything(page);
  await page.goto('/#/set/abc123d4');
  await goStudy(page);
  await expect(page.getByRole('main').getByRole('button', { name: /Test A practice test/ })).toContainText('best 100%');
  await page.goto('/#/settings/data');
  await expect(page.getByRole('region', { name: 'Your data' })).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download backup' }).click()
  ]);
  const backupText = readFileSync(await download.path(), 'utf8');
  // The backup carries every collection, including the chat history.
  for (const needle of ['Backup note', 'Backup set', 'Backup quiz', 'Backup slides', 'Science folder', 'Hello backup']) {
    expect(backupText).toContain(needle);
  }
  const backupPath = tmpFile('full-backup.json', backupText);

  // A fresh browser context: no storage, no keys, nothing carried over.
  const port = process.env.E2E_WEB_PORT ?? '5173';
  const fresh = await browser.newContext({ baseURL: `http://localhost:${port}` });
  const page2 = await fresh.newPage();
  await silence(page2);
  await page2.goto('/#/settings/data');
  await expect(page2.getByRole('region', { name: 'Your data' })).toBeVisible();
  await page2.getByLabel('Backup file').setInputFiles(backupPath);
  const dialog = page2.getByRole('alertdialog', { name: 'Restore backup' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('1 set, 1 note, 1 quiz, 1 presentation, 1 folder');
  await page2.getByRole('button', { name: 'Replace my data' }).click();

  // Library first: quiz and presentation at the top; set and note in their folder.
  await page2.goto('/#/library');
  const library = libraryRegion(page2);
  await expect(library.getByText('Backup quiz', { exact: true })).toBeVisible();
  await expect(library.getByText('Backup slides', { exact: true })).toBeVisible();
  await library.getByRole('button', { name: 'Science folder', exact: true }).click();
  await expect(library.getByText('Backup note', { exact: true })).toBeVisible();
  await expect(library.getByText('Backup set', { exact: true })).toBeVisible();

  // Progress came back with the set (its saved score).
  await library.getByText('Backup set', { exact: true }).click();
  await goStudy(page2);
  await expect(page2.getByRole('main').getByRole('button', { name: /Test A practice test/ })).toContainText('best 100%');

  // The chat history came back too.
  await page2.goto('/#/ask');
  await page2.getByRole('button', { name: 'History', exact: true }).click();
  await expect(page2.getByRole('button', { name: /Backup chat \d/ })).toBeVisible();
  await fresh.close();
});

test('storage: a note made in the UI is in IndexedDB and still here after reload', async ({ page }) => {
  await silence(page);
  await page.goto('/#/library');
  const library = libraryRegion(page);
  await library.getByRole('button', { name: 'Add', exact: true }).click();
  await library.getByRole('menuitem', { name: 'Note' }).click();
  await page.getByLabel('Note body').fill('- **IndexedDB**: survives reload');
  await expect(page.locator('.note-saved')).toContainText('Saved');

  const inIdb = await page.evaluate(
    () =>
      new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 4_000);
        const done = (v: boolean) => {
          clearTimeout(timer);
          resolve(v);
        };
        const open = indexedDB.open('blanklearn-library');
        open.onerror = () => done(false);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('entries')) return done(false);
          const req = db.transaction('entries', 'readonly').objectStore('entries').getAll();
          req.onsuccess = () => done(JSON.stringify(req.result).includes('IndexedDB'));
          req.onerror = () => done(false);
        };
      })
  );
  expect(inIdb).toBe(true);

  await page.reload();
  await expect(await noteSource(page)).toHaveValue(/IndexedDB/);
});
