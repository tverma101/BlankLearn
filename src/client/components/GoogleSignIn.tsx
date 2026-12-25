import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useDismiss } from '../useDismiss';
import '../styles/sign-in.css';

type Session = { signedIn: false } | { signedIn: true; email: string | null };

// The bar goes away in a study mode and comes back after it: start from what it last showed.
let lastSession: Session | null = null;

const GOOGLE_BUTTON = `${import.meta.env.BASE_URL}icons/sign-in-with-google.png`;

/** Sign in, at the end of the top bar or above Home on a phone: a block that opens a small panel. Signed in, it is the account's initial. */
export default function GoogleSignIn() {
  const [session, setSession] = useState<Session | 'loading' | 'unavailable'>(lastSession ?? 'loading');
  const [notice] = useState(() => new URLSearchParams(window.location.search).get('google-sign-in'));
  // Back from Google without an account: open on the reason and the button to try again.
  const [open, setOpen] = useState(notice === 'failed' || notice === 'cancelled');
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  useDismiss(open, wrap, setOpen, trigger);

  useEffect(() => {
    const attemptUrl = new URL(window.location.href);
    if (attemptUrl.searchParams.has('google-sign-in')) {
      attemptUrl.searchParams.delete('google-sign-in');
      window.history.replaceState(window.history.state, '', attemptUrl.href);
    }

    let controller: AbortController | undefined;
    // Rechecks keep what is shown: swapping it out would take a button away mid-click.
    const checkSession = async () => {
      controller?.abort();
      const next = new AbortController();
      controller = next;
      try {
        const response = await fetch('/api/auth/session', { signal: next.signal, cache: 'no-store' });
        if (!response.ok) throw new Error('Session unavailable');
        const body: Session = await response.json();
        if (typeof body.signedIn !== 'boolean') throw new Error('Invalid session response');
        if (next.signal.aborted) return;
        lastSession = body;
        setSession(body);
      } catch {
        if (!next.signal.aborted) setSession((shown) => (shown === 'loading' ? 'unavailable' : shown));
      }
    };
    const revalidate = () => { void checkSession(); };
    const onVisibility = () => { if (document.visibilityState === 'visible') revalidate(); };
    revalidate();
    window.addEventListener('focus', revalidate);
    window.addEventListener('pageshow', revalidate);
    // Opened offline there was no Sign in to show; back online there is.
    window.addEventListener('online', revalidate);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      controller?.abort();
      window.removeEventListener('focus', revalidate);
      window.removeEventListener('pageshow', revalidate);
      window.removeEventListener('online', revalidate);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  // Have Google's button ready, so the panel never opens with a gap in it.
  const signedOut = typeof session === 'object' && !session.signedIn;
  useEffect(() => {
    if (signedOut) new Image().src = GOOGLE_BUTTON;
  }, [signedOut]);

  // Offline, or a site without the service: nothing to press.
  if (session === 'unavailable') return null;
  const account = session !== 'loading' && session.signedIn ? session : null;
  const onKeyDown = (event: KeyboardEvent) => {
    if (!open || event.key !== 'Escape') return;
    // The page has its own Escape; this one only closes the panel.
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    trigger.current?.focus();
  };

  return (
    <div
      ref={wrap}
      className={`sign-in${account ? ' is-in' : ''}${session === 'loading' ? ' is-loading' : ''}`}
      onKeyDown={onKeyDown}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="sign-in-open"
        aria-label={account ? 'Account' : undefined}
        title={account ? 'Account' : undefined}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen(!open)}
      >
        {account ? (account.email?.[0] ?? 'G').toUpperCase() : 'Sign in'}
      </button>
      {open && session !== 'loading' && (
        <div id={panelId} className="sign-in-panel">
          {account ? (
            <>
              <p>{account.email ?? 'Signed in with Google'}</p>
              <form action="/api/auth/logout" method="post">
                <button className="sign-in-out" type="submit">Sign out</button>
              </form>
            </>
          ) : (
            <>
              {notice === 'failed' && <p className="field-error" role="status">Google sign-in failed. Try again.</p>}
              {notice === 'cancelled' && <p role="status">Google sign-in cancelled.</p>}
              <form action="/api/auth/google" method="post">
                <button className="google-sign-in-button" type="submit">
                  <img src={GOOGLE_BUTTON} width="180" height="40" alt="Sign in with Google" />
                </button>
              </form>
              <p>Notes stay on this device.</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
