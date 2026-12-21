import { Component, type ReactNode } from 'react';

/** Browser wording for a script chunk that didn't download (Chrome, Firefox, Safari). */
const LOAD_FAILED = /dynamically imported module|importing a module script failed|failed to fetch|unable to preload|error loading dynamically/i;

const RELOAD_KEY = 'blanklearn:chunk-reload-at';

/**
 * Guards the lazy-loaded screens. After a deploy, a tab left open in an older
 * version can fail to import a screen chunk the new service worker has pruned
 * ("Failed to fetch dynamically imported module"): without a boundary that
 * unmounts the whole app. A chunk failure reloads once (the fresh shell names
 * the new chunks, guarded against loops for 30s); other errors just show the fallback.
 * A new `resetKey` (the page being shown) clears the failure, so one broken
 * page does not keep every other page behind the fallback until a reload.
 */
export default class ChunkBoundary extends Component<
  { children: ReactNode; reload?: () => void; compact?: boolean; resetKey?: string },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidUpdate(prev: Readonly<{ resetKey?: string }>) {
    if (this.state.failed && prev.resetKey !== this.props.resetKey) this.setState({ failed: false });
  }

  private reloadPage = () => {
    (this.props.reload ?? (() => window.location.reload()))();
  };

  componentDidCatch(error: unknown) {
    if (!LOAD_FAILED.test(String(error))) return;
    let last = 0;
    try {
      last = Number(sessionStorage.getItem(RELOAD_KEY)) || 0;
      if (Date.now() - last < 30_000) return;
      sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
    } catch {
      // No storage to guard with: reload anyway, once per failure.
    }
    this.reloadPage();
  }

  render() {
    if (!this.state.failed) return this.props.children;
    if (this.props.compact) return null;
    return (
      <section className="card sheet">
        <h2 className="page-title">This page could not be loaded</h2>
        <p className="meta">Reload to load the current version. Your saved work stays in this browser.</p>
        <div className="btn-row">
          <button type="button" className="btn btn-primary" onClick={this.reloadPage}>
            Reload page
          </button>
        </div>
      </section>
    );
  }
}
