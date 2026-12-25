import { useEffect, useState } from 'react';
import { syncEngine, useSession, useSyncStatus } from '../account';

/** Whether what is saved here also goes to an account. */
export function useSyncing(): boolean {
  const { state } = useSyncStatus();
  return state !== 'off' && state !== 'gone' && state !== 'other' && state !== 'unsupported';
}

type Row = (props: { label: string; hint?: string; htmlFor?: string; danger?: boolean; children: React.ReactNode }) => React.ReactNode;

function useHasAccount(): boolean {
  const session = useSession();
  return typeof session === 'object' && session.signedIn && Boolean(session.account);
}

/** Settings → Your data, for someone signed in: sync on this device. */
export function SyncSwitch({ Row }: { Row: Row }) {
  const syncing = useSyncing();
  if (!useHasAccount()) return null;
  return (
    <Row label="Sync this device" htmlFor="sync-device" hint="Notes, sets, quizzes, presentations, folders, progress and pictures. Chats, settings and AI keys stay here.">
      <input
        id="sync-device"
        className="switch"
        type="checkbox"
        role="switch"
        checked={syncing}
        onChange={(event) => {
          const on = event.target.checked;
          void syncEngine().then((engine) => (on ? engine.turnOn() : engine.turnOff()));
        }}
      />
    </Row>
  );
}

/** With the other deletes: the copy the account holds. */
export function AccountCopy({ Row }: { Row: Row }) {
  const { state } = useSyncStatus();
  const [step, setStep] = useState<'closed' | 'ask' | 'busy' | 'done' | 'failed'>('closed');
  // Sync turned on again: there is a copy again.
  useEffect(() => {
    if (state === 'synced') setStep((now) => (now === 'done' ? 'closed' : now));
  }, [state]);
  if (!useHasAccount()) return null;
  const remove = async () => {
    setStep('busy');
    const deleted = await syncEngine().then((engine) => engine.deleteAccountCopy()).catch(() => false);
    setStep(deleted ? 'done' : 'failed');
  };
  return (
    <Row label="Copy in your account" hint={step === 'done' ? 'Deleted. Everything here is still here.' : step === 'failed' ? 'Couldn’t delete it. Try again when you’re online.' : 'Deleting it stops sync. Every device keeps the notes it has.'} danger>
      {step === 'ask' || step === 'busy' ? (
        <>
          <button type="button" className="btn btn-primary btn-danger-fill" disabled={step === 'busy'} onClick={() => void remove()}>
            Delete the copy
          </button>
          <button type="button" className="btn btn-link" autoFocus disabled={step === 'busy'} onClick={() => setStep('closed')}>
            Keep it
          </button>
        </>
      ) : (
        step !== 'done' && (
          <button type="button" className="btn btn-link btn-danger" onClick={() => setStep('ask')}>
            Delete the copy…
          </button>
        )
      )}
    </Row>
  );
}
