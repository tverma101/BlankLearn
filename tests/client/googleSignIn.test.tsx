// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import GoogleSignIn from '../../src/client/components/GoogleSignIn';

function session(reply: () => Response) {
  const fetchSession = vi.fn(async () => reply());
  vi.stubGlobal('fetch', fetchSession);
  return fetchSession;
}

beforeEach(() => window.history.replaceState(null, '', '/#/settings'));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Google sign-in in Settings', () => {
  it('offers sign-in as a form post, so the page never handles a Google token', async () => {
    const fetchSession = session(() => Response.json({ signedIn: false }));
    render(<GoogleSignIn />);
    const form = (await screen.findByRole('button', { name: 'Sign in with Google' })).closest('form')!;
    expect([form.getAttribute('action'), form.method]).toEqual(['/api/auth/google', 'post']);
    expect(fetchSession).toHaveBeenCalledWith('/api/auth/session', expect.objectContaining({ cache: 'no-store' }));
  });

  it.each([
    ['failed', 'Google sign-in failed. Try again.'],
    ['cancelled', 'Google sign-in cancelled.']
  ])('says once that sign-in %s, then clears it from the address', async (result, message) => {
    session(() => Response.json({ signedIn: false }));
    window.history.replaceState(null, '', `/?google-sign-in=${result}#/settings`);
    render(<GoogleSignIn />);
    expect(await screen.findByText(message)).toBeTruthy();
    expect(window.location.search + window.location.hash).toBe('#/settings');
  });

  it('shows who is signed in and signs out with a form post', async () => {
    session(() => Response.json({ signedIn: true, email: 'student@example.com' }));
    render(<GoogleSignIn />);
    expect(await screen.findByText('Signed in as student@example.com')).toBeTruthy();
    const form = screen.getByRole('button', { name: 'Sign out' }).closest('form')!;
    expect([form.getAttribute('action'), form.method]).toEqual(['/api/auth/logout', 'post']);
  });

  it('offers no button when the sign-in service is not there', async () => {
    session(() => Response.json({ error: 'Not found' }, { status: 404 }));
    render(<GoogleSignIn />);
    expect(await screen.findByText('Google sign-in is unavailable.')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

it('refreshes displayed identity after another tab signs out or changes accounts', async () => {
  let identity: string | null = 'student@example.com';
  const fetchSession = session(() => Response.json(identity ? { signedIn: true, email: identity } : { signedIn: false }));
  render(<GoogleSignIn />);
  expect(await screen.findByText('Signed in as student@example.com')).toBeTruthy();
  identity = null;
  window.dispatchEvent(new Event('focus'));
  expect(await screen.findByRole('button', { name: 'Sign in with Google' })).toBeTruthy();
  identity = 'another@example.com';
  window.dispatchEvent(new Event('pageshow'));
  expect(await screen.findByText('Signed in as another@example.com')).toBeTruthy();
  identity = null;
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  try {
    document.dispatchEvent(new Event('visibilitychange'));
    expect(await screen.findByRole('button', { name: 'Sign in with Google' })).toBeTruthy();
  } finally {
    Reflect.deleteProperty(document, 'visibilityState');
  }
  expect(fetchSession).toHaveBeenCalledTimes(4);
});

it('keeps the button in place while a returning window rechecks', async () => {
  session(() => Response.json({ signedIn: false }));
  render(<GoogleSignIn />);
  const button = await screen.findByRole('button', { name: 'Sign in with Google' });
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(screen.getByRole('button', { name: 'Sign in with Google' })).toBe(button);
});

it('keeps the last known row when a recheck fails, as on a laptop waking before Wi-Fi', async () => {
  session(() => Response.json({ signedIn: true, email: 'student@example.com' }));
  render(<GoogleSignIn />);
  await screen.findByText('Signed in as student@example.com');
  const offline = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
  vi.stubGlobal('fetch', offline);
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(offline).toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
});

it('ignores a delayed session response after newer revalidation', async () => {
  const pending: Array<(response: Response) => void> = [];
  const fetchSession = vi.fn(() => new Promise<Response>(resolve => { pending.push(resolve); }));
  vi.stubGlobal('fetch', fetchSession);
  render(<GoogleSignIn />);
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(pending).toHaveLength(2);
  await act(async () => pending[1](Response.json({ signedIn: false })));
  expect(screen.getByRole('button', { name: 'Sign in with Google' })).toBeTruthy();
  await act(async () => pending[0](Response.json({ signedIn: true, email: 'old@example.com' })));
  expect(screen.queryByText('Signed in as old@example.com')).toBeNull();
});
