/**
 * Shared seed and drivers for the games/nav specs. Content is seeded the way
 * a learner's browser would hold it (the app's own localStorage keys, as in
 * helpers.ts), then every game is played through the visible UI: prompts are
 * read off the screen and the matching term/definition from this file's known
 * card list is picked, exactly as a learner who knows the set would.
 * Browsers run headless and silent: speech and media playback are stubbed.
 */
import { expect, type Locator, type Page } from '@playwright/test';

export const BIG_SET_ID = 'setbig0001';
export const TINY_SET_ID = 'settiny001';
export const NOTE_ID = 'notee2e0100';
export const QUIZ_ID = 'quize2e0100';
export const DECK_ID = 'deckbig001';

/** The big set's cards: distinct terms and definitions, every term 5–11 letters so Crossword can place them all. */
export const CARDS: ReadonlyArray<{ term: string; definition: string }> = [
  { term: 'Chlorophyll', definition: 'absorbs sunlight' },
  { term: 'Glucose', definition: 'stores energy' },
  { term: 'Oxygen', definition: 'released from water' },
  { term: 'Carbon', definition: 'dioxide taken in' },
  { term: 'Energy', definition: 'released by respiration' },
  { term: 'Water', definition: 'carries minerals up' },
  { term: 'Sunlight', definition: 'powers photosynthesis' },
  { term: 'Stomata', definition: 'pores that open and close' }
];
export const DEF_BY_TERM = new Map(CARDS.map((c) => [c.term, c.definition]));
export const TERM_BY_DEF = new Map(CARDS.map((c) => [c.definition, c.term]));

/** Silence every sound a browser run could make: speech, media elements, WebAudio. */
export async function stubAudio(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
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
    const proto = HTMLMediaElement.prototype as unknown as { play: () => Promise<void> };
    proto.play = () => Promise.resolve();
    class SilentAudio {
      createOscillator(): unknown {
        return { connect() {}, start() {}, stop() {}, frequency: { value: 0 } };
      }
      createGain(): unknown {
        return { connect() {}, gain: { value: 0 } };
      }
      connect(): void {}
      close(): Promise<void> {
        return Promise.resolve();
      }
      resume(): Promise<void> {
        return Promise.resolve();
      }
    }
    w.AudioContext = SilentAudio;
    w.webkitAudioContext = SilentAudio;
  });
}

const bigMarkdown = `# Botany cards\n\n${CARDS.map((c) => `- **${c.term}**: ${c.definition}`).join('\n')}`;
const tinyMarkdown = '# Tiny set\n\n- **Alpha**: first letter\n- **Beta**: second letter';

