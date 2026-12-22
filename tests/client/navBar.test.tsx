// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/client/App';
import { LABELLED_FROM_PX, shouldUseIconRail } from '../../src/client/appShared';
import NavIcon from '../../src/client/components/NavIcon';
import Sidebar, { type SidebarProps } from '../../src/client/components/Sidebar';

function sidebarProps(overrides: Partial<SidebarProps> = {}): SidebarProps {
  return {
    railOpen: true,
    setRailOpen: vi.fn(),
    view: 'home',
    homeActive: true,
    iconRail: true,
    folders: [],
    itemId: null,
    totalDue: 0,
    reviewOpen: false,
    showSet: false,
    apiOnline: true,
    theme: 'light',
    toggleTheme: vi.fn(),
    newNote: vi.fn(),
    newDeck: vi.fn(),
    newSet: vi.fn(),
    newFolder: vi.fn(),
    openSettings: vi.fn(),
    setPaletteOpen: vi.fn(),
    goTo: vi.fn(),
    openFolder: vi.fn(),
    ...overrides
  };
}

describe('the labelled rail breakpoint', () => {
  it('shows labels from 1100px up in auto, icons only below it', () => {
    expect(LABELLED_FROM_PX).toBe(1100);
    expect(shouldUseIconRail('auto', true, false)).toBe(false);
    expect(shouldUseIconRail('auto', false, false)).toBe(true);
    expect(shouldUseIconRail('labels', false, false)).toBe(false);
    expect(shouldUseIconRail('icons', true, false)).toBe(true);
    // The phone bar is always icons, whatever was chosen.
    expect(shouldUseIconRail('labels', true, true)).toBe(true);
    expect(shouldUseIconRail('auto', true, true)).toBe(true);
  });
});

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

describe('icon rail tooltips', () => {
  it('gives every rail button a tooltip and a name', () => {
    const { container } = render(<Sidebar {...sidebarProps()} />);
    const home = screen.getByRole('button', { name: 'Home' });
    fireEvent.mouseOver(home);
    const tip = container.querySelector('.rail-tip');
    expect(tip?.textContent).toBe('Home');
    fireEvent.mouseOver(screen.getByRole('button', { name: 'Settings' }));
    expect(container.querySelector('.rail-tip')?.textContent).toBe('Settings');
    fireEvent.mouseOver(screen.getByRole('button', { name: 'Switch to dark theme' }));
    expect(container.querySelector('.rail-tip')?.textContent).toBe('Dark theme');
    fireEvent.mouseOver(screen.getByRole('button', { name: 'New' }));
    expect(container.querySelector('.rail-tip')?.textContent).toBe('New');
    fireEvent.mouseOver(screen.getByRole('button', { name: 'Search' }));
    expect(container.querySelector('.rail-tip')?.textContent).toMatch(/Search/);
    fireEvent.mouseOver(screen.getByRole('button', { name: /Focus 25m/ }));
    expect(container.querySelector('.rail-tip')?.textContent).toBe('Focus 25 minutes');
  });
});

describe('the active rail button inside restored folder cycles (W3-10)', () => {
  it('does not mark Notes active for a cycle member shown at the top level', () => {
    const alpha = { id: 'folderaa1', name: 'Alpha', color: 'cobalt' as const, parentId: 'folderbb1', createdAt: 1, updatedAt: 1 };
    const beta = { id: 'folderbb1', name: 'Beta', color: 'cobalt' as const, parentId: 'folderaa1', createdAt: 1, updatedAt: 1 };
    const child = { id: 'folderaa2', name: 'Child', color: 'cobalt' as const, parentId: 'folderaa1', createdAt: 1, updatedAt: 1 };
    const { unmount } = render(<Sidebar {...sidebarProps({ view: 'folder', itemId: alpha.id, folders: [alpha, beta, child], iconRail: false })} />);
    // Alpha's effective parent is the top level, so Notes is not its parent view.
    expect(screen.getByRole('button', { name: 'Notes' }).getAttribute('aria-current')).toBeNull();
    unmount();
    // A folder genuinely inside Alpha still marks Notes active.
    render(<Sidebar {...sidebarProps({ view: 'folder', itemId: child.id, folders: [alpha, beta, child], iconRail: false })} />);
    expect(screen.getByRole('button', { name: 'Notes' }).getAttribute('aria-current')).toBe('page');
  });
});

describe('the phone bottom bar', () => {
  it('has Home, Study, Notes and Ask AI tabs; More opens a sheet that closes with Escape and gives focus back', async () => {
    const props = sidebarProps({ phoneBar: true });
    render(<Sidebar {...props} />);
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

  it('has no top bar: Search sits beside the tabs, and New floats only on Home and Study', () => {
    const props = sidebarProps({ phoneBar: true, view: 'notes', homeActive: false });
    const { rerender } = render(<Sidebar {...props} />);
    // Nothing of the old top bar is left outside the More sheet.
    for (const name of ['Settings', 'Switch to dark theme', 'New']) expect(screen.queryByRole('button', { name })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Focus timer' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(props.setPaletteOpen).toHaveBeenCalledWith(true);

    rerender(<Sidebar {...props} view="home" homeActive />);
    expect(screen.getByRole('button', { name: 'New' })).toBeTruthy();
    rerender(<Sidebar {...props} view="study" />);
    expect(screen.getByRole('button', { name: 'New' })).toBeTruthy();
    // Not over a study mode, where the study controls float in its place.
    rerender(<Sidebar {...props} view="study" studying />);
    expect(screen.queryByRole('button', { name: 'New' })).toBeNull();
  });

  it('closes More when the already active phone tab is tapped', () => {
    const props = sidebarProps({ phoneBar: true });
    render(<Sidebar {...props} />);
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
    const props = sidebarProps({ phoneBar: true });
    render(<Sidebar {...props} />);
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
    const props = sidebarProps({ phoneBar: true, view: 'ask', homeActive: false, totalDue: 3 });
    const { container, rerender } = render(<Sidebar {...props} />);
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
    fireEvent.click(menu);
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Menu' })).getByRole('button', { name: 'Notes' }));
    expect(props.goTo).toHaveBeenCalledWith('notes');

    // Every other page keeps the tabs and Search, with no menu button.
    rerender(<Sidebar {...props} view="notes" />);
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

  it('shows Notes › Folder › Note on a note page, and every crumb leads somewhere', async () => {
    window.history.replaceState(null, '', '#/note/notee2e0001');
    render(<App />);
    const crumbs = await screen.findByRole('navigation', { name: 'Breadcrumb' });
    expect(within(crumbs).getByRole('button', { name: 'Notes' })).toBeTruthy();
    expect(within(crumbs).getByRole('button', { name: 'Science folder' })).toBeTruthy();
    expect(crumbs.textContent).toContain('Photosynthesis note');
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
    expect(deckCrumbs.textContent).toContain('Sunlight slides');
    fireEvent.click(within(deckCrumbs).getByRole('button', { name: 'Notes' }));
    expect(window.location.hash).toBe('#/notes');
  });
});
