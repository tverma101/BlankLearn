import type { ReactNode } from 'react';
import { useSyncing } from '../account';
import { routeHash } from '../route';

/** The one-sentence privacy lines. Everything longer lives in Settings → About & privacy. */
export const PRIVACY_TEXT = {
  keys: 'Keys stay on this device and go only to your AI provider.',
  data: 'Your work saves in this browser, not on a server.',
  synced: 'Your work saves in this browser and in your account.',
  syncedKeys: 'Saved keys sync to your account, encrypted, and are only used with your AI provider.'
} as const;

type Props = {
  kind: 'keys' | 'data';
  /** Opens Settings → About & privacy. */
  onDetails: () => void;
  /** A short sentence of context before the privacy line. */
  lead?: ReactNode;
};

/** One privacy sentence plus the same "How this works" link, wherever privacy comes up. */
export default function PrivacyNote({ kind, onDetails, lead }: Props) {
  const syncing = useSyncing();
  return (
    <span className="privacy-note">
      {lead}
      {lead ? ' ' : ''}
      {PRIVACY_TEXT[!syncing ? kind : kind === 'data' ? 'synced' : 'syncedKeys']}{' '}
      <a
        className="btn btn-link"
        href={routeHash({ view: 'settings', section: 'about' })}
        onClick={(event) => {
          event.preventDefault();
          onDetails();
        }}
      >
        How this works
      </a>
    </span>
  );
}
