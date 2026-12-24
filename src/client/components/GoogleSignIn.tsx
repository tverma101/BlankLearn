import { useEffect, useState } from 'react';

type Session = { signedIn: false } | { signedIn: true; email: string | null };

export default function GoogleSignIn() {
  const [session, setSession] = useState<Session | 'loading' | 'unavailable'>('loading');
  const [notice] = useState(() => new URLSearchParams(window.location.search).get('google-sign-in'));

  useEffect(() => {
    const attemptUrl = new URL(window.location.href);
    if (attemptUrl.searchParams.has('google-sign-in')) {
      attemptUrl.searchParams.delete('google-sign-in');
      window.history.replaceState(window.history.state, '', attemptUrl.href);
    }

    let controller: AbortController | undefined;
    // Rechecks keep the current row: swapping it out would take a button away mid-click.
    const checkSession = async () => {
      controller?.abort();
      const next = new AbortController();
      controller = next;
      try {
        const response = await fetch('/api/auth/session', { signal: next.signal, cache: 'no-store' });
        if (!response.ok) throw new Error('Session unavailable');
        const body: Session = await response.json();
        if (typeof body.signedIn !== 'boolean') throw new Error('Invalid session response');
        if (!next.signal.aborted) setSession(body);
      } catch {
        if (!next.signal.aborted) setSession((shown) => (shown === 'loading' ? 'unavailable' : shown));
      }
    };
    const revalidate = () => { void checkSession(); };
    const onVisibility = () => { if (document.visibilityState === 'visible') revalidate(); };
    revalidate();
    window.addEventListener('focus', revalidate);
    window.addEventListener('pageshow', revalidate);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      controller?.abort();
      window.removeEventListener('focus', revalidate);
      window.removeEventListener('pageshow', revalidate);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  if (session === 'loading') return <span className="meta" role="status">Checking sign-in…</span>;
  if (session === 'unavailable') return <span className="meta" role="status">Google sign-in is unavailable.</span>;
  if (session.signedIn) {
    return (
      <>
        <span className="meta">{session.email ? `Signed in as ${session.email}` : 'Signed in with Google'}</span>
        <form action="/api/auth/logout" method="post">
          <button className="btn btn-link" type="submit">Sign out</button>
        </form>
      </>
    );
  }
  return (
    <>
      {notice === 'failed' && <span className="field-error" role="status">Google sign-in failed. Try again.</span>}
      {notice === 'cancelled' && <span className="meta" role="status">Google sign-in cancelled.</span>}
      <form action="/api/auth/google" method="post">
        <button className="google-sign-in-button" type="submit">
          <img src={`${import.meta.env.BASE_URL}icons/sign-in-with-google.png`} width="180" height="40" alt="Sign in with Google" />
        </button>
      </form>
    </>
  );
}
