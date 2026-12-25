import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import type { Theme, View } from '../appShared';
import type { SettingsSection } from '../route';
import type { SaveProblem } from '../saveHealth';
import { FocusTimerControls, useFocusTimer } from './FocusTimer';
import type { FocusTimerSettings } from '../settings';
import Logo from './Logo';
import NavIcon, { type IconName } from './NavIcon';
import TopBar from './TopBar';
import '../styles/topbar.css';

/** One breadcrumb entry: a label and, unless it is the current page, where it leads. */
export type Crumb = { label: string; onClick?: () => void };

export interface AppNavProps {
  focusTimer?: FocusTimerSettings;
  view: View;
  homeActive: boolean;
  /** Phone width (640px and under): no top bar. Five tabs float at the bottom beside Search; the rest is in More. */
  phoneBar?: boolean;
  totalDue: number;
  reviewOpen: boolean;
  /** The open set's own page, part of Study. */
  showSet: boolean;
  /** A study mode or game fills the window: on a phone its bar holds a menu button in place of the tabs. */
  inMode?: boolean;
  /** Keep the study page out of the focus and accessibility trees behind its phone menu. */
  onPlayMenuChange?: (open: boolean) => void;
  /** A higher-priority Ask AI dock or command palette owns this screen. */
  playMenuBlocked?: boolean;
  apiOnline: boolean | null;
  theme: Theme;
  toggleTheme: () => void;
  openSettings: (section: SettingsSection) => void;
  paletteOpen?: boolean;
  setPaletteOpen: (open: boolean) => void;
  goTo: (view: View, id?: string | null) => void;
}

