import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { syncEngine, useKeyLock, useSession, useSyncing, useSyncStatus, type SyncState } from '../account';
import { forgetAllKeys } from '../ai/keyStore';
import { flushClientStorage } from '../clientStorage';
import { useDismiss } from '../useDismiss';
import { GOOGLE_BUTTON } from './googleButton';
import '../styles/sign-in.css';

/** What the panel says about sync. */
const SYNC_TEXT: Readonly<Record<SyncState, string>> = {
  off: 'Sync is off on this device.',
  syncing: 'Syncing…',
  synced: 'Synced',
  offline: 'Offline. Changes sync when you’re back.',
  retrying: 'Couldn’t sync. Trying again soon.',
  full: 'Your account is full. New changes stay on this device.',
  gone: 'The account’s copy was deleted, so sync stopped here.',
  other: 'The notes on this device are from another account.',
  update: 'Reload the page to keep syncing.',
  unreadable: 'Something saved here can’t be read, so sync stopped.',
  unsupported: 'This browser can’t sync. Your notes stay here.'
};
/** The account has, or can still get, everything here. */
const CAN_CLEAR: readonly SyncState[] = ['syncing', 'synced', 'offline', 'retrying'];
/** Nothing syncs until the learner does something. */
const STUCK: readonly SyncState[] = ['full', 'gone', 'other', 'update', 'unreadable'];

function AccountSync() {
  const { state, tooBig } = useSyncStatus();
  const [problem, setProblem] = useState('');
  const show = () =>
    void syncEngine().then(async (engine) => {
      const lost = await engine.showThisAccount();
      if (lost) setProblem('Some of them were never synced. Sign in to that account first, or add them to this one.');
      else window.location.reload();
    });
  return (
    <>
      <p role="status">
        {SYNC_TEXT[state]}
        {state === 'synced' && tooBig > 0 && `, except ${tooBig} ${tooBig === 1 ? 'item that is' : 'items that are'} too big`}
      </p>
      {problem && <p className="field-error">{problem}</p>}
      {(state === 'off' || state === 'gone') && (
        <button type="button" className="sign-in-row" onClick={() => void syncEngine().then((engine) => engine.turnOn())}>
          Turn on sync
        </button>
      )}
      {state === 'update' && (
        <button type="button" className="sign-in-row" onClick={() => window.location.reload()}>
          Reload
        </button>
      )}
      {state === 'other' && (
        <>
          <button type="button" className="sign-in-row" onClick={show}>
            Show this account’s notes
          </button>
          <button type="button" className="sign-in-row" onClick={() => void syncEngine().then((engine) => engine.addToThisAccount())}>
            Add them to this account
          </button>
        </>
      )}
    </>
  );
}

/** For a borrowed computer: nothing is cleared until the account has all of it. */
function ClearAndSignOut() {
  const [step, setStep] = useState<'closed' | 'ask' | 'busy' | 'late'>('closed');
  const clear = async () => {
    setStep('busy');
    try {
      const engine = await syncEngine();
      if (await engine.leftToSync()) return setStep('late');
      const { deleteAllData } = await import('../backup');
      engine.follow(null);
      await deleteAllData(undefined, true);
      await flushClientStorage();
      await forgetAllKeys();
      const form = Object.assign(document.createElement('form'), { action: '/api/auth/logout', method: 'post' });
      document.body.append(form);
      form.submit();
    } catch {
      setStep('late');
    }
  };
  if (step === 'closed') {
    return (
      <button type="button" className="sign-in-row" onClick={() => setStep('ask')}>
        Sign out and clear this device
      </button>
    );
  }
  return (
    <div className="sign-in-clear">
      <p role="status">
        {step === 'late'
          ? 'Not everything has synced yet, so nothing was cleared. Try again in a moment.'
          : 'Your notes stay in your account. Chats, settings and AI keys on this device will be deleted.'}
      </p>
      <button type="button" className="sign-in-row is-danger" disabled={step === 'busy'} onClick={() => void clear()}>
        {step === 'busy' ? 'Clearing…' : 'Clear and sign out'}
      </button>
    </div>
  );
}

/** Sign in, at the end of the top bar or above Home on a phone: a block that opens a small panel. Signed in, it is the account's initial. */
export default function GoogleSignIn() {
  const session = useSession();
  const sync = useSyncStatus();
  const syncing = useSyncing();
  const locked = useKeyLock().state === 'locked';
  const [notice] = useState(() => new URLSearchParams(window.location.search).get('google-sign-in'));
  // Back from Google without an account: open on the reason and the button to try again.
  const [open, setOpen] = useState(notice === 'failed' || notice === 'cancelled');
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  useDismiss(open, wrap, setOpen, trigger);

  useEffect(() => {
    const attemptUrl = new URL(window.location.href);
    if (!attemptUrl.searchParams.has('google-sign-in')) return;
    attemptUrl.searchParams.delete('google-sign-in');
    window.history.replaceState(window.history.state, '', attemptUrl.href);
  }, []);

  // Have Google's button ready, so the panel never opens with a gap in it.
  const signedOut = typeof session === 'object' && !session.signedIn;
  useEffect(() => {
    if (signedOut) new Image().src = GOOGLE_BUTTON;
  }, [signedOut]);

  // Offline, or a site without the service: nothing to press.
  if (session === 'unavailable') return null;
  const account = session !== 'loading' && session.signedIn ? session : null;
  const stuck = Boolean(account?.account) && STUCK.includes(sync.state);
  const name = stuck ? 'Account, sync needs you' : 'Account';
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
      className={`sign-in${account ? ' is-in' : ''}${stuck ? ' is-stuck' : ''}${session === 'loading' ? ' is-loading' : ''}`}
      onKeyDown={onKeyDown}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="sign-in-open"
        aria-label={account ? name : undefined}
        title={account ? name : undefined}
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
              {account.account && <AccountSync />}
              {account.account && syncing && (
                <button type="button" className="sign-in-row" onClick={() => { setOpen(false); window.location.hash = locked ? '#/settings/ai' : '#/settings/data'; }}>
                  {locked ? 'Unlock your AI keys' : 'Passkey and code'}
                </button>
              )}
              <form action="/api/auth/logout" method="post">
                <button className="sign-in-row" type="submit">Sign out</button>
              </form>
              {account.account && CAN_CLEAR.includes(sync.state) && <ClearAndSignOut />}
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
              <p>Notes and AI keys saved on this device sync to your account.</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
