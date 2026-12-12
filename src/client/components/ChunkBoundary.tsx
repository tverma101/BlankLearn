import { Component, type ReactNode } from 'react';

/** Browser wording for a script chunk that didn't download (Chrome, Firefox, Safari). */
const LOAD_FAILED = /dynamically imported module|importing a module script failed|failed to fetch|unable to preload|error loading dynamically/i;

const RELOAD_KEY = 'blanklearn:chunk-reload-at';
/** A reload that still fails this soon after shouldn't loop: show the fallback instead. */
const RELOAD_GUARD_MS = 30_000;

/**
 * Guards the lazy-loaded screens. After a deploy, a tab left open in an older
 * version can fail to import a screen chunk the new service worker has pruned
 * ("Failed to fetch dynamically imported module"): without a boundary that
 * unmounts the whole app. A chunk failure reloads once (the fresh shell names
 * the new chunks); anything else shows the fallback without reloading.
 */
export default class ChunkBoundary extends Component<
  { children: ReactNode; reload?: () => void; compact?: boolean },
  { failed: boolean }
> {
  state = { failed: false };

  private guardTimer: number | undefined;

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidMount() {
    // A healthy page that stays up clears the reload guard, so a later deploy
    // can reload again; a page that fails at once keeps it and stops looping.
    this.guardTimer = window.setTimeout(() => {
      try {
        sessionStorage.removeItem(RELOAD_KEY);
      } catch {
        // Storage unavailable: the guard simply never reloads twice in a row today.
      }
    }, 10_000);
  }

  componentWillUnmount() {
    window.clearTimeout(this.guardTimer);
  }

  componentDidCatch(error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    if (!LOAD_FAILED.test(message)) return;
    const reload = this.props.reload ?? (() => window.location.reload());
    try {
      const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0);
      if (Number.isFinite(last) && Date.now() - last < RELOAD_GUARD_MS) return;
      sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
    } catch {
      // No storage to guard with: fall through and reload once.
    }
    reload();
  }

  render() {
    if (!this.state.failed) return this.props.children;
    if (this.props.compact) return null;
    const reload = this.props.reload ?? (() => window.location.reload());
    return (
      <section className="card sheet" aria-label="Page could not be loaded">
        <h2 className="page-title">This page could not be loaded</h2>
        <p className="meta">
          The app was updated since this tab was opened, and part of it is no longer available here. Reloading fetches the
          current version; your work is saved in this browser and stays.
        </p>
        <div className="btn-row">
          <button type="button" className="btn btn-primary" onClick={reload}>
            Reload page
          </button>
        </div>
      </section>
    );
  }
}