/** Getting around: a bar across the top, or on a phone tabs at the bottom. A study mode or game has the window to itself. */
export default function AppNav(props: AppNavProps) {
  const { view, homeActive, phoneBar = false, totalDue, reviewOpen, showSet, inMode = false, apiOnline, theme, toggleTheme, openSettings, paletteOpen = false, setPaletteOpen, goTo } = props;

  // One timer for both places it shows: the top bar, or on a phone the More sheet (and the More tab while it runs).
  const focus = useFocusTimer({ preferences: props.focusTimer });

  // The phone bar's AI and More sheets: five tabs, the other destinations one tap away.
  const [sheet, setSheet] = useState<'ai' | 'more' | 'menu' | null>(null);
  const aiTabRef = useRef<HTMLButtonElement>(null);
  const moreTabRef = useRef<HTMLButtonElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  // Ask AI on a phone has no tab bar: the bottom is the composer's, and a menu button at the top opens the rest.
  const chatMode = phoneBar && view === 'ask';
  const playMode = phoneBar && inMode;
  const playMenuBlocked = playMode && props.playMenuBlocked;
  // Global shortcuts can open the dock or palette even while the menu owns
  // focus. Give them the screen, and do not reopen a stale menu on dismissal.
  useLayoutEffect(() => {
    if (playMenuBlocked && sheet !== null) setSheet(null);
    props.onPlayMenuChange?.(playMode && sheet === 'menu' && !playMenuBlocked);
    return () => props.onPlayMenuChange?.(false);
  }, [playMode, playMenuBlocked, sheet, props.onPlayMenuChange]);
  const closeSheet = (refocus = true) => {
    const trigger = sheet === 'ai' ? aiTabRef.current : sheet === 'menu' ? menuButtonRef.current : moreTabRef.current;
    setSheet(null);
    if (refocus) {
      trigger?.focus();
      // A menu opened over round settings temporarily hid that panel. Resume
      // it once the main region is interactive again, rather than tabbing behind it.
      const panel = playMode ? document.querySelector<HTMLElement>('#document-panel .play-panel') : null;
      if (panel) requestAnimationFrame(() => {
        if (panel.isConnected && !panel.closest('[inert]') && document.activeElement === trigger) panel.focus({ preventScroll: true });
      });
    }
  };
  useEffect(() => {
    if (!phoneBar) setSheet(null);
  }, [phoneBar]);
  useEffect(() => {
    setSheet(null);
  }, [view, inMode]);
  useEffect(() => {
    if (!sheet) return;
    const run = () => sheetRef.current?.querySelector<HTMLElement>('[data-sheet-item]')?.focus();
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 0);
  }, [sheet]);
  useEffect(() => {
    if (!sheet) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Before the page's own Escape, which leaves the mode: focus may not have reached the sheet yet.
      event.preventDefault();
      closeSheet();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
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
  /** Close the phone sheet and open Search with focus on a control that stays connected. */
  const openSearchFromSheet = () => {
    closeSheet(false);
    menuButtonRef.current?.focus();
    setPaletteOpen(true);
  };

  const navButton = (
    target: View,
    icon: IconName,
    color: string,
    label: string,
    name: string,
    extra: ReactNode = null,
    active = view === target,
    onClick = () => goTo(target)
  ) => (
    <button
      type="button"
      className={`nav-item${active ? ' is-active' : ''}`}
      aria-current={active ? 'page' : undefined}
      aria-label={phoneBar ? name : undefined}
      onClick={phoneBar && sheet ? sheetItem(onClick) : onClick}
    >
      <span className={`nav-tile ${color}`}>
        <NavIcon name={icon} />
      </span>
      <span className="nav-label">{label}</span>
      {extra}
    </button>
  );

  const tabs = (
    <>
      {navButton(
        'study',
        'study',
        'c-violet',
        'Study',
        totalDue > 0 ? `Study (${totalDue} due)` : 'Study',
        totalDue > 0 && (
          <span className="meta nav-due">
            {totalDue}
            <span className="nav-due-word"> due</span>
          </span>
        ),
        // Study is one place: its page, the sets and quizzes, every mode and game, and the due review all light it.
        (['study', 'games', 'sets', 'quizzes', 'quiz'] as View[]).includes(view) || reviewOpen || showSet
      )}
      {navButton(
        'notes',
        'library',
        'c-cobalt',
        'Notes',
        'Notes',
        null,
        (['notes', 'presentations', 'note', 'deck', 'folder'] as View[]).includes(view)
      )}
      {!phoneBar && navButton('dashboard', 'dashboard', 'c-mint', 'Progress', 'Progress')}
      {navButton('ask', 'ask', 'c-sky', 'Ask AI', 'Ask AI', null, view === 'ask')}
    </>
  );

  if (!phoneBar) {
    // A study mode, game, quiz or Review fills the window without the bar, but a
    // running or finished focus timer keeps a row under the mode's header, so its end is seen and heard.
    if (inMode) return focus.timer && focus.visible ? <div className="mode-timer"><FocusTimerControls state={focus} /></div> : null;
    return (
      <TopBar
        tabs={tabs}
        place={homeActive ? 'home' : showSet ? 'set' : view}
        homeActive={homeActive}
        onHome={() => goTo('home')}
        settingsActive={view === 'settings'}
        onSettings={() => openSettings('general')}
        onSearch={() => setPaletteOpen(true)}
        searchOpen={paletteOpen}
        offline={apiOnline === false}
        theme={theme}
        toggleTheme={toggleTheme}
        focus={focus}
      />
    );
  }

  return (
        <aside className={`rail${chatMode ? ' is-phone-chat' : ''}${playMode ? ' is-phone-play' : ''}`} id="rail" aria-label="Navigation">
          <div className="rail-top">
            <div className="wordmark">
              <Logo />
              <h1 className="wordmark-name">
                <span>Blank</span>
                <span>Learn</span>
              </h1>
            </div>
          </div>

          <nav className="rail-nav" aria-label="Main">
            {navButton('home', 'home', 'c-lime', 'Home', 'Home', null, homeActive)}
            {tabs}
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
          </nav>

          {playMode && sheet && !playMenuBlocked && (
            <>
              <div className="phone-sheet-backdrop" aria-hidden="true" onClick={() => closeSheet()} />
              <div ref={sheetRef} id="phone-sheet" className="play-menu" role="dialog" aria-modal="true" aria-label="Menu" onKeyDown={sheetKeys}>
                {(
                  [
                    ['Home', 'home', 'c-lime', () => goTo('home')],
                    ['Study', 'study', 'c-violet', () => goTo('study')],
                    ['Notes', 'library', 'c-cobalt', () => goTo('notes')],
                    ['Progress', 'dashboard', 'c-mint', () => goTo('dashboard')],
                    ['Ask AI', 'ask', 'c-sky', () => goTo('ask')],
                    ['Search', 'search', null, openSearchFromSheet],
                    ['Settings', 'settings', null, () => openSettings('general')]
                  ] as ReadonlyArray<readonly [string, IconName, string | null, () => void]>
                ).map(([label, icon, color, run]) => (
                  <button key={label} type="button" data-sheet-item className={label === 'Study' ? 'is-on' : undefined} aria-current={label === 'Study' ? 'true' : undefined} onClick={sheetItem(run)}>
                    <span className={`play-menu-tile${color ? ` ${color}` : ' is-plain'}`}>
                      <NavIcon name={icon} />
                    </span>
                    {label}
                  </button>
                ))}
                <button type="button" data-sheet-item aria-label={theme === 'dark' ? 'Light theme' : 'Dark theme'} onClick={toggleTheme}>
                  <span className="play-menu-tile is-plain">
                    <NavIcon name={theme === 'dark' ? 'sun' : 'moon'} />
                  </span>
                  {theme === 'dark' ? 'Light' : 'Dark'}
                </button>
                {focus.timer && <FocusTimerControls state={focus} />}
              </div>
            </>
          )}
          {!playMode && sheet && (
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
                    <button type="button" data-sheet-item className="phone-sheet-item" aria-haspopup="dialog" onClick={openSearchFromSheet}>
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
          {!chatMode && !playMode && (
            <button type="button" className="phone-search" aria-label="Search" aria-haspopup="dialog" onClick={sheetItem(() => setPaletteOpen(true))}>
              <NavIcon name="search" />
              <span className="nav-label">Search</span>
            </button>
          )}
          {(chatMode || playMode) && (
            <button
              ref={menuButtonRef}
              type="button"
              className={playMode ? 'play-menu-btn' : 'phone-menu-btn'}
              aria-label={focus.visible && focus.left ? `Menu, focus timer ${focus.left}` : playMode && sheet ? 'Close menu' : 'Menu'}
              aria-haspopup="dialog"
              disabled={playMenuBlocked}
              aria-expanded={sheet === 'menu'}
              aria-controls={sheet === 'menu' ? 'phone-sheet' : undefined}
              onClick={() => sheet === 'menu' ? closeSheet() : setSheet('menu')}
            >
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true" focusable="false">
                <path d={playMode && sheet ? 'M6 6l12 12M18 6L6 18' : 'M4 7h16M4 12h16M4 17h16'} />
              </svg>
              {focus.visible && focus.left ? <span className="phone-menu-timer" aria-hidden="true" /> : null}
            </button>
          )}
          {/* The timer's own status speaks while the More sheet shows it; this one speaks the rest of the time. */}
            <p className="sr-only" role="status">
              {sheet === 'more' || sheet === 'menu' ? '' : focus.visible && focus.finished === 'focus' ? 'Focus done' : focus.visible && focus.finished === 'break' ? 'Break over' : ''}
            </p>

          <div className="rail-foot">
            {apiOnline === false && (
              <p className="api-status is-offline" role="status" title="Offline: studying still works locally; AI features need a connection">
                <span className="api-dot" aria-hidden="true" />
                <span className="api-text">Offline: studying still works locally; AI features need a connection</span>
              </p>
            )}
          </div>
        </aside>
  );
}

/** The breadcrumb row above the page. */
export function CrumbRow({ crumbs }: { crumbs: Crumb[] }) {
  return (
          <div className="crumb-row">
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
}

/** Storage, error and notice alerts shown above the page, as App rendered them inline. */
export function StatusAlerts(props: StatusAlertsProps) {
  const { saveProblem, oversizeKind, libraryReplaced, retryFailed, retrying, exportUnsavedBackup, retrySaving, onManageNotes, saveStatusRef, error, errorOperation, retryFailedOperation, onDismissError, busyActive, notice } = props;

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
            </p>
          )}
    </>
  );
}
