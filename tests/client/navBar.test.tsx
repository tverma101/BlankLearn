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
    closeRailButtonRef: { current: null },
    view: 'home',
    homeActive: true,
    iconRail: true,
    folders: [],
    itemId: null,
    recent: [],
    totalDue: 0,
    reviewOpen: false,
    generationInput: null,
    quizTitle: '',
    showSet: false,
    blanksLength: 0,
    answeredCount: 0,
    apiOnline: true,
    theme: 'light',
    toggleTheme: vi.fn(),
    newNote: vi.fn(),
    newDeck: vi.fn(),
    newSet: vi.fn(),
    openCreate: vi.fn(),
    newFolder: vi.fn(),
    notes: [],
    quizzes: [],
    openSettings: vi.fn(),
    setPaletteOpen: vi.fn(),
    goTo: vi.fn(),
    openReview: vi.fn(),
    openFolder: vi.fn(),
    openMode: vi.fn(),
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
    fireEvent.mouseOver(screen.getByRole('button', { name: 'Go to…' }));
    expect(container.querySelector('.rail-tip')?.textContent).toMatch(/Go to/);
    fireEvent.mouseOver(screen.getByRole('button', { name: /Focus 25m/ }));
    expect(container.querySelector('.rail-tip')?.textContent).toBe('Focus 25 minutes');
  });
});

describe('the active rail button inside restored folder cycles (W3-10)', () => {
  it('does not mark Library active for a cycle member shown at the top level', () => {
    const alpha = { id: 'folderaa1', name: 'Alpha', color: 'cobalt' as const, parentId: 'folderbb1', createdAt: 1, updatedAt: 1 };
    const beta = { id: 'folderbb1', name: 'Beta', color: 'cobalt' as const, parentId: 'folderaa1', createdAt: 1, updatedAt: 1 };
    const child = { id: 'folderaa2', name: 'Child', color: 'cobalt' as const, parentId: 'folderaa1', createdAt: 1, updatedAt: 1 };
    const { unmount } = render(<Sidebar {...sidebarProps({ view: 'folder', itemId: alpha.id, folders: [alpha, beta, child], iconRail: false })} />);
    // Alpha's effective parent is the top level, so Library is not its parent view.
    expect(screen.getByRole('button', { name: 'Library' }).getAttribute('aria-current')).toBeNull();
    unmount();
    // A folder genuinely inside Alpha still marks Library active.
    render(<Sidebar {...sidebarProps({ view: 'folder', itemId: child.id, folders: [alpha, beta, child], iconRail: false })} />);
    expect(screen.getByRole('button', { name: 'Library' }).getAttribute('aria-current')).toBe('page');
  });
});

describe('the phone bottom bar', () => {
  it('has five tabs; AI and More open sheets that close with Escape and give focus back', async () => {
    const props = sidebarProps({ phoneBar: true });
    render(<Sidebar {...props} />);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    for (const name of ['Home', 'Library', 'Review', 'AI', 'More']) {
      expect(within(nav).getByRole('button', { name })).toBeTruthy();
    }
    expect(within(nav).queryByRole('button', { name: 'Ask AI' })).toBeNull();
    expect(within(nav).queryByRole('button', { name: 'Make with AI' })).toBeNull();
    expect(within(nav).queryByRole('button', { name: 'Progress' })).toBeNull();

    // The AI sheet offers both AI destinations.
    const aiTab = within(nav).getByRole('button', { name: 'AI' });
    fireEvent.click(aiTab);
    const aiSheet = screen.getByRole('dialog', { name: 'AI' });
    expect(aiTab.getAttribute('aria-expanded')).toBe('true');
    expect(within(aiSheet).getByRole('button', { name: 'Make with AI' })).toBeTruthy();
    expect(within(aiSheet).getByRole('button', { name: 'Ask AI' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(within(aiSheet).getByRole('button', { name: 'Make with AI' })));
    // Tab wraps inside the sheet instead of leaving it.
    (within(aiSheet).getByRole('button', { name: 'Close' }) as HTMLElement).focus();
    fireEvent.keyDown(within(aiSheet).getByRole('button', { name: 'Close' }), { key: 'Tab' });
    expect(document.activeElement).toBe(within(aiSheet).getByRole('button', { name: 'Make with AI' }));
    // Escape closes and focus returns to the AI tab.
    fireEvent.keyDown(within(aiSheet).getByRole('button', { name: 'Make with AI' }), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(aiTab);

    // The More sheet carries Progress, Settings and Go to….
    const moreTab = within(nav).getByRole('button', { name: 'More' });
    fireEvent.click(moreTab);
    const moreSheet = screen.getByRole('dialog', { name: 'More' });
    expect(within(moreSheet).getByRole('button', { name: 'Progress' })).toBeTruthy();
    expect(within(moreSheet).getByRole('button', { name: 'Settings' })).toBeTruthy();
    expect(within(moreSheet).getByRole('button', { name: 'Go to…' })).toBeTruthy();
    fireEvent.click(within(moreSheet).getByRole('button', { name: 'Progress' }));
    expect(props.goTo).toHaveBeenCalledWith('dashboard');
    expect(screen.queryByRole('dialog')).toBeNull();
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

  it('shows Library › Folder › Note on a note page, and every crumb leads somewhere', async () => {
    window.history.replaceState(null, '', '#/note/notee2e0001');
    render(<App />);
    const crumbs = await screen.findByRole('navigation', { name: 'Breadcrumb' });
    expect(within(crumbs).getByRole('button', { name: 'Library' })).toBeTruthy();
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

  it('shows the same way back on quiz and presentation pages', async () => {
    window.history.replaceState(null, '', '#/quiz/quize2e0001');
    const first = render(<App />);
    const quizCrumbs = await screen.findByRole('navigation', { name: 'Breadcrumb' });
    expect(within(quizCrumbs).getByRole('button', { name: 'Library' })).toBeTruthy();
    expect(within(quizCrumbs).getByRole('button', { name: 'Science folder' })).toBeTruthy();
    expect(quizCrumbs.textContent).toContain('Photosynthesis quiz');
    first.unmount();

    window.history.replaceState(null, '', '#/deck/deck000001');
    render(<App />);
    const deckCrumbs = await screen.findByRole('navigation', { name: 'Breadcrumb' });
    expect(within(deckCrumbs).getByRole('button', { name: 'Library' })).toBeTruthy();
    expect(within(deckCrumbs).getByRole('button', { name: 'Science folder' })).toBeTruthy();
    expect(deckCrumbs.textContent).toContain('Sunlight slides');
    fireEvent.click(within(deckCrumbs).getByRole('button', { name: 'Library' }));
    expect(window.location.hash).toBe('#/library');
  });
});
