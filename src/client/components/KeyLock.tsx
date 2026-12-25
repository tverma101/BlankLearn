/**
 * Synced AI keys are locked with a code only the learner's own devices have
 * (sync/lock.ts). Here one device passes it on, and another takes it.
 */
import { useEffect, useId, useState, type FormEvent } from 'react';
import { keyLock, syncEngine, useKeyLock, useSession, useSyncing, useSyncStatus } from '../account';
import { showCode } from '../sync/lock';
import { followedUnlockLink, unlockLink } from '../unlockLink';
import { GOOGLE_BUTTON } from './googleButton';
import '../styles/key-lock.css';

const passkeys = () => typeof PublicKeyCredential !== 'undefined' && Boolean(navigator.credentials);

const GoogleForm = () => (
  <form action="/api/auth/google" method="post">
    <button className="google-sign-in-button" type="submit">
      <img src={GOOGLE_BUTTON} width="180" height="40" alt="Sign in with Google" />
    </button>
  </form>
);

/** Wherever an AI is set up, first thing: the account has keys this device can't open yet. */
export function LockedKeys() {
  const lock = useKeyLock();
  const session = useSession();
  const inputId = useId();
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [replacing, setReplacing] = useState(false);
  if (typeof session === 'object' && !session.signedIn && followedUnlockLink()) {
    return (
      <section className="key-lock c-violet" aria-label="Unlock your AI keys">
        <strong>Sign in to unlock your AI keys</strong>
        <GoogleForm />
      </section>
    );
  }
  if (lock.state !== 'locked') return null;
  const attempt = async (work: (engine: Awaited<ReturnType<typeof syncEngine>>) => Promise<boolean>, failed: string) => {
    setBusy(true);
    setProblem('');
    const done = await syncEngine().then(work).catch(() => false);
    setBusy(false);
    if (!done) setProblem(failed);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (code.trim()) void attempt((engine) => engine.openKeys(code), 'That isn’t the code for this account’s keys.');
  };
  return (
    <section className="key-lock c-violet" aria-label="Unlock your AI keys">
      <strong>Unlock your AI keys</strong>
      <p>On a device that has them, open Settings, Your data, and press Show code. Scan it, or type it here.</p>
      <form onSubmit={submit}>
        <label className="sr-only" htmlFor={inputId}>Code</label>
        <input id={inputId} className="text-input" value={code} placeholder="ABCDE-12345-…" autoComplete="off" autoCapitalize="characters" spellCheck={false} onChange={(event) => setCode(event.target.value)} />
        <button type="submit" className="btn btn-primary" disabled={busy}>Unlock</button>
        {lock.passkeys.length > 0 && passkeys() && (
          <button type="button" className="btn btn-link" disabled={busy} onClick={() => void attempt((engine) => engine.openKeysWithPasskey(), 'The passkey didn’t work here. Use the code.')}>
            Use passkey
          </button>
        )}
      </form>
      {problem && <p role="alert">{problem}</p>}
      {replacing ? (
        <p>
          The account’s copy of your keys is replaced with the keys on this device.{' '}
          <button type="button" className="btn btn-link" disabled={busy} onClick={() => void attempt((engine) => engine.replaceKeys(), 'Couldn’t do that now. Try again when you’re online.')}>Replace them</button>{' '}
          <button type="button" className="btn btn-link" autoFocus onClick={() => setReplacing(false)}>Cancel</button>
        </p>
      ) : (
        <button type="button" className="btn btn-link" onClick={() => setReplacing(true)}>I don’t have that device any more</button>
      )}
    </section>
  );
}

function QrCode({ text }: { text: string }) {
  const [squares, setSquares] = useState<boolean[][] | null>(null);
  useEffect(() => {
    let gone = false;
    void import('uqr').then(({ encode }) => !gone && setSquares(encode(text, { border: 3 }).data));
    return () => { gone = true; };
  }, [text]);
  const size = squares?.length ?? 1;
  return (
    <svg className="key-qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label="Code to scan" shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#fff" />
      <path fill="#000" d={(squares ?? []).flatMap((row, y) => row.flatMap((on, x) => (on ? [`M${x} ${y}h1v1h-1z`] : []))).join('')} />
    </svg>
  );
}

