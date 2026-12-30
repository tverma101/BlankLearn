// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/client/App';
import AppNav, { type AppNavProps } from '../../src/client/components/AppNav';
import NavIcon from '../../src/client/components/NavIcon';

function navProps(overrides: Partial<AppNavProps> = {}): AppNavProps {
  return {
    view: 'home',
    homeActive: true,
    totalDue: 0,
    reviewOpen: false,
    showSet: false,
    apiOnline: true,
    theme: 'light',
    toggleTheme: vi.fn(),
    openSettings: vi.fn(),
    setPaletteOpen: vi.fn(),
    goTo: vi.fn(),
    ...overrides
  };
}

describe('the settings gear', () => {
  it('is a gear, not the sun it sits beside', () => {
    const { container } = render(
      <span>
        <NavIcon name="settings" />
        <NavIcon name="sun" />
      </span>
    );
    const [gear, sun] = [...container.querySelectorAll('path')].map((p) => p.getAttribute('d'));
    expect(gear).toContain('M19.4 15'); // the gear's teeth
    expect(gear).not.toBe(sun);
    expect(sun).toContain('M8 12a4 4'); // the sun keeps its rays
  });
});

describe('the top bar', () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => sessionStorage.clear());

  it('names every place, marks the one you are in, and has no New button', () => {
    const props = navProps({ totalDue: 12 });
    const { rerender } = render(<AppNav {...props} />);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Home', 'Study12 due', 'Notes', 'Progress', 'Ask AI']);
    expect(screen.queryByRole('button', { name: 'New' })).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'BlankLearn' })).toBeTruthy();
    const current = () => within(nav).getAllByRole('button').filter((b) => b.getAttribute('aria-current') === 'page').map((b) => b.getAttribute('aria-label') ?? b.textContent);
    expect(current()).toEqual(['Home']);
    for (const view of ['notes', 'note', 'deck', 'folder', 'presentations'] as const) {
      rerender(<AppNav {...props} view={view} homeActive={false} />);
      expect(current(), view).toEqual(['Notes']);
    }
    fireEvent.click(within(nav).getByRole('button', { name: 'Progress' }));
    expect(props.goTo).toHaveBeenCalledWith('dashboard');
  });

  it('gives a study mode or game the whole window', () => {
    const { container } = render(<AppNav {...navProps({ inMode: true })} />);
    expect(container.childElementCount).toBe(0);
  });

  it('opens Search, and says when it is open', () => {
    const props = navProps();
    const { rerender } = render(<AppNav {...props} />);
    const search = screen.getByRole('button', { name: 'Search' });
    expect(search.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(search);
    expect(props.setPaletteOpen).toHaveBeenCalledWith(true);
    rerender(<AppNav {...props} paletteOpen />);
    expect(search.getAttribute('aria-expanded')).toBe('true');
  });

  it('keeps Settings, the theme and the timer behind the gear, by keyboard too', () => {
    const props = navProps();
    render(<AppNav {...props} />);
    const gear = screen.getByRole('button', { name: 'Settings menu' });
    fireEvent.click(gear);
    const menu = screen.getByRole('menu', { name: 'Settings menu' });
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual(['Settings', 'Dark theme', 'Start focus timer 25m']);
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0]!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items[2]);
    fireEvent.keyDown(items[2]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[0]);
    // A theme can be tried without the menu going away.
    fireEvent.click(items[1]!);
    expect(props.toggleTheme).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.keyDown(items[1]!, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(gear);
    fireEvent.click(gear);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(gear);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Settings' }));
    expect(props.openSettings).toHaveBeenCalledWith('general');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('shows the timer in the bar only while it is in use', () => {
    render(<AppNav {...navProps()} />);
    const timer = () => screen.queryByRole('group', { name: 'Focus timer' });
    expect(timer()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Settings menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^Start focus timer/ }));
    expect(timer()?.textContent).toContain('25:00');
    fireEvent.click(screen.getByRole('button', { name: 'Settings menu' }));
    expect(screen.queryByRole('menuitem', { name: /^Start focus timer/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(timer()).toBeNull();
    // Stop is gone, so focus goes to the gear instead of nowhere.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Settings menu' }));
  });

  it('keeps a running timer in view when a mode fills the window', () => {
    const { rerender } = render(<AppNav {...navProps()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Settings menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^Start focus timer/ }));
    rerender(<AppNav {...navProps({ inMode: true })} />);
    expect(screen.queryByRole('button', { name: 'Settings menu' })).toBeNull();
    expect(screen.getByRole('group', { name: 'Focus timer' }).textContent).toContain('25:00');
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(screen.queryByRole('group', { name: 'Focus timer' })).toBeNull();
  });

  it('closes the gear menu when a shortcut opens Search, and Search gives focus back to the gear', async () => {
    render(<App />);
    const gear = screen.getByRole('button', { name: 'Settings menu' });
    fireEvent.click(gear);
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Settings' }), { key: 'k', ctrlKey: true });
    expect(screen.queryByRole('menu')).toBeNull();
    const input = within(await screen.findByRole('dialog', { name: 'Go to' })).getByRole('combobox');
    fireEvent.keyDown(input, { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(gear));
  });

  it('lets a finished break be put away', () => {
    sessionStorage.setItem('blanklearn:focus-timer:v1', JSON.stringify({ kind: 'break', endsAt: null }));
    render(<AppNav {...navProps()} />);
    expect(screen.getByText('Break over')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('group', { name: 'Focus timer' })).toBeNull();
  });
});

describe('the phone bottom bar', () => {
  it('has Home, Study, Notes and Ask AI tabs; More opens a sheet that closes with Escape and gives focus back', async () => {
    const props = navProps({ phoneBar: true });
    render(<AppNav {...props} />);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    for (const name of ['Home', 'Study', 'Notes', 'Ask AI', 'More']) {
      expect(within(nav).getByRole('button', { name })).toBeTruthy();
    }
    expect(within(nav).queryByRole('button', { name: 'Review' })).toBeNull();
    expect(within(nav).queryByRole('button', { name: 'Games' })).toBeNull();
    expect(within(nav).queryByRole('button', { name: 'Progress' })).toBeNull();
    expect(within(nav).queryByRole('button', { name: 'Make with AI' })).toBeNull();

    // The More sheet carries the rest: Progress, Settings, the theme and the focus timer.
    // Review and the sets and quizzes are on Study, and presentations on Notes, so none
    // has a button of its own; Search has its own button beside the tabs.
    const moreTab = within(nav).getByRole('button', { name: 'More' });
    fireEvent.click(moreTab);
    const moreSheet = screen.getByRole('dialog', { name: 'More' });
    expect(moreTab.getAttribute('aria-expanded')).toBe('true');
    expect([...moreSheet.querySelectorAll('[data-sheet-item]')].map((b) => b.textContent)).toEqual(['Progress', 'Settings', 'Dark theme']);
    expect(within(moreSheet).getByRole('button', { name: /^Focus 25m/ })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(within(moreSheet).getByRole('button', { name: 'Progress' })));
    // Tab wraps inside the sheet instead of leaving it.
    (within(moreSheet).getByRole('button', { name: 'Close' }) as HTMLElement).focus();
    fireEvent.keyDown(within(moreSheet).getByRole('button', { name: 'Close' }), { key: 'Tab' });
    expect(document.activeElement).toBe(within(moreSheet).getByRole('button', { name: 'Progress' }));
    // Escape closes and focus returns to the More tab.
    fireEvent.keyDown(within(moreSheet).getByRole('button', { name: 'Progress' }), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(moreTab);

    fireEvent.click(moreTab);
    fireEvent.click(within(screen.getByRole('dialog', { name: 'More' })).getByRole('button', { name: 'Progress' }));
    expect(props.goTo).toHaveBeenCalledWith('dashboard');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('has no top bar, and no New button: Search sits beside the tabs', () => {
    const props = navProps({ phoneBar: true });
    render(<AppNav {...props} />);
    for (const name of ['Settings', 'Settings menu', 'New']) expect(screen.queryByRole('button', { name })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Focus timer' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(props.setPaletteOpen).toHaveBeenCalledWith(true);
  });

  it('closes More when the already active phone tab is tapped', () => {
    const props = navProps({ phoneBar: true });
    render(<AppNav {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.getByRole('dialog', { name: 'More' })).toBeTruthy();
    const home = screen.getByRole('button', { name: 'Home' });
    home.focus();
    fireEvent.click(home);
    expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull();
    expect(props.goTo).toHaveBeenCalledWith('home');
    expect(document.activeElement).toBe(home);
  });

  it('switches from More to Search with just one modal and restores Search focus', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 640px)' || query === '(max-width: 900px)', addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    try {
      render(<App />);
      fireEvent.click(screen.getByRole('button', { name: 'More' }));
      const more = screen.getByRole('dialog', { name: 'More' });
      await waitFor(() => expect(document.activeElement).toBe(within(more).getByRole('button', { name: 'Progress' })));
      const search = screen.getByRole('button', { name: 'Search' });
      search.focus();
      fireEvent.click(search);
      const palette = await screen.findByRole('dialog', { name: 'Go to' });
      expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull();
      expect(screen.getAllByRole('dialog')).toEqual([palette]);
      const input = within(palette).getByRole('combobox');
      await waitFor(() => expect(document.activeElement).toBe(input));
      fireEvent.keyDown(input, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(document.activeElement).toBe(search);
    } finally {
      cleanup();
      vi.unstubAllGlobals();
    }
  });

  it('switches the theme from More without closing it, and shows a running focus timer on the More tab', () => {
    sessionStorage.clear();
    const props = navProps({ phoneBar: true });
    render(<AppNav {...props} />);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    fireEvent.click(within(nav).getByRole('button', { name: 'More' }));
    const moreSheet = screen.getByRole('dialog', { name: 'More' });
    fireEvent.click(within(moreSheet).getByRole('button', { name: 'Dark theme' }));
    expect(props.toggleTheme).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog', { name: 'More' })).toBeTruthy();

    fireEvent.click(within(moreSheet).getByRole('button', { name: /^Focus 25m/ }));
    expect(within(moreSheet).getByRole('button', { name: 'Stop' })).toBeTruthy();
    // The tab keeps its name for screen readers and shows the time left.
    const moreTab = within(nav).getByRole('button', { name: 'More' });
    expect(moreTab.querySelector('.phone-timer')?.textContent).toBe('25:00');
    fireEvent.click(within(moreSheet).getByRole('button', { name: 'Stop' }));
    expect(moreTab.querySelector('.phone-timer')).toBeNull();
    sessionStorage.clear();
  });

  it('gives Ask AI the whole bottom: the tabs and Search give way to a menu button with everything in a drawer', async () => {
    const props = navProps({ phoneBar: true, view: 'ask', homeActive: false, totalDue: 3 });
    const { container, rerender } = render(<AppNav {...props} />);
    // The tab bar is hidden by its rail class; Search moves into the menu.
    expect(container.querySelector('.rail')?.classList.contains('is-phone-chat')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Search' })).toBeNull();

    const menu = screen.getByRole('button', { name: 'Menu' });
    fireEvent.click(menu);
    const drawer = screen.getByRole('dialog', { name: 'Menu' });
    expect(menu.getAttribute('aria-expanded')).toBe('true');
    expect([...drawer.querySelectorAll('.phone-sheet-item')].map((b) => b.textContent)).toEqual([
      'Search', 'Home', 'Study3 due', 'Notes', 'Ask AI', 'Progress', 'Settings', 'Dark theme'
    ]);
    expect(within(drawer).getByRole('button', { name: 'Ask AI' }).getAttribute('aria-current')).toBe('page');
    expect(within(drawer).getByRole('button', { name: /^Focus 25m/ })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(within(drawer).getByRole('button', { name: 'Search' })));
    // Escape closes it and focus goes back to the menu button.
    fireEvent.keyDown(within(drawer).getByRole('button', { name: 'Search' }), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(menu);

    fireEvent.click(menu);
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Menu' })).getByRole('button', { name: 'Search' }));
    expect(props.setPaletteOpen).toHaveBeenCalledWith(true);
    expect(document.activeElement).toBe(menu);
    fireEvent.click(menu);
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Menu' })).getByRole('button', { name: 'Notes' }));
    expect(props.goTo).toHaveBeenCalledWith('notes');

    // Every other page keeps the tabs and Search, with no menu button.
    rerender(<AppNav {...props} view="notes" />);
    expect(container.querySelector('.rail')?.classList.contains('is-phone-chat')).toBe(false);
    expect(screen.queryByRole('button', { name: 'Menu' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Search' })).toBeTruthy();
  });
});

describe('item page breadcrumbs', () => {
  beforeEach(() => {
    localStorage.clear();
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: { speak() {}, cancel() {}, getVoices: () => [], speaking: false, pending: false, paused: false, addEventListener() {}, removeEventListener() {} }
    });
    const now = Date.now();
    localStorage.setItem('blanklearn:folders:v1', JSON.stringify([{ id: 'folder001', name: 'Science folder', color: 'cobalt', parentId: null, createdAt: now - 4000 }]));
    localStorage.setItem(
      'blanklearn:notes:v1',
      JSON.stringify([
        { id: 'notee2e0001', title: 'Photosynthesis note', body: '- **Chlorophyll**: absorbs sunlight', folderId: 'folder001', createdAt: now - 3000, updatedAt: now - 3000, setId: null }
      ])
    );
    localStorage.setItem(
      'blanklearn:quizzes:v1',
      JSON.stringify([
        { id: 'quize2e0001', title: 'Photosynthesis quiz', folderId: 'folder001', questions: [{ prompt: 'What does chlorophyll absorb?', choices: ['Sunlight', 'Moonlight'], answer: 0, why: 'Chlorophyll absorbs sunlight.' }], createdAt: now - 1000, updatedAt: now - 1000, best: null, last: null }
      ])
    );
    localStorage.setItem(
      'blanklearn:decks:v1',
      JSON.stringify([
        { id: 'deck000001', title: 'Sunlight slides', folderId: 'folder001', createdAt: now - 500, updatedAt: now - 500, theme: 'auto', slides: [{ title: 'Sunlight', subtitle: '', points: ['Chlorophyll absorbs sunlight'], body: '', quote: '', big: '', notes: '', layout: 'title', image: null, chart: null }] }
      ])
    );
  });
  afterEach(() => {
    cleanup();
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  });

  it('shows Notes › Folder on a note page, and every crumb leads somewhere', async () => {
    window.history.replaceState(null, '', '#/note/notee2e0001');
    render(<App />);
    const crumbs = await screen.findByRole('navigation', { name: 'Breadcrumb' });
    expect(within(crumbs).getByRole('button', { name: 'Notes' })).toBeTruthy();
    expect(within(crumbs).getByRole('button', { name: 'Science folder' })).toBeTruthy();
    // The title is said once: in its own field.
    expect(crumbs.textContent).not.toContain('Photosynthesis note');
    expect(window.location.hash).toBe('#/note/notee2e0001');
    fireEvent.click(within(crumbs).getByRole('button', { name: 'Science folder' }));
    expect(window.location.hash).toBe('#/folder/folder001');
    const folderCrumbs = await screen.findByRole('navigation', { name: 'Breadcrumb' });
    expect(within(folderCrumbs).getByText('Science folder')).toBeTruthy();
    // The note editor is gone; the folder lists the note instead.
    expect(screen.queryByLabelText('Note title')).toBeNull();
    expect(screen.getByText('Photosynthesis note')).toBeTruthy();
  });

  it('shows the way back on quiz pages through Study, and on presentation pages through Notes', async () => {
    window.history.replaceState(null, '', '#/quiz/quize2e0001');
    const first = render(<App />);
    // A quiz fills the window like a game: one bar with its name and an arrow back, no breadcrumb.
    const back = await screen.findByRole('button', { name: 'Back to Sets and quizzes' });
    expect(screen.getByRole('heading', { name: 'Photosynthesis quiz' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
    // Its question editor is an ordinary page again.
    fireEvent.click(screen.getByRole('button', { name: 'Settings', expanded: false }));
    fireEvent.click(screen.getByRole('button', { name: 'More', expanded: false }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit questions' }));
    const quizCrumbs = await screen.findByRole('navigation', { name: 'Breadcrumb' });
    expect(within(quizCrumbs).getAllByRole('button').map((crumb) => crumb.textContent)).toEqual(['Study', 'Sets and quizzes']);
    expect(quizCrumbs.textContent).toContain('Photosynthesis quiz');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(back.isConnected).toBe(false);
    fireEvent.click(await screen.findByRole('button', { name: 'Back to Sets and quizzes' }));
    expect(window.location.hash).toBe('#/sets');
    first.unmount();

    window.history.replaceState(null, '', '#/deck/deck000001');
    render(<App />);
    const deckCrumbs = await screen.findByRole('navigation', { name: 'Breadcrumb' });
    expect(within(deckCrumbs).getByRole('button', { name: 'Notes' })).toBeTruthy();
    expect(within(deckCrumbs).getByRole('button', { name: 'Science folder' })).toBeTruthy();
    // Its title is in its own field just below, so the trail leaves it out.
    expect(deckCrumbs.textContent).toBe('NotesScience folder');
    const deckTitle = await screen.findByLabelText<HTMLInputElement>('Presentation title');
    expect(deckTitle.value).toBe('Sunlight slides');
    fireEvent.click(within(deckCrumbs).getByRole('button', { name: 'Notes' }));
    expect(window.location.hash).toBe('#/notes');
  });
});
