import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { MOD_KEY, type Theme, type View } from '../appShared';
import { childFolders, effectiveParentOf, type Folder } from '../folders';
import type { SettingsSection } from '../route';
import type { SaveProblem } from '../saveHealth';
import { requestChat, useChatIndex } from '../ai/chatIndex';
import { FocusTimerControls, useFocusTimer } from './FocusTimer';
import type { FocusTimerSettings } from '../settings';
import NavIcon, { type IconName } from './NavIcon';
import NewMenu from './NewMenu';

/** One breadcrumb entry: a label and, unless it is the current page, where it leads. */
export type Crumb = { label: string; onClick?: () => void };

export interface SidebarProps {
  focusTimer?: FocusTimerSettings;
  railOpen: boolean;
  setRailOpen: (open: boolean) => void;
  closeRailButtonRef: RefObject<HTMLButtonElement | null>;
  view: View;
  homeActive: boolean;
  iconRail: boolean;
  /** Phone width (640px and under): no top bar. Five tabs float at the bottom beside Search; New floats above them on Home and Study; the rest is in More. */
  phoneBar?: boolean;
  folders: readonly Folder[];
  itemId: string | null;
  totalDue: number;
  reviewOpen: boolean;
  /** The open set's own page, part of Study. */
  showSet: boolean;
  /** A study mode or game is on screen. */
  studying?: boolean;
  apiOnline: boolean | null;
  theme: Theme;
  toggleTheme: () => void;
  /** Open the Add sources dialog; absent where the screen does not offer it. */
  onAddSources?: () => void;
  newNote: (folderId?: string | null) => void;
  /** Start a blank presentation; absent where the screen does not offer it. */
  newDeck?: (folderId?: string | null) => void;
  newQuiz?: (folderId?: string | null) => void;
  newSet: () => void;
  newFolder: (name: string, parentId?: string | null) => void;
  openSettings: (section: SettingsSection) => void;
  setPaletteOpen: (open: boolean) => void;
  goTo: (view: View, id?: string | null) => void;
  openFolder: (id: string) => void;
}

/** Recent chats the rail lists before an "All chats" link; a long history lives on the Ask AI page. */
const RAIL_CHATS = 5;