/** Settings → Your data, under the sync switch: how another device gets to open the synced keys. There before any key is, and signed out or with sync off, so it can be found. */
export function ShareKeys() {
  const { state } = useKeyLock();
  const session = useSession();
  const syncing = useSyncing();
  const sync = useSyncStatus().state;
  const synced = sync === 'synced';
  const [code, setCode] = useState<string | null>(null);
  const [passkey, setPasskey] = useState<'' | 'busy' | 'added' | 'failed'>('');
  // Offline, or a site that can't sync: nothing to offer.
  if (typeof session !== 'object' || (session.signedIn && !session.account)) return null;
  if (!session.signedIn || !syncing) {
    return (
      <div className="settings-row key-share">
        <div className="settings-text">
          <span className="settings-label">Passkey and code</span>
          <p className="settings-hint" role="status">
            {!session.signedIn
              ? 'They unlock your AI keys on your other devices. Sign in first.'
              : sync === 'other'
                ? 'The notes on this device are from another account. Open your account button to choose what to do with them.'
                : sync === 'unsupported'
                  ? 'This browser can’t sync, so they don’t work here.'
                  : 'They unlock your AI keys on your other devices. Sync is off on this device, so turn it on first.'}
          </p>
        </div>
        <div className="settings-control">
          {!session.signedIn && <GoogleForm />}
          {session.signedIn && (sync === 'off' || sync === 'gone') && (
            <button type="button" className="btn btn-link" onClick={() => void syncEngine().then((engine) => engine.turnOn())}>Turn on sync</button>
          )}
        </div>
      </div>
    );
  }
  const show = async () => setCode(code ? null : await syncEngine().then((engine) => engine.keyCode()).catch(() => null));
  const add = async () => {
    setPasskey('busy');
    setPasskey((await syncEngine().then((engine) => engine.addKeyPasskey()).catch(() => false)) ? 'added' : 'failed');
  };
  return (
    <div className="settings-row key-share">
      <div className="settings-text">
        <span className="settings-label">Passkey and code</span>
        <p className="settings-hint" role="status">
          {passkey === 'added'
            ? 'Passkey added. Your other devices can use it to unlock your keys.'
            : passkey === 'failed'
              ? `No passkey was added. This browser may not support it${state === 'none' ? '' : '; the code always works'}.`
              : state === 'locked'
                ? 'Your AI keys are still locked on this device.'
                : state === 'none' && synced
                  ? passkeys()
                    ? 'Set one up now, and it unlocks the AI keys you save later on your other devices.'
                    : 'They unlock your AI keys on your other devices. Save an AI key first.'
                  : 'Either one unlocks your AI keys on another device. Nobody else can open them.'}
        </p>
      </div>
      <div className="settings-control">
        {state === 'locked' && <a className="btn btn-link" href="#/settings/ai">Unlock them</a>}
        {state === 'none' && synced && !passkeys() && <a className="btn btn-link" href="#/settings/ai">Add an AI key</a>}
        {state === 'open' && (
          <button type="button" className="btn btn-link" aria-expanded={code !== null} onClick={() => void show()}>{code ? 'Hide code' : 'Show code'}</button>
        )}
        {(state === 'open' || (state === 'none' && synced)) && passkeys() && passkey !== 'added' && (
          <button type="button" className="btn btn-link" disabled={passkey === 'busy'} onClick={() => void add()}>
            {keyLock().passkeys.length ? 'Add another passkey' : 'Add a passkey'}
          </button>
        )}
      </div>
      {state === 'open' && code && (
        <div className="key-code">
          <QrCode text={unlockLink(code)} />
          <div>
            <p>Scan it with your phone’s camera, or type it on the other device.</p>
            <code>{showCode(code)}</code>
            <p>Don’t send it to anyone.</p>
          </div>
        </div>
      )}
    </div>
  );
}