/** One big 8-card set, one tiny 2-card set, a botany note (plus fillers), four quizzes and two decks. */
export async function seedGamesLibrary(page: Page): Promise<void> {
  await stubAudio(page);
  await page.goto('/');
  const now = Date.now();
  await page.evaluate(
    ({ now, bigMd, tinyMd }) => {
    const notes = [
      {
        id: 'notee2e0100',
        title: 'Botany note',
        body: '- **Roots**: anchor the plant\n- **Stem**: lifts the leaves\n- **Leaves**: catch the light\n- **Flowers**: make the seeds\n- **Seeds**: grow new plants\n- **Pollen**: carried by bees',
        folderId: null,
        createdAt: now - 5_000,
        updatedAt: now - 5_000,
        setId: null
      },
      { id: 'notee2e0101', title: 'Alpha topics', body: 'First filler note about rivers.', folderId: null, createdAt: now - 4_000, updatedAt: now - 4_000, setId: null },
      { id: 'notee2e0102', title: 'Marine basics', body: 'Second filler note about tides.', folderId: null, createdAt: now - 3_000, updatedAt: now - 3_000, setId: null },
      { id: 'notee2e0103', title: 'Volcano notes', body: 'Third filler note about eruptions.', folderId: null, createdAt: now - 2_000, updatedAt: now - 2_000, setId: null }
    ];
    const mkQuiz = (id: string, title: string, at: number) => ({
      id,
      title,
      folderId: null,
      questions: [
        { prompt: 'What does chlorophyll absorb?', choices: ['Sunlight', 'Moonlight', 'Sound waves'], answer: 0, why: 'Chlorophyll absorbs sunlight.' },
        { prompt: 'Which gas do plants release?', choices: ['Carbon dioxide', 'Oxygen', 'Nitrogen'], answer: 1, why: 'Plants release oxygen.' },
        { prompt: 'Where does glucose store energy?', choices: ['Roots', 'Flowers', 'Its bonds'], answer: 2, why: 'Glucose stores energy in its bonds.' },
        { prompt: 'What opens and closes for gas exchange?', choices: ['Stomata', 'Veins', 'Petals'], answer: 0, why: 'Stomata open and close for gas exchange.' },
        { prompt: 'What powers photosynthesis?', choices: ['Moonlight', 'Sunlight', 'Wind'], answer: 1, why: 'Sunlight powers photosynthesis.' }
      ],
      createdAt: at,
      updatedAt: at,
      best: null,
      last: null
    });
    const slide = (title: string, points: string[]) => ({
      layout: 'points',
      title,
      subtitle: '',
      points,
      body: '',
      quote: '',
      by: '',
      big: '',
      visual: '',
      notes: ''
    });
    const mkDeck = (id: string, title: string, at: number) => ({
      id,
      title,
      folderId: null,
      theme: 'auto',
      slides: [
        slide('Roots', ['anchor the plant', 'drink from the soil']),
        slide('Stem', ['lifts the leaves', 'carries water up']),
        slide('Leaves', ['catch the light', 'make the food']),
        slide('Flowers', ['make the seeds', 'attract bees']),
        slide('Seeds', ['grow new plants', 'rest until spring'])
      ],
      createdAt: at,
      updatedAt: at
    });
    const recent = [
      { id: 'setbig0001', title: 'Botany cards', sourceMarkdown: bigMd, difficulty: 45, blankCount: 8, updatedAt: now - 1_000, score: null, folderId: null },
      { id: 'settiny001', title: 'Tiny set', sourceMarkdown: tinyMd, difficulty: 45, blankCount: 2, updatedAt: now - 2_000, score: null, folderId: null }
    ];
    localStorage.setItem('blanklearn:folders:v1', '[]');
    localStorage.setItem('blanklearn:notes:v1', JSON.stringify(notes));
    localStorage.setItem(
      'blanklearn:quizzes:v1',
      JSON.stringify([mkQuiz('quize2e0100', 'Botany quiz', now - 1_500), mkQuiz('quize2e0101', 'Cell quiz', now - 2_500), mkQuiz('quize2e0102', 'Energy quiz', now - 3_500), mkQuiz('quize2e0103', 'Water quiz', now - 4_500)])
    );
    localStorage.setItem('blanklearn:decks:v1', JSON.stringify([mkDeck('deckbig001', 'Plant parts', now - 1_800), mkDeck('deckalt001', 'Plant parts two', now - 2_800)]));
    localStorage.setItem('blanklearn:recent:v1', JSON.stringify(recent));
    },
    { now, bigMd: bigMarkdown, tinyMd: tinyMarkdown }
  );
  await page.reload();
}

/* ── small reading helpers ─────────────────────────────────────────────── */

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Text of the first match, whitespace-collapsed the way a reader sees it. */
export async function textOf(locator: Locator): Promise<string> {
  return norm((await locator.first().textContent()) ?? '');
}

/** Click the nth button in `group` whose visible text equals `text` exactly. */
export async function clickButtonWithText(group: Locator, text: string): Promise<void> {
  const buttons = group.locator('button');
  const count = await buttons.count();
  for (let i = 0; i < count; i++) {
    const label = norm((await buttons.nth(i).textContent()) ?? '');
    if (label === norm(text)) {
      await buttons.nth(i).click();
      return;
    }
  }
  throw new Error(`no button with exact text “${text}”`);
}

/** Open a set mode from the set page's mode grid and press its start button. */
export async function startGameFromSetPage(page: Page, setId: string, mode: string, modeLabel: string, startLabel: RegExp): Promise<void> {
  await page.goto(`/#/set/${setId}/${mode}`);
  const start = page.getByRole('button', { name: startLabel });
  await expect(start, `${mode} intro start button`).toBeVisible();
  await start.click();
}

/** Read an Arcade/Blocks prompt term and click its definition option. Returns false when the round is over. */
async function answerChoiceQuestion(page: Page, wrong = false): Promise<boolean> {
  const prompt = page.locator('.game-prompt-text strong').first();
  if ((await prompt.count()) === 0) return false;
  const term = norm((await prompt.textContent()) ?? '');
  const correct = DEF_BY_TERM.get(term);
  if (!correct) throw new Error(`unknown prompt term “${term}”`);
  const options = page.locator('.game-options button');
  const count = await options.count();
  if (count === 0) return false;
  // During the feedback beat the options are disabled; wait them out instead of clicking through.
  if (!(await options.first().isEnabled().catch(() => false))) {
    await page.waitForTimeout(300);
    return true;
  }
  let picked = -1;
  for (let i = 0; i < count; i++) {
    const label = (await options.nth(i).getAttribute('aria-label')) ?? '';
    const text = norm(label.replace(/^Answer \d+: /, ''));
    if (wrong ? text !== norm(correct) : text === norm(correct)) {
      picked = i;
      break;
    }
  }
  if (picked < 0) throw new Error(`no ${wrong ? 'wrong' : 'right'} option for “${term}”`);
  await options.nth(picked).click();
  return true;
}

