import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react';
import type { GenerationInput } from '../../core/types';
import { MOD_KEY, type Theme, type View } from '../appShared';
import { childFolders, effectiveParentOf, type Folder } from '../folders';
import type { Note } from '../notes';
import type { Quiz } from '../quizzes';
import type { SettingsSection } from '../route';
import type { RecentQuiz } from '../recent';
import type { SaveProblem } from '../saveHealth';
import { requestChat, useChatIndex } from '../ai/chatIndex';
import FocusTimer from './FocusTimer';
import NavIcon, { type IconName } from './NavIcon';
import NewMenu from './NewMenu';

/** One breadcrumb entry: a label and, unless it is the current page, where it leads. */
export type Crumb = { label: string; onClick?: () => void };

export interface SidebarProps {
  railOpen: boolean;
  setRailOpen: (open: boolean) => void;
  closeRailButtonRef: RefObject<HTMLButtonElement | null>;
  view: View;
  homeActive: boolean;
  iconRail: boolean;
  /** Phone width (640px and under): the rail nav is the bottom bar, with five tabs and AI/More sheets. */
  phoneBar?: boolean;
  folders: readonly Folder[];
  itemId: string | null;
  recent: readonly RecentQuiz[];
  totalDue: number;
  reviewOpen: boolean;
  generationInput: GenerationInput | null;
  quizTitle: string;
  showSet: boolean;
  blanksLength: number;
  answeredCount: number;
  apiOnline: boolean | null;
  theme: Theme;
  toggleTheme: () => void;
  newNote: (folderId?: string | null) => void;
  /** Start a blank presentation; absent where the screen does not offer it. */
  newDeck?: (folderId?: string | null) => void;
  newSet: () => void;
  openCreate: (from?: { setId?: string | null; noteId?: string; folderId?: string | null }) => void;
  newFolder: (name: string, parentId?: string | null) => void;
  notes: readonly Note[];
  quizzes: readonly Quiz[];
  openSettings: (section: SettingsSection) => void;
  setPaletteOpen: (open: boolean) => void;
  goTo: (view: View, id?: string | null) => void;
  openReview: () => void;
  openFolder: (id: string) => void;
  openMode: (mode: import('./StudySet').Mode) => void;
}