/** The rail: brand, search and five destinations, then recent chats and top-level folders. Items themselves live in Notes and Study. */
export default function Sidebar(props: SidebarProps) {
  const { railOpen, setRailOpen, closeRailButtonRef, view, homeActive, iconRail, phoneBar = false, folders, itemId, totalDue, reviewOpen, showSet, studying = false, apiOnline, theme, toggleTheme, onAddSources, newNote, newDeck, newQuiz, newSet, newFolder, openSettings, setPaletteOpen, goTo, openFolder } = props;

  // One timer for both places it shows: the rail foot, or on a phone the More sheet (and the More tab while it runs).
  const focus = useFocusTimer({ preferences: props.focusTimer });

  // Recent chats, as in most chat apps. The icon rail and phone bar have no room; Ask AI → History has them all.
  const chatIndex = useChatIndex(!iconRail);

  // Icon-rail tooltips: one fixed tip beside the hovered or focused button.
  // Fixed, because the rail scrolls and would clip an absolute one. Buttons
  // carry their words in data-tip (and as an accessible name); the phone bar
  // shows words on the buttons themselves, so it never shows tips.
  const [tip, setTip] = useState<{ text: string; top: number; left: number } | null>(null);
  const showTipFor = (el: HTMLElement | null) => {
    if (!iconRail || phoneBar) return;
    const text = el?.dataset.tip;
    if (!text) {
      setTip(null);
      return;
    }
    const box = el.getBoundingClientRect();
    setTip({ text, top: box.top + box.height / 2, left: box.right + 10 });
  };
  const tippy = (event: MouseEvent | FocusEvent) => showTipFor((event.target as HTMLElement).closest<HTMLElement>('[data-tip]'));
  const hideTip = () => setTip(null);
  useEffect(() => {
    if (!iconRail || phoneBar) setTip(null);
  }, [iconRail, phoneBar]);

  // The phone bar's AI and More sheets: five tabs, the other destinations one tap away.
  const [sheet, setSheet] = useState<'ai' | 'more' | 'menu' | null>(null);
  const aiTabRef = useRef<HTMLButtonElement>(null);
  const moreTabRef = useRef<HTMLButtonElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  // Ask AI on a phone has no tab bar: the bottom is the composer's, and a menu button at the top opens the rest.
  const chatMode = phoneBar && view === 'ask';
  const closeSheet = (refocus = true) => {
    const trigger = sheet === 'ai' ? aiTabRef.current : sheet === 'menu' ? menuButtonRef.current : moreTabRef.current;
    setSheet(null);
    if (refocus) trigger?.focus();
  };
  useEffect(() => {
    if (!phoneBar) setSheet(null);
  }, [phoneBar]);
  useEffect(() => {
    setSheet(null);
  }, [view]);
  useEffect(() => {
    if (!sheet) return;
    const run = () => sheetRef.current?.querySelector<HTMLElement>('[data-sheet-item]')?.focus();
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 0);
  }, [sheet]);
  useEffect(() => {
    if (!sheet) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') closeSheet();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheet]);
  const sheetKeys = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeSheet();
      return;
    }
    if (event.key !== 'Tab' || !sheetRef.current) return;
    const stops = [...sheetRef.current.querySelectorAll<HTMLButtonElement>('button')].filter((el) => !el.disabled);
    if (!stops.length) return;
    const at = stops.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.shiftKey ? (at <= 0 ? stops.length - 1 : at - 1) : at === stops.length - 1 ? 0 : at + 1;
    event.preventDefault();
    stops[next]?.focus();
  };
  const sheetItem = (run: () => void) => () => {
    closeSheet(false);
    run();
  };

  const navButton = (
    target: View,
    icon: IconName,
    label: ReactNode,
    tip: string,
    extra: ReactNode = null,
    active = view === target,
    onClick = () => goTo(target)
  ) => (
    <button
      type="button"
      className={`nav-item${active ? ' is-active' : ''}`}
      aria-current={active ? 'page' : undefined}
      aria-label={iconRail ? tip : undefined}
      data-tip={iconRail ? tip : undefined}
      onClick={phoneBar && sheet ? sheetItem(onClick) : onClick}
    >
      <NavIcon name={icon} />
      <span className="nav-label">{label}</span>
      {extra}
    </button>
  );

  return (
        <aside className={`rail${chatMode ? ' is-phone-chat' : ''}`} id="rail" aria-label="Navigation" hidden={!railOpen} onMouseOver={tippy} onMouseLeave={hideTip} onFocus={tippy} onBlur={hideTip} onScrollCapture={hideTip}>
          <div className="rail-top">
            <div className="wordmark">
              <svg className="wordmark-logo" viewBox="0 0 32 32" width="28" height="28" aria-hidden="true" focusable="false">
                <rect width="32" height="32" rx="6" fill="#546bf3" />
                <g fill="none" stroke="#fff" strokeLinecap="round">
                  <path d="M8.5 10h15M8.5 22h10M8.5 16h2.5" strokeWidth="2.6" />
                  <rect x="14.5" y="13" width="9" height="6" rx="1.5" strokeWidth="1.8" />
                </g>
              </svg>
              <h1 className="wordmark-name">
                <span>Blank</span>
                <span>Learn</span>
              </h1>
              <button
                type="button"
                ref={closeRailButtonRef}
                className="rail-toggle"
                onClick={() => setRailOpen(false)}
                aria-label="Close sidebar"
                aria-controls="rail"
                aria-expanded="true"
                title="Close sidebar"
              >
                <span aria-hidden="true">«</span>
              </button>
            </div>
            {!phoneBar && <NewMenu onSources={onAddSources} onNote={() => newNote(view === 'folder' ? itemId : null)} onSet={newSet} onFolder={(name) => newFolder(name, view === 'folder' ? itemId : null)} onPresentation={newDeck ? () => newDeck(view === 'folder' ? itemId : null) : undefined} onQuiz={newQuiz ? () => newQuiz(view === 'folder' ? itemId : null) : undefined} />}
            {!phoneBar && <button
              type="button"
              className="rail-search"
              onClick={() => setPaletteOpen(true)}
              aria-haspopup="dialog"
              data-tip={iconRail ? `Go to (${MOD_KEY}K)` : undefined}
            >
              <NavIcon name="search" />
              <span className="nav-label">Go to…</span>
              <span className="meta nav-kbd" aria-hidden="true">
                {MOD_KEY}K
              </span>
            </button>}
          </div>

          <nav className="rail-nav" aria-label="Main">
            {navButton('home', 'home', 'Home', 'Home', null, homeActive)}
            {navButton(
              'study',
              'study',
              'Study',
              totalDue > 0 ? `Study (${totalDue} due)` : 'Study',
              totalDue > 0 && (
                <span className="meta nav-due">
                  {totalDue}
                  <span className="nav-due-word"> due</span>
                </span>
              ),
              // Study is one place: its page, the sets and quizzes, every mode and game, and the due review all light it.
              (['study', 'games', 'sets', 'quizzes', 'quiz'] as View[]).includes(view) || reviewOpen || showSet || studying
            )}
            {navButton(
              'notes',
              'library',
              'Notes',
              'Notes',
              null,
              (['notes', 'presentations', 'note', 'deck'] as View[]).includes(view) ||
                (view === 'folder' && (iconRail || phoneBar || effectiveParentOf(folders, itemId) !== null))
            )}
            {!phoneBar && navButton('dashboard', 'dashboard', 'Progress', 'Progress')}
            {navButton('ask', 'ask', 'Ask AI', 'Ask AI', null, view === 'ask')}
            {phoneBar && (
              <button
                ref={moreTabRef}
                type="button"
                className={`nav-item phone-tab${view === 'dashboard' || view === 'settings' ? ' is-active' : ''}`}
                aria-haspopup="dialog"
                aria-expanded={sheet === 'more'}
                aria-controls={sheet === 'more' ? 'phone-sheet' : undefined}
                onClick={() => setSheet(sheet === 'more' ? null : 'more')}
              >
                <NavIcon name="more" />
                {/* A running timer shows here, as the minimized tab bar shows a playing track. */}
                {focus.visible && focus.left ? (
                  <>
                    <span className="nav-label phone-timer" aria-hidden="true">{focus.left}</span>
                    <span className="sr-only">More</span>
                  </>
                ) : (
                  <span className="nav-label">More</span>
                )}
              </button>
            )}
            {!iconRail && !phoneBar && chatIndex.chats.length > 0 && (
              <>
                <p className="rail-label" id="rail-chats-label">
                  Chats
                </p>
                <ul className="rail-chats" aria-labelledby="rail-chats-label">
                  {chatIndex.chats.slice(0, RAIL_CHATS).map((chat) => {
                    const current = view === 'ask' && chatIndex.activeId === chat.id;
                    return (
                      <li key={chat.id}>
                        <button
                          type="button"
                          className={`nav-item nav-chat${current ? ' is-active' : ''}`}
                          aria-current={current ? 'page' : undefined}
                          title={chat.title}
                          onClick={() => {
                            requestChat(chat.id);
                            if (view !== 'ask') goTo('ask');
                          }}
                        >
                          <span className="nav-label">{chat.title}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
                {chatIndex.chats.length > RAIL_CHATS && (
                  <button type="button" className="nav-item nav-chat nav-more-link" onClick={() => goTo('ask')}>
                    <span className="nav-label">All chats ({chatIndex.chats.length})</span>
                  </button>
                )}
              </>
            )}
            {!iconRail && !phoneBar && folders.length > 0 && (
              <>
                <p className="rail-label" aria-hidden="true">
                  Folders
                </p>
                {childFolders(folders, null).map((f) => (
                  <button key={f.id} type="button" className={`nav-item nav-folder c-${f.color}${view === 'folder' && itemId === f.id ? ' is-active' : ''}`} onClick={() => openFolder(f.id)} aria-current={view === 'folder' && itemId === f.id ? 'page' : undefined}>
                    <span className="nav-folder-dot" aria-hidden="true" />
                    <span className="nav-label">{f.name}</span>
                  </button>
                ))}
              </>
            )}
          </nav>

          {phoneBar && sheet && (
            <>
              <div className="phone-sheet-backdrop" aria-hidden="true" onClick={() => closeSheet()} />
              <div
                ref={sheetRef}
                id="phone-sheet"
                className={`phone-sheet${sheet === 'menu' ? ' is-drawer' : ''}`}
                role="dialog"
                aria-modal="true"
                aria-label={sheet === 'menu' ? 'Menu' : 'More'}
                onKeyDown={sheetKeys}
              >
                {sheet === 'menu' && (
                  <>
                    <button type="button" data-sheet-item className="phone-sheet-item" aria-haspopup="dialog" onClick={sheetItem(() => setPaletteOpen(true))}>
                      <NavIcon name="search" />
                      <span>Search</span>
                    </button>
                    <span className="phone-sheet-rule" aria-hidden="true" />
                    <button type="button" className="phone-sheet-item" onClick={sheetItem(() => goTo('home'))}>
                      <NavIcon name="home" />
                      <span>Home</span>
                    </button>
                    <button type="button" className="phone-sheet-item" onClick={sheetItem(() => goTo('study'))}>
                      <NavIcon name="study" />
                      <span>Study</span>
                      {totalDue > 0 && <span className="meta phone-sheet-due">{totalDue} due</span>}
                    </button>
                    <button type="button" className="phone-sheet-item" onClick={sheetItem(() => goTo('notes'))}>
                      <NavIcon name="library" />
                      <span>Notes</span>
                    </button>
                    <button type="button" className="phone-sheet-item" aria-current="page" onClick={() => closeSheet()}>
                      <NavIcon name="ask" />
                      <span>Ask AI</span>
                    </button>
                    <span className="phone-sheet-rule" aria-hidden="true" />
                  </>
                )}
                <>
                    <button type="button" data-sheet-item className="phone-sheet-item" aria-current={view === 'dashboard' ? 'page' : undefined} onClick={sheetItem(() => goTo('dashboard'))}>
                      <NavIcon name="dashboard" />
                      <span>Progress</span>
                    </button>
                    <button type="button" data-sheet-item className="phone-sheet-item" aria-current={view === 'settings' ? 'page' : undefined} onClick={sheetItem(() => openSettings('general'))}>
                      <NavIcon name="settings" />
                      <span>Settings</span>
                    </button>
                    <button type="button" data-sheet-item className="phone-sheet-item" onClick={toggleTheme}>
                      <NavIcon name={theme === 'dark' ? 'sun' : 'moon'} />
                      <span>{theme === 'dark' ? 'Light theme' : 'Dark theme'}</span>
                    </button>
                    <FocusTimerControls state={focus} />
                  </>
                <button type="button" className="phone-sheet-close" aria-label="Close" onClick={() => closeSheet()}>
                  ×
                </button>
              </div>
            </>
          )}
          {phoneBar && !chatMode && (
            <button type="button" className="phone-search" aria-label="Search" aria-haspopup="dialog" onClick={sheetItem(() => setPaletteOpen(true))}>
              <NavIcon name="search" />
            </button>
          )}
          {chatMode && (
            <button
              ref={menuButtonRef}
              type="button"
              className="phone-menu-btn"
              aria-label={focus.visible && focus.left ? `Menu, focus timer ${focus.left}` : 'Menu'}
              aria-haspopup="dialog"
              aria-expanded={sheet === 'menu'}
              aria-controls={sheet === 'menu' ? 'phone-sheet' : undefined}
              onClick={() => setSheet(sheet === 'menu' ? null : 'menu')}
            >
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true" focusable="false">
                <path d="M4 7h16M4 12h16M4 17h16" />
              </svg>
              {focus.visible && focus.left ? <span className="phone-menu-timer" aria-hidden="true" /> : null}
            </button>
          )}
          {phoneBar && !sheet && (view === 'home' || (view === 'study' && !studying && !reviewOpen)) && (
            <div className="phone-new">
              <NewMenu up onSources={onAddSources} onNote={() => newNote(null)} onSet={newSet} onFolder={(name) => newFolder(name, null)} onPresentation={newDeck ? () => newDeck(null) : undefined} onQuiz={newQuiz ? () => newQuiz(null) : undefined} />
            </div>
          )}
          {/* The timer's own status speaks while the More sheet shows it; this one speaks the rest of the time. */}
          {phoneBar && (
            <p className="sr-only" role="status">
              {sheet === 'more' || sheet === 'menu' ? '' : focus.visible && focus.finished === 'focus' ? 'Focus done' : focus.visible && focus.finished === 'break' ? 'Break over' : ''}
            </p>
          )}
          {tip && (
            <div className="rail-tip" aria-hidden="true" style={{ top: tip.top, left: tip.left }}>
              {tip.text}
            </div>
          )}

          <div className="rail-foot">
            {apiOnline === false && (
              <p className="api-status is-offline" role="status" title="Offline: studying still works locally; AI features need a connection">
                <span className="api-dot" aria-hidden="true" />
                <span className="api-text">Offline: studying still works locally; AI features need a connection</span>
              </p>
            )}
            {!phoneBar && <FocusTimerControls state={focus} />}
            {!phoneBar && <div className="rail-foot-row">
            <button
              type="button"
              className={`nav-item nav-item-foot${view === 'settings' ? ' is-active' : ''}`}
              aria-current={view === 'settings' ? 'page' : undefined}
              aria-label={iconRail ? 'Settings' : undefined}
              data-tip={iconRail ? 'Settings' : undefined}
              onClick={() => openSettings('general')}
            >
              <NavIcon name="settings" />
              <span className="nav-label">Settings</span>
            </button>
            <button
              type="button"
              className="theme-toggle"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              data-tip={iconRail ? (theme === 'dark' ? 'Light theme' : 'Dark theme') : undefined}
            >
              <NavIcon name={theme === 'dark' ? 'sun' : 'moon'} />
            </button>
            </div>}
          </div>
        </aside>
  );
}

/** The breadcrumb row above the page, with the button that reopens a closed rail. */
export function CrumbRow({ crumbs, railOpen, openRailButtonRef, onOpenRail }: { crumbs: Crumb[]; railOpen: boolean; openRailButtonRef: RefObject<HTMLButtonElement | null>; onOpenRail: () => void }) {
  return (
          <div className="crumb-row">
            {!railOpen && (
              <button
                type="button"
                ref={openRailButtonRef}
                className="rail-toggle"
                onClick={onOpenRail}
                aria-label="Open sidebar"
                aria-controls="rail"
                aria-expanded="false"
                title="Open sidebar"
              >
                <span aria-hidden="true">»</span>
              </button>
            )}
            {crumbs.length > 0 && (
              <nav className="crumb" aria-label="Breadcrumb">
                <ol>
                  {crumbs.map((c, i) => (
                    <li key={`${i}-${c.label}`}>
                      {c.onClick ? (
                        <button type="button" className="crumb-link" onClick={c.onClick}>
                          {c.label}
                        </button>
                      ) : (
                        <span aria-current={i === crumbs.length - 1 ? 'page' : undefined}>{c.label}</span>
                      )}
                    </li>
                  ))}
                </ol>
              </nav>
            )}
          </div>
  );
}

interface StatusAlertsProps {
  saveProblem: SaveProblem | null;
  oversizeKind?: string | null;
  libraryReplaced?: boolean;
  retryFailed: boolean;
  retrying?: boolean;
  exportUnsavedBackup: () => void;
  retrySaving: () => void;
  onManageNotes: () => void;
  saveStatusRef: RefObject<HTMLDivElement | null>;
  error: string | null;
  errorOperation: 'generate' | 'grade' | 'upload' | null;
  retryFailedOperation: () => Promise<void>;
  onDismissError: () => void;
  busyActive: boolean;
  notice: string | null;
  showRestored: boolean;
  onDismissNotice: () => void;
}

/** Storage, error and notice alerts shown above the page, as App rendered them inline. */
export function StatusAlerts(props: StatusAlertsProps) {
  const { saveProblem, oversizeKind, libraryReplaced, retryFailed, retrying, exportUnsavedBackup, retrySaving, onManageNotes, saveStatusRef, error, errorOperation, retryFailedOperation, onDismissError, busyActive, notice, showRestored, onDismissNotice } = props;

  return (
    <>
          <div ref={saveStatusRef} className="save-status" tabIndex={-1}>
            {libraryReplaced && (
              <div className="alert alert-error" role="alert" aria-live="polite">
                <div>Your saved work was replaced in another tab (deleted or restored). Reload to continue.</div>
                <div className="alert-actions">
                  <button type="button" className="btn btn-paper" onClick={() => window.location.reload()}>
                    Reload
                  </button>
                </div>
              </div>
            )}
            {saveProblem && (
              <div className="alert alert-error" role="alert">
                <div>
                  <strong>Not saved:</strong>{' '}
                  {saveProblem === 'oversize'
                    ? `a large ${oversizeKind ?? 'item'} may not have saved before the page closed.`
                    : saveProblem === 'quota'
                      ? 'browser storage is full.'
                      : 'the browser blocked storage.'}
                  {retryFailed && <span> Still not saved.</span>}
                </div>
                <div className="alert-actions">
                  <button type="button" className="btn btn-paper" onClick={exportUnsavedBackup}>
                    Export backup
                  </button>
                  <button type="button" className="btn btn-outline" onClick={onManageNotes}>
                    Manage notes
                  </button>
                  <button type="button" className="btn btn-outline" onClick={retrySaving} disabled={retrying}>
                    {retrying ? "Saving…" : "Retry"}
                  </button>
                </div>
              </div>
            )}
          </div>

          {error && (
            <div className="alert alert-error" role="alert">
              <div>
                <strong>Something went wrong.</strong>
                <span> {error}</span>
              </div>
              <div className="alert-actions">
                {errorOperation !== 'upload' && (
                  <button
                    type="button"
                    className="btn btn-paper"
                    onClick={() => void retryFailedOperation()}
                    disabled={busyActive}
                  >
                    Try again
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={onDismissError}
                  aria-label="Dismiss error"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {notice && !error && (
            <p className="notice" role="status">
              <span>{notice}</span>
              {showRestored && notice.startsWith('Restored') && (
                <button type="button" className="notice-dismiss" onClick={onDismissNotice} aria-label="Dismiss restored message">
                  ×
                </button>
              )}
            </p>
          )}
    </>
  );
}