/* ── the nine game drivers: each plays a full round to the finish screen ── */

/** Match: read each tile, tap the term then its definition. */
export async function playMatch(page: Page): Promise<void> {
  const grid = page.locator('.match-grid');
  await expect(grid).toBeVisible();
  for (const card of CARDS) {
    const tiles = grid.locator('button:not([disabled])');
    if ((await tiles.count()) === 0) break;
    await clickButtonWithText(grid, card.term).catch(async () => {
      /* the pair was already cleared */
    });
    await clickButtonWithText(grid, card.definition).catch(() => undefined);
  }
  await expect(page.getByRole('button', { name: 'Play again' })).toBeVisible();
}

/** Memory: tiles start face down, so pairs are matched by card id (SEC-1: client-side game). */
export async function playMemory(page: Page): Promise<void> {
  const tiles = page.locator('.memory-tile');
  const ids = await tiles.evaluateAll((els) => els.map((el) => el.getAttribute('data-card-id')));
  const byId = new Map<string, number[]>();
  ids.forEach((id, i) => {
    if (!id) return;
    byId.set(id, [...(byId.get(id) ?? []), i]);
  });
  for (const pair of byId.values()) {
    await tiles.nth(pair[0]!).click();
    await tiles.nth(pair[1]!).click();
  }
  await expect(page.getByRole('button', { name: 'Play again' })).toBeVisible();
}

/** Arcade: read the falling term, pick its definition, for the whole round. */
export async function playArcade(page: Page): Promise<void> {
  for (let guard = 0; guard < 80; guard++) {
    if (await page.getByRole('button', { name: 'Play again' }).isVisible().catch(() => false)) break;
    if (!(await answerChoiceQuestion(page))) break;
    await page.waitForTimeout(150);
  }
  await expect(page.getByRole('button', { name: 'Play again' })).toBeVisible();
}

/** Blocks: answer right to earn a piece, then drop it in a cycling column. */
export async function playBlocks(page: Page): Promise<void> {
  let col = 0;
  for (let guard = 0; guard < 120; guard++) {
    if (await page.getByRole('button', { name: 'Play again' }).isVisible().catch(() => false)) break;
    const dropBtn = page.getByRole('button', { name: new RegExp(`Drop piece in column ${col + 1}$`) });
    if (await dropBtn.isVisible().catch(() => false)) {
      await dropBtn.click();
      col = (col + 1) % 8;
      continue;
    }
    if (!(await answerChoiceQuestion(page))) break;
    await page.waitForTimeout(120);
  }
  await expect(page.getByRole('button', { name: 'Play again' })).toBeVisible();
}

/** Bond Lab (calm): join matching bench pieces by card id until the heat finishes the round. */
export async function playBonds(page: Page): Promise<void> {
  const bench = page.locator('.bond-piece');
  const raiseHeat = page.getByRole('button', { name: /^Raise heat by / });
  for (let guard = 0; guard < 120; guard++) {
    if (await page.getByRole('button', { name: 'Play again' }).isVisible().catch(() => false)) break;
    const ids = await bench.evaluateAll((els) => els.map((el) => el.getAttribute('data-card-id')));
    if (ids.length < 2) {
      // Calm mode waits for the learner to raise the heat, even with no loose pieces.
      if (await raiseHeat.isVisible()) await raiseHeat.click();
      else await page.waitForTimeout(200);
      continue;
    }
    const firstId = ids[0];
    const mate = ids.findIndex((id, i) => i > 0 && id === firstId);
    if (mate < 0) throw new Error('bench piece without a mate');
    await bench.nth(0).click();
    await bench.nth(mate).click();
    await page.waitForTimeout(80);
  }
  await expect(page.getByRole('button', { name: 'Play again' })).toBeVisible();
}

/** Crossword: click each clue, type its known term, then finish. */
export async function playCrossword(page: Page): Promise<void> {
  const clues = page.locator('.crossword-clue-list .crossword-clue');
  const count = await clues.count();
  for (let i = 0; i < count; i++) {
    const clueText = norm((await clues.nth(i).textContent()) ?? '');
    const card = CARDS.find((c) => clueText.toLowerCase().includes(c.definition.toLowerCase()));
    if (!card) continue;
    await clues.nth(i).click();
    const activeLabel = (await page.locator('.crossword-cell.is-active').getAttribute('aria-label')) ?? '';
    const letterMatch = /letter (\d+) of/.exec(activeLabel);
    const startIndex = letterMatch ? Number(letterMatch[1]) - 1 : 0;
    await page.keyboard.type([...card.term].slice(startIndex).join(''));
    await page.waitForTimeout(60);
  }
  await page.getByRole('button', { name: "I'm done" }).click();
  await expect(page.getByRole('button', { name: 'Play again' })).toBeVisible();
}

