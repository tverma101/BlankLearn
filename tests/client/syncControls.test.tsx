// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SyncState } from '../../src/client/account';

const engine = {
  follow: vi.fn(), turnOn: vi.fn(async () => {}), turnOff: vi.fn(), leftToSync: vi.fn(async () => 0),
  showThisAccount: vi.fn(async () => 0), addToThisAccount: vi.fn(async () => {}), deleteAccountCopy: vi.fn(async () => true),
  addKeyPasskey: vi.fn(async () => true), openKeys: vi.fn(async (code: string) => code === 'right'), replaceKeys: vi.fn(async () => true), keyCode: vi.fn(async () => 'ABCDE'.repeat(5))
};
vi.mock('../../src/client/sync/engine', () => engine);
const deleteAllData = vi.fn(async () => {});
vi.mock('../../src/client/backup', () => ({ deleteAllData }));

let account: typeof import('../../src/client/account');
let submitted: string[];
beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  account = await import('../../src/client/account');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ signedIn: true, email: 'ada@example.com', account: 'a1', sync: true })));
  submitted = [];
  vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(function (this: HTMLFormElement) {
    submitted.push(this.getAttribute('action')!);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const say = (state: SyncState, tooBig = 0) => act(async () => account.setSyncStatus({ state, tooBig }));
async function openPanel(state: SyncState, tooBig = 0) {
  const { default: GoogleSignIn } = await import('../../src/client/components/GoogleSignIn');
  render(<GoogleSignIn />);
  fireEvent.click(await screen.findByRole('button', { name: 'Account' }));
  await say(state, tooBig);
}
const buttons = () => screen.getAllByRole('button').map((button) => button.textContent);

it('says in the account panel how sync is going', async () => {
  await openPanel('synced');
  expect([screen.getByRole('status').textContent, buttons()]).toEqual(['Synced', ['A', 'Passkey and code', 'Sign out', 'Sign out and clear this device']]);
  await say('synced', 2);
  expect(screen.getByRole('status').textContent).toBe('Synced, except 2 items that are too big');
  await say('offline');
  expect(screen.getByRole('status').textContent).toBe('Offline. Changes sync when you’re back.');
});

it('marks the account block only when sync needs the learner', async () => {
  await openPanel('retrying');
  expect(screen.queryByRole('button', { name: /needs you/ })).toBeNull();
  await say('gone');
  expect(screen.getByRole('button', { name: 'Account, sync needs you' })).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Turn on sync' })));
  expect(engine.turnOn).toHaveBeenCalledOnce();
});

it('asks what to do with another account’s notes, and won’t drop unsynced ones', async () => {
  engine.showThisAccount.mockResolvedValueOnce(3);
  await openPanel('other');
  expect(buttons()).toEqual(['A', 'Show this account’s notes', 'Add them to this account', 'Sign out']);
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Show this account’s notes' })));
  expect(screen.getByText(/never synced/)).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Add them to this account' })));
  expect(engine.addToThisAccount).toHaveBeenCalledOnce();
});

it('clears a shared computer only once the account has everything', async () => {
  engine.leftToSync.mockResolvedValueOnce(1);
  await openPanel('synced');
  fireEvent.click(screen.getByRole('button', { name: 'Sign out and clear this device' }));
  expect(deleteAllData).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Clear and sign out' })));
  expect(await screen.findByText(/nothing was cleared/)).toBeTruthy();
  expect([deleteAllData.mock.calls.length, submitted]).toEqual([0, []]);
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Clear and sign out' })));
  await vi.waitFor(() => expect(submitted).toEqual(['/api/auth/logout']));
  expect(deleteAllData).toHaveBeenCalledOnce();
});

const Row = ({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) => <div role="group" aria-label={label}>{hint}{children}</div>;
async function settings(state: SyncState) {
  const { AccountCopy, SyncSwitch } = await import('../../src/client/components/SyncSettings');
  render(<><SyncSwitch Row={Row} /><AccountCopy Row={Row} /></>);
  await act(async () => {});
  await say(state);
}

it('Settings turns sync off and on for this device', async () => {
  await settings('synced');
  const toggle = () => screen.getByRole('switch', { name: '' }) as HTMLInputElement;
  expect(toggle().checked).toBe(true);
  await act(async () => fireEvent.click(toggle()));
  expect(engine.turnOff).toHaveBeenCalledOnce();
  await say('off');
  expect(toggle().checked).toBe(false);
  await act(async () => fireEvent.click(toggle()));
  expect(engine.turnOn).toHaveBeenCalledOnce();
});

it('Settings deletes the account’s copy after a second press, and says if it could not', async () => {
  engine.deleteAccountCopy.mockResolvedValueOnce(false);
  await settings('synced');
  fireEvent.click(screen.getByRole('button', { name: 'Delete the copy…' }));
  expect(engine.deleteAccountCopy).not.toHaveBeenCalled();
  await say('syncing');
  await say('synced');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Delete the copy' })));
  expect(screen.getByRole('group', { name: 'Copy in your account' }).textContent).toContain('Couldn’t delete it');
  fireEvent.click(screen.getByRole('button', { name: 'Delete the copy…' }));
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Delete the copy' })));
  expect(screen.getByRole('group', { name: 'Copy in your account' }).textContent).toBe('Deleted. Everything here is still here.');
});

it('Settings has no sync rows for someone signed out', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ signedIn: false })));
  await settings('off');
  expect(screen.queryByRole('group')).toBeNull();
});

