import type { ReactNode, RefObject } from 'react';
import type { GenerationInput } from '../../core/types';
import { MOD_KEY, type Theme, type View } from '../appShared';
import { childFolders, type Folder } from '../folders';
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

interface SidebarProps {
  railOpen: boolean;
  setRailOpen: (open: boolean) => void;
  closeRailButtonRef: RefObject<HTMLButtonElement | null>;
  view: View;
  homeActive: boolean;
  iconRail: boolean;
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
  const { railOpen, setRailOpen, closeRailButtonRef, view, homeActive, iconRail, folders, itemId, recent, totalDue, reviewOpen, generationInput, quizTitle, showSet, blanksLength, answeredCount, apiOnline, theme, toggleTheme, newNote, newDeck, newSet, openCreate, newFolder, notes, quizzes, openSettings, setPaletteOpen, goTo, openReview, openFolder, openMode } = props;

  // Recent chats, as in most chat apps. The icon rail and phone bar have no room; Ask AI → History has them all.
  const chatIndex = useChatIndex(!iconRail);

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
      onClick={onClick}
      title={iconRail ? tip : undefined}
    >
      <NavIcon name={icon} />
      <span className="nav-label">{label}</span>
      {extra}
    </button>
  );

  return (
        <aside className="rail" id="rail" aria-label="Navigation" hidden={!railOpen}>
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
              title={`Go to (${MOD_KEY}K)`}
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
              view === 'library' || view === 'note' || view === 'quiz' || (view === 'folder' && (iconRail || folders.find((f) => f.id === itemId)?.parentId !== null))
            )}
            {!iconRail &&
              childFolders(folders, null).map((f) => (
                <button key={f.id} type="button" className={`nav-item nav-folder c-${f.color}${view === 'folder' && itemId === f.id ? ' is-active' : ''}`} onClick={() => openFolder(f.id)} aria-current={view === 'folder' && itemId === f.id ? 'page' : undefined}>
                  <span className="nav-folder-dot" aria-hidden="true" />
                  <span className="nav-label">{f.name}</span>
                </button>
              ))}
            {navButton('ask', 'ask', 'Ask AI', 'Ask AI')}
            {navButton('create', 'create', 'Make with AI', 'Make with AI', null, view === 'create', () => openCreate())}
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
            {navButton('dashboard', 'dashboard', 'Progress', 'Progress')}
            {generationInput && (
              <>
                <p className="rail-label" aria-hidden="true">
                  Studying
                </p>
                <button
                  type="button"
                  className={`nav-item nav-item-set${showSet ? ' is-active' : ''}`}
                  aria-current={showSet ? 'page' : undefined}
                  // Already in the set: back to its home. Elsewhere: back where the learner was in it.
                  onClick={() => (showSet ? openMode('overview') : goTo('set'))}
                  title={iconRail ? quizTitle : undefined}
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
            {!iconRail && chatIndex.chats.length > 0 && (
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
              onClick={() => openSettings('general')}
              title="Settings"
            >
              <NavIcon name="settings" />
              <span className="nav-label">Settings</span>
            </button>
            <button
              type="button"
              className="theme-toggle"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              title={theme === 'dark' ? 'Light theme' : 'Dark theme'}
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
