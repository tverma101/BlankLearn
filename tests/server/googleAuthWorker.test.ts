import { base64url, EncryptJWT, exportJWK, generateKeyPair, SignJWT } from 'jose';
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

function applyCookies(jar: Map<string, string>, response: Response) {
  for (const header of response.headers.getSetCookie()) {
    const nameValue = header.split(';')[0];
    const at = nameValue.indexOf('=');
    const name = nameValue.slice(0, at);
    if (header.includes('Max-Age=0')) jar.delete(name);
    else jar.set(name, nameValue.slice(at + 1));
  }
  return jar;
}
const cookieHeader = (jar: Map<string, string>) => [...jar].map(([name, value]) => `${name}=${value}`).join('; ');

async function start(jar = new Map<string, string>()) {
  const response = await worker.fetch(request('/api/auth/google', { Origin: origin, Cookie: cookieHeader(jar) }, 'POST'), env);
  applyCookies(jar, response);
  return {
    response,
    auth: new URL(response.headers.get('Location')!, origin),
    attempt: cookieHeader(jar), jar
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
    expect(rejected.headers.get('Location')).toBe('/?google-sign-in=failed#/');
    expect(rejected.headers.getSetCookie()).toEqual([]);

    const state = auth.searchParams.get('state');
    const cancelled = await worker.fetch(request(`${callback}?state=${state}&error=access_denied`, { Cookie: attempt }), env);
    expect(cancelled.headers.get('Location')).toBe('/?google-sign-in=cancelled#/');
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
      const verifier = form.get('code_verifier')!;
      expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const rawAttempt = attempt.split('; ').find(v => v.startsWith('__Host-blanklearn-google-'))!;
      expect(rawAttempt).not.toContain(verifier);
      expect(rawAttempt).not.toContain(nonce!);
      const expectedChallenge = base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
      expect(expectedChallenge).toBe(auth.searchParams.get('code_challenge'));
      return Response.json({ id_token: idToken, access_token: 'discard-this-token' });
    });
    vi.stubGlobal('fetch', fetchGoogle);
    const complete = () => worker.fetch(request(`${callback}?state=${state}&code=fixture`, { Cookie: attempt }), env);
    expect((await complete()).headers.get('Location')).toBe('/?google-sign-in=failed#/');
    idToken = await sign(env.GOOGLE_CLIENT_ID, 'wrong-nonce');
    expect((await complete()).headers.get('Location')).toBe('/?google-sign-in=failed#/');

    idToken = await sign(env.GOOGLE_CLIENT_ID, nonce);
    const signedIn = await complete();
    expect(signedIn.headers.get('Location')).toBe('/#/');
    const session = signedIn.headers.getSetCookie().find((value) => value.startsWith('__Host-blanklearn-session-'))!;
    expect(session).toContain('Max-Age=2592000; HttpOnly; Secure; SameSite=Lax');
    expect(session).not.toContain('student@example.com');
    expect(session).not.toContain('discard-this-token');
    const check = (value: string) => worker.fetch(request('/api/auth/session', { Cookie: value }), env);
    const browser = new Map<string, string>();
    for (const entry of attempt.split('; ')) {
      const at = entry.indexOf('=');
      browser.set(entry.slice(0, at), entry.slice(at + 1));
    }
    applyCookies(browser, signedIn);
    expect(await (await check(cookieHeader(browser))).json()).toEqual({ signedIn: true, email: 'student@example.com' });
    // An already signed-in browser must not discard its session if a stale
    // sign-in button from another tab is pressed.
    const alreadySignedIn = await start(browser);
    expect(alreadySignedIn.response.headers.get('Location')).toBe('/#/');
    expect(alreadySignedIn.response.headers.getSetCookie()).toEqual([]);
    expect(await (await check(cookieHeader(browser))).json()).toEqual({ signedIn: true, email: 'student@example.com' });
    expect(await (await check('__Host-blanklearn-session=invalid')).json()).toEqual({ signedIn: false });

    const signOut = () => worker.fetch(request('/api/auth/logout', { Origin: origin, Cookie: cookieHeader(browser) }, 'POST'), env);
    const logout = await signOut();
    expect(logout.headers.getSetCookie().find((value) => value.startsWith('__Host-blanklearn-session-'))).toContain('Max-Age=0');
    applyCookies(browser, logout);
    expect(await (await check(cookieHeader(browser))).json()).toEqual({ signedIn: false });

    // Two real distinct OAuth attempts using mock exchange responses. Apply
    // results to one cookie jar in completion order, as a browser would.
    const first = await start(browser);
    const firstState = first.auth.searchParams.get('state')!;
    const firstToken = await sign(env.GOOGLE_CLIENT_ID, first.auth.searchParams.get('nonce'));
    let finishExchange!: () => void;
    let enteredExchange!: () => void;
    const entered = new Promise<void>(r => { enteredExchange = r; });
    const blocked = new Promise<void>(r => { finishExchange = r; });
    fetchGoogle.mockImplementationOnce(async () => { enteredExchange(); await blocked; return Response.json({ id_token: firstToken }); });
    const delayed = worker.fetch(request(`${callback}?state=${firstState}&code=fresh-fixture`, { Cookie: cookieHeader(browser) }), env);
    await entered;
    const second = await start(browser);
    const secondState = second.auth.searchParams.get('state')!;
    expect(secondState).not.toBe(firstState);
    const secondToken = await sign(env.GOOGLE_CLIENT_ID, second.auth.searchParams.get('nonce'));
    fetchGoogle.mockResolvedValueOnce(Response.json({ id_token: secondToken }));
    const newer = await worker.fetch(request(`${callback}?state=${secondState}&code=newer-fixture`, { Cookie: cookieHeader(browser) }), env);
    expect(newer.headers.get('Location')).toBe('/#/');
    applyCookies(browser, newer);
    const newerCookie = browser.get(`__Host-blanklearn-session-${secondState}`);
    finishExchange();
    applyCookies(browser, await delayed);
    expect(browser.get('__Host-blanklearn-auth-epoch')).toBe(secondState);
    expect(browser.get(`__Host-blanklearn-session-${secondState}`)).toBe(newerCookie);
    expect(await (await check(cookieHeader(browser))).json()).toEqual({ signedIn: true, email: 'student@example.com' });
    const cleaned = await check(cookieHeader(browser));
    applyCookies(browser, cleaned);
    expect(browser.has(`__Host-blanklearn-session-${firstState}`)).toBe(false);

    applyCookies(browser, await signOut());
    const third = await start(browser);
    const thirdState = third.auth.searchParams.get('state')!;
    const thirdToken = await sign(env.GOOGLE_CLIENT_ID, third.auth.searchParams.get('nonce'));
    let finishThird!: () => void;
    let enteredThird!: () => void;
    const active = new Promise<void>(r => { enteredThird = r; });
    const thirdBlock = new Promise<void>(r => { finishThird = r; });
    fetchGoogle.mockImplementationOnce(async () => { enteredThird(); await thirdBlock; return Response.json({ id_token: thirdToken }); });
    const thirdCallback = worker.fetch(request(`${callback}?state=${thirdState}&code=logout-fixture`, { Cookie: cookieHeader(browser) }), env);
    await active;
    applyCookies(browser, await signOut());
    finishThird();
    applyCookies(browser, await thirdCallback);
    expect(browser.has('__Host-blanklearn-auth-epoch')).toBe(false);
    expect(await (await check(cookieHeader(browser))).json()).toEqual({ signedIn: false });
    applyCookies(browser, await check(cookieHeader(browser)));
    expect(browser.size).toBe(0);

    // A duplicate tab can cancel the very same attempt while a successful
    // token exchange is still pending. Apply both responses in arrival order.
    const fourth = await start(browser);
    const fourthState = fourth.auth.searchParams.get('state')!;
    const fourthToken = await sign(env.GOOGLE_CLIENT_ID, fourth.auth.searchParams.get('nonce'));
    const beforeCancel = cookieHeader(browser);
    let finishFourth!: () => void;
    let enteredFourth!: () => void;
    const fourthActive = new Promise<void>(r => { enteredFourth = r; });
    const fourthBlock = new Promise<void>(r => { finishFourth = r; });
    fetchGoogle.mockImplementationOnce(async () => { enteredFourth(); await fourthBlock; return Response.json({ id_token: fourthToken }); });
    const fourthCallback = worker.fetch(request(`${callback}?state=${fourthState}&code=cancel-fixture`, { Cookie: beforeCancel }), env);
    await fourthActive;
    const cancelledFourth = await worker.fetch(request(`${callback}?state=${fourthState}&error=access_denied`, { Cookie: beforeCancel }), env);
    expect(cancelledFourth.headers.get('Location')).toBe('/?google-sign-in=cancelled#/');
    applyCookies(browser, cancelledFourth);
    expect(await (await check(cookieHeader(browser))).json()).toEqual({ signedIn: false });
    finishFourth();
    applyCookies(browser, await fourthCallback);
    expect(await (await check(cookieHeader(browser))).json()).toEqual({ signedIn: false });

    expect(cancelledFourth.headers.getSetCookie().find(v => v.startsWith(`__Host-blanklearn-cancelled-${fourthState}=`)))
      .toContain('Max-Age=2592600; HttpOnly; Secure; SameSite=Lax');
    const cancelledSweep = await check(cookieHeader(browser));
    applyCookies(browser, cancelledSweep);
    expect(browser.get(`__Host-blanklearn-cancelled-${fourthState}`)).toBe('1');
    expect(browser.has(`__Host-blanklearn-session-${fourthState}`)).toBe(false);
    const exchangesBefore = fetchGoogle.mock.calls.length;
    // Even if a previously captured attempt is replayed locally, the current
    // cancellation marker must stop before talking to the token endpoint.
    const cancelledAttempt = await worker.fetch(request(`${callback}?state=${fourthState}&code=cancelled-fixture`, {
      Cookie: `${beforeCancel}; __Host-blanklearn-cancelled-${fourthState}=1`
    }), env);
    expect(cancelledAttempt.headers.get('Location')).toBe('/?google-sign-in=cancelled#/');
    expect(fetchGoogle.mock.calls.length).toBe(exchangesBefore);

    // Cancellation arriving after a *different* epoch signed in must not
    // cancel the current identity or overwrite its epoch marker.
    const fifth = await start(browser);
    const fifthState = fifth.auth.searchParams.get('state')!;
    const staleCancel = await worker.fetch(request(`${callback}?state=${fifthState}&error=access_denied`, { Cookie: cookieHeader(browser) }), env);
    const sixth = await start(browser);
    const sixthState = sixth.auth.searchParams.get('state')!;
    const sixthToken = await sign(env.GOOGLE_CLIENT_ID, sixth.auth.searchParams.get('nonce'));
    fetchGoogle.mockResolvedValueOnce(Response.json({ id_token: sixthToken }));
    const sixthSuccess = await worker.fetch(request(`${callback}?state=${sixthState}&code=after-cancel-fixture`, { Cookie: cookieHeader(browser) }), env);
    expect(sixthSuccess.headers.get('Location')).toBe('/#/');
    applyCookies(browser, sixthSuccess);
    const sixthSession = browser.get(`__Host-blanklearn-session-${sixthState}`);
    applyCookies(browser, staleCancel);
    expect(browser.get('__Host-blanklearn-auth-epoch')).toBe(sixthState);
    expect(browser.get(`__Host-blanklearn-session-${sixthState}`)).toBe(sixthSession);
    expect(await (await check(cookieHeader(browser))).json()).toEqual({ signedIn: true, email: 'student@example.com' });
    applyCookies(browser, await check(cookieHeader(browser)));
    expect(browser.has(`__Host-blanklearn-cancelled-${fifthState}`)).toBe(false);
    applyCookies(browser, await signOut());
    expect(browser.size).toBe(0);

    // Bounded cleanup: never touch unrelated names or emit unbounded headers.
    const many = new Map(Array.from({length: 60}, (_, i) => [`__Host-blanklearn-session-${String(i).padStart(43, '0')}`, 'old']));
    many.set('unrelated', 'keep');
    const sweep = await check(cookieHeader(many));
    expect(sweep.headers.getSetCookie()).toHaveLength(24);
    applyCookies(many, sweep);
    expect(many.get('unrelated')).toBe('keep');
    expect(many.size).toBe(37);
  });

  it('rejects forged, expired, or malformed callbacks before calling Google', async () => {
    const fetchGoogle = vi.fn();
    vi.stubGlobal('fetch', fetchGoogle);

    // Offline plaintext/forged attempt cookie cannot trigger a Google token exchange.
    const forgedState = 'a'.repeat(43);
    const forgedCookie = `__Host-blanklearn-auth-epoch=${forgedState}; __Host-blanklearn-google-${forgedState}=${'b'.repeat(43)}.${'c'.repeat(43)}`;
    const forged = await worker.fetch(request(`${callback}?state=${forgedState}&code=forged`, { Cookie: forgedCookie }), env);
    expect(forged.status).toBe(303);
    expect(forged.headers.get('Location')).toBe('/?google-sign-in=failed#/');
    expect(fetchGoogle).not.toHaveBeenCalled();

    // Expired sealed attempt cookie is rejected locally before talking to Google.
    const expiredAttempt = await new EncryptJWT({ nonce: 'b'.repeat(43), verifier: 'c'.repeat(43), epoch: forgedState })
      .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
      .setIssuer('blanklearn-google-attempt')
      .setAudience(origin)
      .setSubject(forgedState)
      .setIssuedAt(Math.floor(Date.now() / 1000) - 3600)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .encrypt(base64url.decode(env.AUTH_SESSION_KEY));
    const expired = await worker.fetch(
      request(`${callback}?state=${forgedState}&code=expired`, {
        Cookie: `__Host-blanklearn-auth-epoch=${forgedState}; __Host-blanklearn-google-${forgedState}=${expiredAttempt}`
      }),
      env
    );
    expect(expired.headers.get('Location')).toBe('/?google-sign-in=failed#/');
    expect(fetchGoogle).not.toHaveBeenCalled();

    // Oversized or control-char authorization codes are rejected before talking to Google.
    const { auth, attempt } = await start();
    const state = auth.searchParams.get('state')!;
    const hugeCode = await worker.fetch(
      request(`${callback}?state=${state}&code=${'x'.repeat(2049)}`, { Cookie: attempt }),
      env
    );
    expect(hugeCode.headers.get('Location')).toBe('/?google-sign-in=failed#/');
    expect(fetchGoogle).not.toHaveBeenCalled();

    // Duplicate cancelled cookie with 0 before 1 still honors cancellation.
    const dupCancelled = await worker.fetch(
      request(`${callback}?state=${state}&code=fixture`, {
        Cookie: `${attempt}; __Host-blanklearn-cancelled-${state}=0; __Host-blanklearn-cancelled-${state}=1`
      }),
      env
    );
    expect(dupCancelled.headers.get('Location')).toBe('/?google-sign-in=cancelled#/');
    expect(fetchGoogle).not.toHaveBeenCalled();
  });

  it('enforces rate limits, Sec-Fetch-Site, bounded cookies, and frame headers', async () => {
    const authCalls: string[] = [];
    const sessionCalls: string[] = [];
    const limitedEnv = {
      ...env,
      AUTH_RATE_LIMIT: {
        limit: vi.fn(async ({ key }: { key: string }) => {
          authCalls.push(key);
          return { success: authCalls.length <= 1 };
        })
      },
      SESSION_RATE_LIMIT: {
        limit: vi.fn(async ({ key }: { key: string }) => {
          sessionCalls.push(key);
          return { success: false };
        })
      }
    };

    // Session rate limit keys off CF-Connecting-IP (ignoring spoofed X-Forwarded-For).
    const sessionLimited = await worker.fetch(
      request('/api/auth/session', { 'CF-Connecting-IP': '198.51.100.7', 'X-Forwarded-For': '203.0.113.9' }),
      limitedEnv
    );
    expect(sessionLimited.status).toBe(429);
    expect(sessionLimited.headers.get('Retry-After')).toBe('60');
    expect(sessionLimited.headers.get('Cache-Control')).toBe('no-store');
    expect(sessionLimited.headers.get('X-Frame-Options')).toBe('DENY');
    expect(sessionLimited.headers.get('Content-Security-Policy')).toBe("frame-ancestors 'none'");
    expect(sessionCalls).toEqual(['session:198.51.100.7']);

    // Auth rate limit blocks bursts before doing OAuth work.
    const first = await worker.fetch(
      request('/api/auth/google', { Origin: origin, 'CF-Connecting-IP': '198.51.100.8' }, 'POST'),
      limitedEnv
    );
    expect(first.status).toBe(303);
    expect(first.headers.get('X-Frame-Options')).toBe('DENY');
    const second = await worker.fetch(
      request('/api/auth/google', { Origin: origin, 'CF-Connecting-IP': '198.51.100.8' }, 'POST'),
      limitedEnv
    );
    expect(second.status).toBe(429);
    expect(authCalls).toEqual(['auth:198.51.100.8', 'auth:198.51.100.8']);

    // Cross-site Sec-Fetch-Site is refused on POST routes even when Origin matches.
    const crossFetchSite = await worker.fetch(
      request('/api/auth/google', { Origin: origin, 'Sec-Fetch-Site': 'cross-site' }, 'POST'),
      env
    );
    expect(crossFetchSite.status).toBe(403);

    // Oversized Cookie header is ignored safely without failing.
    const hugeCookies = await worker.fetch(
      request('/api/auth/session', { Cookie: `junk=${'a'.repeat(40_000)}` }),
      env
    );
    expect(hugeCookies.status).toBe(200);
    expect(await hugeCookies.json()).toEqual({ signedIn: false });
  });
});