it('unlocks the account’s AI keys with a code, and replaces them only when asked twice', async () => {
  const { LockedKeys } = await import('../../src/client/components/KeyLock');
  render(<LockedKeys />);
  expect(screen.queryByRole('region')).toBeNull();
  await act(async () => account.setKeyLock('locked'));
  const type = async (code: string) => {
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: code } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Unlock' })));
  };
  await type('wrong');
  expect(screen.getByRole('alert').textContent).toContain('isn’t the code');
  await type('right');
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /don’t have that device/ }));
  expect(engine.replaceKeys).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Replace them' })));
  expect(engine.replaceKeys).toHaveBeenCalledOnce();
  await act(async () => account.setKeyLock('open'));
  expect(screen.queryByRole('region')).toBeNull();
});

it('shows the code for another device only when asked', async () => {
  const { ShareKeys } = await import('../../src/client/components/KeyLock');
  render(<ShareKeys />);
  await say('synced');
  // Findable before there is a key to pass on.
  expect((await screen.findByRole('link', { name: 'Add an AI key' })).getAttribute('href')).toBe('#/settings/ai');
  await act(async () => account.setKeyLock('locked'));
  expect(screen.getByRole('link', { name: 'Unlock them' })).toBeTruthy();
  await act(async () => account.setKeyLock('open'));
  expect(screen.queryByText(/ABCDE-/)).toBeNull();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Show code' })));
  expect(screen.getByText('ABCDE-ABCDE-ABCDE-ABCDE-ABCDE')).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Hide code' })));
  expect(screen.queryByText(/ABCDE-/)).toBeNull();
});

it('makes a passkey right there, before any AI key is saved', async () => {
  vi.stubGlobal('PublicKeyCredential', class {});
  Object.defineProperty(navigator, 'credentials', { value: {}, configurable: true });
  try {
    engine.addKeyPasskey.mockResolvedValueOnce(false);
    const { ShareKeys } = await import('../../src/client/components/KeyLock');
    render(<ShareKeys />);
    await say('synced');
    expect(screen.queryByRole('link')).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Add a passkey' })));
    expect(screen.getByRole('status').textContent).toBe('No passkey was added. This browser may not support it.');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Add a passkey' })));
    expect(screen.getByRole('status').textContent).toContain('Passkey added');
  } finally {
    Reflect.deleteProperty(navigator, 'credentials');
  }
});

it('keeps the passkey and code findable with sync off, and offers the step that is missing', async () => {
  const { ShareKeys } = await import('../../src/client/components/KeyLock');
  render(<ShareKeys />);
  // Signed in before there was sync: it is off until they turn it on.
  await act(async () => fireEvent.click(await screen.findByRole('button', { name: 'Turn on sync' })));
  expect(engine.turnOn).toHaveBeenCalledOnce();
  await say('other');
  expect([screen.getByText('Passkey and code') !== null, screen.getByRole('status').textContent]).toEqual([true, expect.stringContaining('another account')]);
  expect(screen.queryByRole('button')).toBeNull();
});

it('offers sign-in where the passkey and code will be', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ signedIn: false })));
  const { ShareKeys } = await import('../../src/client/components/KeyLock');
  render(<ShareKeys />);
  expect((await screen.findByRole('button', { name: 'Sign in with Google' })).closest('form')!.getAttribute('action')).toBe('/api/auth/google');
  expect(screen.getByText('Passkey and code')).toBeTruthy();
});

it('takes a code out of the address at once', async () => {
  const { followUnlockLinks } = await import('../../src/client/unlockLink');
  window.location.hash = `#/unlock/${'ABCDE'.repeat(5)}`;
  followUnlockLinks();
  expect(window.location.hash).toBe('#/settings/ai');
  window.location.hash = '';
});

it('leads from the account panel to the passkey and code, or to unlocking', async () => {
  await openPanel('synced');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Passkey and code' })));
  expect([window.location.hash, screen.queryByRole('button', { name: 'Sign out' })]).toEqual(['#/settings/data', null]);
  await act(async () => account.setKeyLock('locked'));
  fireEvent.click(screen.getByRole('button', { name: 'Account' }));
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Unlock your AI keys' })));
  expect(window.location.hash).toBe('#/settings/ai');
  window.location.hash = '';
});