/** The rail: brand, navigation and the open set's place in it, as App rendered it inline. */
export default function Sidebar(props: SidebarProps) {
  const { railOpen, setRailOpen, closeRailButtonRef, view, homeActive, iconRail, phoneBar = false, folders, itemId, recent, totalDue, reviewOpen, generationInput, quizTitle, showSet, blanksLength, answeredCount, apiOnline, theme, toggleTheme, newNote, newDeck, newSet, openCreate, newFolder, notes, quizzes, openSettings, setPaletteOpen, goTo, openReview, openFolder, openMode } = props;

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
  const [sheet, setSheet] = useState<'ai' | 'more' | null>(null);
  const aiTabRef = useRef<HTMLButtonElement>(null);
  const moreTabRef = useRef<HTMLButtonElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const closeSheet = (refocus = true) => {
    const trigger = sheet === 'ai' ? aiTabRef.current : moreTabRef.current;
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
      onClick={onClick}
    >
      <NavIcon name={icon} />
      <span className="nav-label">{label}</span>
      {extra}
    </button>
  );

  return (
        <aside className="rail" id="rail" aria-label="Navigation" hidden={!railOpen} onMouseOver={tippy} onMouseLeave={hideTip} onFocus={tippy} onBlur={hideTip} onScroll={hideTip}>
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
            <NewMenu onNote={() => newNote(view === 'folder' ? itemId : null)} onSet={newSet} onAi={() => openCreate({ folderId: view === 'folder' ? itemId : null })} onFolder={(name) => newFolder(name, view === 'folder' ? itemId : null)} onPresentation={newDeck ? () => newDeck(view === 'folder' ? itemId : null) : undefined} />
            <button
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
            </button>
          </div>

          <nav className="rail-nav" aria-label="Main">
            {navButton('home', 'home', 'Home', 'Home', null, homeActive)}
            {navButton(
              'library',
              'library',
              'Library',
              'Library',
              recent.length + notes.length + quizzes.length > 0 && <span className="meta nav-count">{recent.length + notes.length + quizzes.length}</span>,
              view === 'library' || view === 'note' || view === 'quiz' || (view === 'folder' && (iconRail || effectiveParentOf(folders, itemId) !== null))
            )}
            {!iconRail &&
              !phoneBar &&
              childFolders(folders, null).map((f) => (
                <button key={f.id} type="button" className={`nav-item nav-folder c-${f.color}${view === 'folder' && itemId === f.id ? ' is-active' : ''}`} onClick={() => openFolder(f.id)} aria-current={view === 'folder' && itemId === f.id ? 'page' : undefined}>
                  <span className="nav-folder-dot" aria-hidden="true" />
                  <span className="nav-label">{f.name}</span>
                </button>
              ))}
            {!phoneBar && navButton('ask', 'ask', 'Ask AI', 'Ask AI')}
            {!phoneBar && navButton('create', 'create', 'Make with AI', 'Make with AI', null, view === 'create', () => openCreate())}
            {navButton(
              'review',
              'review',
              'Review',
              totalDue > 0 ? `Review (${totalDue} due)` : 'Review',
              totalDue > 0 && (
                <span className="meta nav-due">
                  {totalDue}
                  <span className="nav-due-word"> due</span>
                </span>
              ),
              reviewOpen,
              openReview
            )}
            {phoneBar && (
              <button
                ref={aiTabRef}
                type="button"
                className={`nav-item phone-tab${view === 'ask' || view === 'create' ? ' is-active' : ''}`}
                aria-haspopup="dialog"
                aria-expanded={sheet === 'ai'}
                aria-controls={sheet === 'ai' ? 'phone-sheet' : undefined}
                onClick={() => setSheet(sheet === 'ai' ? null : 'ai')}
              >
                <NavIcon name="create" />
                <span className="nav-label">AI</span>
              </button>
            )}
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
                <span className="nav-label">More</span>
              </button>
            )}
            {!phoneBar && navButton('dashboard', 'dashboard', 'Progress', 'Progress')}
            {!phoneBar && generationInput && (
              <>
                <p className="rail-label" aria-hidden="true">
                  Studying
                </p>
                <button
                  type="button"
                  className={`nav-item nav-item-set${showSet ? ' is-active' : ''}`}
                  aria-current={showSet ? 'page' : undefined}
                  aria-label={iconRail ? quizTitle : undefined}
                  data-tip={iconRail ? quizTitle : undefined}
                  // Already in the set: back to its home. Elsewhere: back where the learner was in it.
                  onClick={() => (showSet ? openMode('overview') : goTo('set'))}
                >
                  <NavIcon name="set" />
                  <span className="nav-label nav-item-title">{quizTitle}</span>
                  {blanksLength > 0 && (
                    <span className="meta nav-count">
                      {answeredCount}/{blanksLength}
                    </span>
                  )}
                </button>
              </>
            )}
            {!iconRail && !phoneBar && chatIndex.chats.length > 0 && (
              <>
                <p className="rail-label" id="rail-chats-label">
                  Chats
                </p>
                <ul className="rail-chats" aria-labelledby="rail-chats-label">
                  {chatIndex.chats.map((chat) => {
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
              </>
            )}
          </nav>

          {phoneBar && sheet && (
            <>
              <div className="phone-sheet-backdrop" aria-hidden="true" onClick={() => closeSheet()} />
              <div ref={sheetRef} id="phone-sheet" className="phone-sheet" role="dialog" aria-modal="true" aria-label={sheet === 'ai' ? 'AI' : 'More'} onKeyDown={sheetKeys}>
                {sheet === 'ai' ? (
                  <>
                    <button type="button" data-sheet-item className="phone-sheet-item" aria-current={view === 'create' ? 'page' : undefined} onClick={sheetItem(() => openCreate())}>
                      <NavIcon name="create" />
                      <span>Make with AI</span>
                    </button>
                    <button type="button" data-sheet-item className="phone-sheet-item" aria-current={view === 'ask' ? 'page' : undefined} onClick={sheetItem(() => goTo('ask'))}>
                      <NavIcon name="ask" />
                      <span>Ask AI</span>
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" data-sheet-item className="phone-sheet-item" aria-current={view === 'dashboard' ? 'page' : undefined} onClick={sheetItem(() => goTo('dashboard'))}>
                      <NavIcon name="dashboard" />
                      <span>Progress</span>
                    </button>
                    <button type="button" data-sheet-item className="phone-sheet-item" aria-current={view === 'settings' ? 'page' : undefined} onClick={sheetItem(() => openSettings('general'))}>
                      <NavIcon name="settings" />
                      <span>Settings</span>
                    </button>
                    <button type="button" data-sheet-item className="phone-sheet-item" onClick={sheetItem(() => setPaletteOpen(true))}>
                      <NavIcon name="search" />
                      <span>Go to…</span>
                    </button>
                  </>
                )}
                <button type="button" className="phone-sheet-close" aria-label="Close" onClick={() => closeSheet()}>
                  ×
                </button>
              </div>
            </>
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
            <FocusTimer />
            <div className="rail-foot-row">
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
            </div>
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
  retryFailed: boolean;
  exportUnsavedBackup: () => void;
  retrySaving: () => void;
  onManageLibrary: () => void;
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
  const { saveProblem, retryFailed, exportUnsavedBackup, retrySaving, onManageLibrary, saveStatusRef, error, errorOperation, retryFailedOperation, onDismissError, busyActive, notice, showRestored, onDismissNotice } = props;

  return (
    <>
          <div ref={saveStatusRef} className="save-status" tabIndex={-1}>
            {saveProblem && (
              <div className="alert alert-error" role="alert">
                <div>
                  <strong>Not saved:</strong>{' '}
                  {saveProblem === 'quota' ? 'browser storage is full.' : 'the browser blocked storage.'}
                  {retryFailed && <span> Still not saved.</span>}
                </div>
                <div className="alert-actions">
                  <button type="button" className="btn btn-paper" onClick={exportUnsavedBackup}>
                    Export backup
                  </button>
                  <button type="button" className="btn btn-outline" onClick={onManageLibrary}>
                    Manage Library
                  </button>
                  <button type="button" className="btn btn-outline" onClick={retrySaving}>
                    Retry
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
