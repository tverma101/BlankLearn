import { syncEngine } from './account';
import { OFFERED, saveCode } from './ai/keyVault';

/** The address in the QR code another device shows (components/KeyLock.tsx). After the #, so it never reaches a server. */
export const unlockLink = (code: string): string => `${location.origin}${location.pathname}#/unlock/${code}`;

let followed = false;
/** They came here from such an address, so say so if they still have to sign in. */
export const followedUnlockLink = (): boolean => followed;

/** Take the code out of such an address at once, so it isn't left in the history, and try it at the next sync. */
function follow(): void {
  const code = /^#\/unlock\/([\w-]{25,40})$/.exec(location.hash)?.[1];
  if (!code) return;
  followed = true;
  history.replaceState(null, '', '#/settings/ai');
  void saveCode(OFFERED, code).then(syncEngine).then((engine) => engine.syncNow()).catch(() => undefined);
}

export function followUnlockLinks(): void {
  follow();
  window.addEventListener('hashchange', follow);
}
