import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { MOD_KEY, type Theme } from '../appShared';
import { useSlidingBlock } from '../motion';
import { FocusTimerControls, type FocusTimerState } from './FocusTimer';
import Logo from './Logo';
import NavIcon from './NavIcon';

type Props = {
  /** The five places: Home as the logo, then the named ones. */
  tabs: ReactNode;
  /** Which of them you are in: the block behind it slides over when this changes. */
  place: string;
  homeActive: boolean;
  onHome: () => void;
  settingsActive: boolean;
  onSettings: () => void;
  onSearch: () => void;
  searchOpen: boolean;
  offline: boolean;
  theme: Theme;
  toggleTheme: () => void;
  focus: FocusTimerState;
};

/** The bar across the top on anything wider than a phone: logo (Home), the named places, Search, and a gear for the rest. */
export default function TopBar({ tabs, place, homeActive, onHome, settingsActive, onSettings, onSearch, searchOpen, offline, theme, toggleTheme, focus }: Props) {
  const gear = useRef<HTMLButtonElement>(null);
  const bar = useSlidingBlock<HTMLElement>('nav', place);
  // Stop, Skip and Done take themselves away; focus goes to the gear, where the timer starts again.
  const barFocus = {
    ...focus,
    stop: () => {
      focus.stop();
      gear.current?.focus();
    }
  };
  return (
    <header className="topbar" ref={bar}>
      <h1 className="sr-only">BlankLearn</h1>
      <nav className="topbar-tabs" aria-label="Main">
        <button type="button" className={`topbar-logo${homeActive ? ' is-active' : ''}`} aria-label="Home" title="Home" aria-current={homeActive ? 'page' : undefined} onClick={onHome}>
          <Logo />
        </button>
        {tabs}
      </nav>
      <div className="topbar-end">
        {offline && (
          <p className="api-status is-offline" role="status" title="Studying still works; AI features need a connection">
            <span className="api-dot" aria-hidden="true" />
            Offline<span className="sr-only">: studying still works locally; AI features need a connection</span>
          </p>
        )}
        {/* The timer takes room only once it is started, from the gear. */}
        {focus.timer && <FocusTimerControls state={barFocus} />}
        <button type="button" className="topbar-search" aria-haspopup="dialog" aria-expanded={searchOpen} onClick={onSearch}>
          <NavIcon name="search" />
          <span className="topbar-search-word">Search</span>
          <kbd aria-hidden="true">{MOD_KEY}K</kbd>
        </button>
        <GearMenu button={gear} active={settingsActive} onSettings={onSettings} theme={theme} toggleTheme={toggleTheme} focus={focus} />
      </div>
    </header>
  );
}

function GearMenu({ button, active, onSettings, theme, toggleTheme, focus }: { button: RefObject<HTMLButtonElement | null>; active: boolean; onSettings: () => void; theme: Theme; toggleTheme: () => void; focus: FocusTimerState }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const items = () => [...(wrap.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];

  useEffect(() => {
    if (!open) return;
    items()[0]?.focus();
    const outside = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false);
    };
    // The app's own shortcuts open Search and Ask AI over the menu. Close it first, so focus comes back to the gear.
    const shortcut = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && ['k', 'j', '.'].includes(event.key.toLowerCase())) close();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', shortcut);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', shortcut);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (!open) return;
    if (event.key === 'Escape') {
      // The page has its own Escape; this one only closes the menu.
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'Tab') setOpen(false);
    else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const list = items();
      const now = list.indexOf(document.activeElement as HTMLElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? list.length - 1 : (now + (event.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
      list[next]?.focus();
    }
  };

  return (
    <div ref={wrap} className="topbar-menu-wrap" onKeyDown={onKeyDown}>
      <button
        ref={button}
        type="button"
        className={`topbar-gear${active ? ' is-active' : ''}`}
        aria-label="Settings menu"
        title="Settings"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? 'topbar-menu' : undefined}
        aria-current={active ? 'page' : undefined}
        onClick={() => setOpen(!open)}
      >
        <NavIcon name="settings" />
      </button>
      {open && (
        <div id="topbar-menu" className="topbar-menu" role="menu" aria-label="Settings menu">
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            onClick={() => {
              close();
              onSettings();
            }}
          >
            <NavIcon name="settings" />
            Settings
          </button>
          {/* Stays open, so a theme can be tried and put back. */}
          <button type="button" role="menuitem" tabIndex={-1} onClick={toggleTheme}>
            <NavIcon name={theme === 'dark' ? 'sun' : 'moon'} />
            {theme === 'dark' ? 'Light theme' : 'Dark theme'}
          </button>
          {focus.visible && !focus.timer && (
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() => {
                close();
                focus.start('focus');
              }}
            >
              <NavIcon name="timer" />
              Start focus timer <span className="topbar-menu-hint">{focus.focusMinutes}m</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
