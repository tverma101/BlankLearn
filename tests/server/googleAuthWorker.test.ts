import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../../src/server/googleAuthWorker';

const origin = 'https://blanklearn.example.com';
const callback = '/api/auth/google/callback';
const assets = vi.fn(async () => new Response('static asset'));
const env = {
  ASSETS: { fetch: assets },
  AUTH_ORIGIN: origin,
  GOOGLE_CLIENT_ID: 'blanklearn-test.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'test-only',
  AUTH_SESSION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
};

function request(path: string, headers?: HeadersInit, method = 'GET'): Request {
  return new Request(`${origin}${path}`, { method, headers });
}

async function start() {
  const response = await worker.fetch(request('/api/auth/google', { Origin: origin }, 'POST'), env);
  return {
    response,
    auth: new URL(response.headers.get('Location')!),
    attempt: response.headers.getSetCookie()[0].split(';')[0]
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('Cloudflare Google sign-in', () => {
  it('serves static assets and fails closed on missing or cross-origin auth configuration', async () => {
    const root = request('/');
    expect(await (await worker.fetch(root, env)).text()).toBe('static asset');
    expect(assets).toHaveBeenCalledWith(root);
    const unavailable = await worker.fetch(request('/api/auth/session'), { ...env, GOOGLE_CLIENT_SECRET: undefined });
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get('Cache-Control')).toBe('no-store');
    const crossSite = { Origin: 'https://other.example.com' };
    expect((await worker.fetch(request('/api/auth/google', crossSite, 'POST'), env)).status).toBe(403);
    expect((await worker.fetch(request('/api/auth/logout', crossSite, 'POST'), env)).status).toBe(403);
    expect((await worker.fetch(request('/api/auth/google'), env)).status).toBe(405);
  });

  it('binds the callback to a fresh browser attempt and stops before exchanging an invalid response', async () => {
    const { response, auth, attempt } = await start();
    expect(response.status).toBe(303);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.getSetCookie()[0]).toContain('HttpOnly; Secure; SameSite=Lax');
    expect(auth.origin).toBe('https://accounts.google.com');
    expect(auth.searchParams.get('scope')).toBe('openid email');
    expect(auth.searchParams.get('redirect_uri')).toBe(origin + callback);
    expect(auth.searchParams.get('code_challenge_method')).toBe('S256');
    const fetchGoogle = vi.fn();
    vi.stubGlobal('fetch', fetchGoogle);

    const rejected = await worker.fetch(request(`${callback}?state=wrong&code=fixture`, { Cookie: attempt }), env);
    expect(rejected.headers.get('Location')).toBe('/?google-sign-in=failed#/settings');
    expect(rejected.headers.getSetCookie()).toEqual([]);

    const state = auth.searchParams.get('state');
    const cancelled = await worker.fetch(request(`${callback}?state=${state}&error=access_denied`, { Cookie: attempt }), env);
    expect(cancelled.headers.get('Location')).toBe('/?google-sign-in=cancelled#/settings');
    expect(cancelled.headers.getSetCookie()[0]).toContain('Max-Age=0');
    expect(fetchGoogle).not.toHaveBeenCalled();
  });

  it('verifies Google claims, issues an opaque session, and clears it on sign-out', async () => {
    const { auth, attempt } = await start();
    const state = auth.searchParams.get('state');
    const nonce = auth.searchParams.get('nonce');
    const { privateKey, publicKey } = await generateKeyPair('RS256');
    const jwk = { ...await exportJWK(publicKey), kid: 'google-test-key', alg: 'RS256' };
    const sign = (audience: string, tokenNonce: string | null) => new SignJWT({
      nonce: tokenNonce,
      email: 'student@example.com',
      email_verified: true
    }).setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
      .setIssuer('https://accounts.google.com')
      .setAudience(audience)
      .setSubject('google-account-id')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey);

    let idToken = await sign('wrong-client', nonce);
    const fetchGoogle = vi.fn(async (url: string | URL, options?: RequestInit) => {
      if (String(url) === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({ keys: [jwk] });
      expect(String(url)).toBe('https://oauth2.googleapis.com/token');
      const form = options?.body as URLSearchParams;
      expect(form.get('redirect_uri')).toBe(origin + callback);
      expect(form.get('code_verifier')).toBe(attempt.split('.')[2]);
      return Response.json({ id_token: idToken, access_token: 'discard-this-token' });
    });
    vi.stubGlobal('fetch', fetchGoogle);
    const complete = () => worker.fetch(request(`${callback}?state=${state}&code=fixture`, { Cookie: attempt }), env);
    expect((await complete()).headers.get('Location')).toBe('/?google-sign-in=failed#/settings');
    idToken = await sign(env.GOOGLE_CLIENT_ID, 'wrong-nonce');
    expect((await complete()).headers.get('Location')).toBe('/?google-sign-in=failed#/settings');

    idToken = await sign(env.GOOGLE_CLIENT_ID, nonce);
    const signedIn = await complete();
    expect(signedIn.headers.get('Location')).toBe('/#/settings');
    const session = signedIn.headers.getSetCookie().find((value) => value.startsWith('__Host-blanklearn-session='))!;
    expect(session).toContain('Max-Age=28800; HttpOnly; Secure; SameSite=Lax');
    expect(session).not.toContain('student@example.com');
    expect(session).not.toContain('discard-this-token');
    const check = (value: string) => worker.fetch(request('/api/auth/session', { Cookie: value }), env);
    expect(await (await check(session.split(';')[0])).json()).toEqual({ signedIn: true, email: 'student@example.com' });
    expect(await (await check('__Host-blanklearn-session=invalid')).json()).toEqual({ signedIn: false });

    const logout = await worker.fetch(request('/api/auth/logout', { Origin: origin, Cookie: session }, 'POST'), env);
    expect(logout.headers.getSetCookie().find((value) => value.startsWith('__Host-blanklearn-session='))).toContain('Max-Age=0');
  });
});
