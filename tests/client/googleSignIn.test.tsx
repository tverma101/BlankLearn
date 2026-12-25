// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function session(reply: () => Response) {
  const fetchSession = vi.fn(async () => reply());
  vi.stubGlobal('fetch', fetchSession);
  return fetchSession;
}

// A fresh copy each time: the component keeps the last session it showed.
let GoogleSignIn: typeof import('../../src/client/components/GoogleSignIn').default;
beforeEach(async () => {
  vi.resetModules();
  GoogleSignIn = (await import('../../src/client/components/GoogleSignIn')).default;
  window.history.replaceState(null, '', '/#/');
});
/** Open the panel under the block. */
const open = async (name: 'Sign in' | 'Account') => fireEvent.click(await screen.findByRole('button', { name }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Sign in block', () => {
  it('offers sign-in as a form post, so the page never handles a Google token', async () => {
    const fetchSession = session(() => Response.json({ signedIn: false }));
    render(<GoogleSignIn />);
    await open('Sign in');
    const form = (await screen.findByRole('button', { name: 'Sign in with Google' })).closest('form')!;
    expect([form.getAttribute('action'), form.method]).toEqual(['/api/auth/google', 'post']);
    expect(fetchSession).toHaveBeenCalledWith('/api/auth/session', expect.objectContaining({ cache: 'no-store' }));
  });

  it.each([
    ['failed', 'Google sign-in failed. Try again.'],
    ['cancelled', 'Google sign-in cancelled.']
  ])('opens on the reason when sign-in %s, then clears it from the address', async (result, message) => {
    session(() => Response.json({ signedIn: false }));
    window.history.replaceState(null, '', `/?google-sign-in=${result}#/`);
    render(<GoogleSignIn />);
    expect(await screen.findByText(message)).toBeTruthy();
    expect(window.location.search + window.location.hash).toBe('#/');
  });

  it('shows who is signed in and signs out with a form post', async () => {
    session(() => Response.json({ signedIn: true, email: 'student@example.com' }));
    render(<GoogleSignIn />);
    await open('Account');
    expect(screen.getByRole('button', { name: 'Account' }).textContent).toBe('S');
    expect(screen.getByText('student@example.com')).toBeTruthy();
    const form = screen.getByRole('button', { name: 'Sign out' }).closest('form')!;
    expect([form.getAttribute('action'), form.method]).toEqual(['/api/auth/logout', 'post']);
  });

  it('shows nothing when the sign-in service is not there', async () => {
    session(() => Response.json({ error: 'Not found' }, { status: 404 }));
    const { container } = render(<GoogleSignIn />);
    await vi.waitFor(() => expect(container.childElementCount).toBe(0));
  });

  it('closes on Escape, on a press outside and before a shortcut, and gives focus back', async () => {
    session(() => Response.json({ signedIn: false }));
    render(<GoogleSignIn />);
    await open('Sign in');
    const block = screen.getByRole('button', { name: 'Sign in' });
    const google = () => screen.queryByRole('button', { name: 'Sign in with Google' });
    fireEvent.keyDown(google()!, { key: 'Escape' });
    expect([google(), document.activeElement]).toEqual([null, block]);
    fireEvent.click(block);
    fireEvent.pointerDown(document.body);
    expect(google()).toBeNull();
    fireEvent.click(block);
    fireEvent.keyDown(document.body, { key: 'k', metaKey: true });
    expect([google(), document.activeElement]).toEqual([null, block]);
  });

  it('comes back from a study mode showing the same account at once', async () => {
    session(() => Response.json({ signedIn: true, email: 'student@example.com' }));
    const first = render(<GoogleSignIn />);
    await screen.findByRole('button', { name: 'Account' });
    first.unmount();
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
    render(<GoogleSignIn />);
    expect(screen.getByRole('button', { name: 'Account' })).toBeTruthy();
  });
});

it('refreshes displayed identity after another tab signs out or changes accounts', async () => {
  let identity: string | null = 'student@example.com';
  const fetchSession = session(() => Response.json(identity ? { signedIn: true, email: identity } : { signedIn: false }));
  render(<GoogleSignIn />);
  expect(await screen.findByRole('button', { name: 'Account' })).toBeTruthy();
  identity = null;
  window.dispatchEvent(new Event('focus'));
  expect(await screen.findByRole('button', { name: 'Sign in' })).toBeTruthy();
  identity = 'another@example.com';
  window.dispatchEvent(new Event('pageshow'));
  expect((await screen.findByRole('button', { name: 'Account' })).textContent).toBe('A');
  identity = null;
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  try {
    document.dispatchEvent(new Event('visibilitychange'));
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeTruthy();
  } finally {
    Reflect.deleteProperty(document, 'visibilityState');
  }
  expect(fetchSession).toHaveBeenCalledTimes(4);
});

it('keeps the button in place while a returning window rechecks', async () => {
  session(() => Response.json({ signedIn: false }));
  render(<GoogleSignIn />);
  const button = await screen.findByRole('button', { name: 'Sign in' });
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(screen.getByRole('button', { name: 'Sign in' })).toBe(button);
});

it('keeps the last known account when a recheck fails, as on a laptop waking before Wi-Fi', async () => {
  session(() => Response.json({ signedIn: true, email: 'student@example.com' }));
  render(<GoogleSignIn />);
  await screen.findByRole('button', { name: 'Account' });
  const offline = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
  vi.stubGlobal('fetch', offline);
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(offline).toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Account' })).toBeTruthy();
});

it('brings Sign in back when an app opened offline reconnects', async () => {
  const offline = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
  vi.stubGlobal('fetch', offline);
  render(<GoogleSignIn />);
  await act(async () => {});
  expect(screen.queryByRole('button')).toBeNull();
  session(() => Response.json({ signedIn: false }));
  window.dispatchEvent(new Event('online'));
  expect(await screen.findByRole('button', { name: 'Sign in' })).toBeTruthy();
});

it('ignores a delayed session response after newer revalidation', async () => {
  const pending: Array<(response: Response) => void> = [];
  const fetchSession = vi.fn(() => new Promise<Response>(resolve => { pending.push(resolve); }));
  vi.stubGlobal('fetch', fetchSession);
  render(<GoogleSignIn />);
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(pending).toHaveLength(2);
  await act(async () => pending[1](Response.json({ signedIn: false })));
  expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
  await act(async () => pending[0](Response.json({ signedIn: true, email: 'old@example.com' })));
  expect(screen.queryByRole('button', { name: 'Account' })).toBeNull();
});
