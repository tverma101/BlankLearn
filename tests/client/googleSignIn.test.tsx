// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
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