/** Helix: read the definition, type its term, press Enter. */
export async function playHelix(page: Page): Promise<void> {
  const input = page.getByLabel('Type the term');
  for (let guard = 0; guard < 40; guard++) {
    if (await page.getByRole('button', { name: 'Play again' }).isVisible().catch(() => false)) break;
    if (!(await input.isVisible().catch(() => false))) {
      await page.waitForTimeout(200);
      continue;
    }
    const def = await textOf(page.locator('.helix-definition'));
    const term = TERM_BY_DEF.get(def);
    if (!term) throw new Error(`unknown Helix definition “${def}”`);
    await input.fill(term);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(120);
  }
  await expect(page.getByRole('button', { name: 'Play again' })).toBeVisible();
}

/** True or false (calm): read the claim, judge it against the known pair, press Next. */
export async function playTrueFalse(page: Page): Promise<void> {
  for (let guard = 0; guard < 140; guard++) {
    if (await page.getByRole('button', { name: 'Play again' }).isVisible().catch(() => false)) break;
    const trueBtn = page.getByRole('button', { name: 'True', exact: true });
    // The round can end between these two checks; without a limit this waits for a button that is gone.
    if (!(await trueBtn.isEnabled({ timeout: 1_000 }).catch(() => false))) {
      await page.waitForTimeout(250);
      continue;
    }
    const term = await textOf(page.locator('.tf-term'));
    const shown = await textOf(page.locator('.tf-definition'));
    const correct = DEF_BY_TERM.get(term);
    if (!correct) throw new Error(`unknown True-or-false term “${term}”`);
    await page.getByRole('button', { name: norm(shown) === norm(correct) ? 'True' : 'False', exact: true }).click();
    await page.waitForTimeout(250);
    const next = page.getByRole('button', { name: 'Next', exact: true });
    if (await next.isVisible().catch(() => false)) await next.click();
    await page.waitForTimeout(120);
  }
  await expect(page.getByRole('button', { name: 'Play again' })).toBeVisible();
}

/** Assemble: read the definition, then snap the term's pieces in greedily by prefix. */
export async function playAssemble(page: Page): Promise<void> {
  const bench = page.locator('.assemble-bench button');
  for (let guard = 0; guard < 40; guard++) {
    if (await page.getByRole('button', { name: 'Play again' }).isVisible().catch(() => false)) break;
    // Between cards the bench is briefly empty while the next one is dealt.
    for (let wait = 0; wait < 25 && (await bench.count()) === 0; wait++) await page.waitForTimeout(200);
    if ((await bench.count()) === 0) continue;
    const def = await textOf(page.locator('.assemble-definition'));
    const term = TERM_BY_DEF.get(def);
    if (!term) throw new Error(`unknown Assemble definition “${def}”`);
    let remaining = term;
    for (let step = 0; step < 30 && remaining; step++) {
      let labels = await bench.evaluateAll((els) => els.map((el) => (el.getAttribute('aria-label') ?? '').replace(/^Piece: /, '')));
      let at = labels.findIndex((t) => remaining.toLowerCase().startsWith(t.toLowerCase()) && t.length > 0);
      for (let retry = 0; at < 0 && retry < 4; retry++) {
        await page.waitForTimeout(400);
        labels = await bench.evaluateAll((els) => els.map((el) => (el.getAttribute('aria-label') ?? '').replace(/^Piece: /, '')));
        at = labels.findIndex((t) => remaining.toLowerCase().startsWith(t.toLowerCase()) && t.length > 0);
      }
      if (at < 0) throw new Error(`no bench piece continues “${term}” (remaining “${remaining}”, bench ${labels.join('|')})`);
      remaining = remaining.slice(labels[at]!.length);
      await bench.nth(at).click();
      await page.waitForTimeout(40);
    }
    const check = page.getByRole('button', { name: 'Check assembly' });
    if (await check.isVisible().catch(() => false)) {
      await expect(check).toBeEnabled();
      await check.click();
      const next = page.getByRole('button', { name: 'Next', exact: true });
      if (await next.isVisible()) await next.click();
      // The finished card stays on screen through its feedback beat; wait for the next card (or the end).
      for (let wait = 0; wait < 30; wait++) {
        if (await page.getByRole('button', { name: 'Play again' }).isVisible().catch(() => false)) break;
        if ((await textOf(page.locator('.assemble-definition'))) !== def) break;
        await page.waitForTimeout(250);
      }
    }
  }
  await expect(page.getByRole('button', { name: 'Play again' })).toBeVisible();
}

export { answerChoiceQuestion };
