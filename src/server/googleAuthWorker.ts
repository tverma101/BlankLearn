import { base64url, createRemoteJWKSet, EncryptJWT, jwtDecrypt, jwtVerify } from 'jose';
import { handleSync, syncAccountId, syncMethods, syncPath, type SyncDatabase } from './accountSync.js';

interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  AUTH_ORIGIN?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  AUTH_SESSION_KEY?: string;
  /** Account sync. Without it people can still sign in; nothing syncs. */
  DB?: SyncDatabase;
}

const authPath = '/api/auth/';
const callbackPath = `${authPath}google/callback`;
// Home shows the outcome: it has Sign in on every screen size.
const homePath = '/#/';
const epochCookie = '__Host-blanklearn-auth-epoch';
const attemptCookie = (epoch: string) => `__Host-blanklearn-google-${epoch}`;
const sessionCookie = (epoch: string) => `__Host-blanklearn-session-${epoch}`;
const cancelledCookie = (epoch: string) => `__Host-blanklearn-cancelled-${epoch}`;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const authCookiePattern = /^__Host-blanklearn-(?:google|session|cancelled)-[A-Za-z0-9_-]{43}$/;
const attemptLifetime = 600;
const sessionIssuer = 'blanklearn-google-sign-in';
// Counted from the last visit: reading the session renews it once a day.
const sessionLifetime = 30 * 24 * 60 * 60;
const sessionRenewal = 24 * 60 * 60;
// The marker only names the session cookie to read. A response that renews a
// session never rewrites it (a sign-out may be ahead of that response), so it
// is given the longest life a browser allows from the start.
const epochLifetime = 400 * 24 * 60 * 60;
const googleKeys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));

function configuration(env: Env, origin: string) {
  if (env.AUTH_ORIGIN !== origin || !env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.AUTH_SESSION_KEY) return null;
  const { protocol, hostname } = new URL(origin);
  if (protocol !== 'https:' && !(protocol === 'http:' && hostname === 'localhost')) return null;
  if (!/^[A-Za-z0-9_-]{43}$/.test(env.AUTH_SESSION_KEY)) return null;
  const sessionKey = base64url.decode(env.AUTH_SESSION_KEY);
  return {
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: env.GOOGLE_CLIENT_SECRET,
    redirectUri: `${origin}${callbackPath}`,
    sessionKey
  };
}

type Config = NonNullable<ReturnType<typeof configuration>>;

function randomToken(): string {
  return base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
}

function cookie(name: string, value: string, maxAge: number): string {
  return `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

function readCookie(request: Request, name: string): string | undefined {
  return request.headers.get('Cookie')?.split(';').map((entry) => entry.trim())
    .find((entry) => entry.startsWith(`${name}=`))?.slice(name.length + 1);
}

function currentEpoch(request: Request): string | undefined {
  const epoch = readCookie(request, epochCookie);
  return epoch && tokenPattern.test(epoch) ? epoch : undefined;
}

// Only remove names this request actually observed, never another attempt's
// current-marker cookie. Bound the response size; stale values also expire.
function obsoleteCookies(request: Request, keep?: string): string[] {
  const preserve = keep ? new Set(readCookie(request, cancelledCookie(keep)) === '1'
    ? [cancelledCookie(keep)]
    : [attemptCookie(keep), sessionCookie(keep), cancelledCookie(keep)]) : new Set<string>();
  const names = new Set((request.headers.get('Cookie') ?? '').split(';')
    .map((entry) => entry.trim().split('=')[0])
    .filter((name) => authCookiePattern.test(name) && !preserve.has(name)));
  return [...names].slice(0, 24).map((name) => cookie(name, '', 0));
}

function responseHeaders(): Headers {
  return new Headers({
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff'
  });
}

function json(value: unknown, status = 200, cookies: string[] = []): Response {
  const headers = responseHeaders();
  for (const value of cookies) headers.append('Set-Cookie', value);
  return Response.json(value, { status, headers });
}

function redirect(location: string, cookies: string[]): Response {
  const headers = responseHeaders();
  headers.set('Location', location);
  for (const value of cookies) headers.append('Set-Cookie', value);
  return new Response(null, { status: 303, headers });
}

async function startSignIn(request: Request, config: Config): Promise<Response> {
  // The UI asks users to sign out before changing account. Do not discard an
  // existing valid session simply because another tab showed an old button.
  if (await sessionFor(request, new URL(request.url), config)) return redirect(homePath, []);

  const state = randomToken();
  const nonce = randomToken();
  const verifier = randomToken();
  const challenge = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const google = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  google.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: 'openid email',
    prompt: 'select_account',
    state,
    nonce,
    code_challenge: base64url.encode(new Uint8Array(challenge)),
    code_challenge_method: 'S256'
  }).toString();
  return redirect(google.href, [
    ...obsoleteCookies(request),
    cookie(epochCookie, state, epochLifetime),
    cookie(attemptCookie(state), `${nonce}.${verifier}`, attemptLifetime)
  ]);
}

async function finishSignIn(request: Request, url: URL, config: Config): Promise<Response> {
  const failurePath = '/?google-sign-in=failed#/';
  const state = currentEpoch(request);
  // A callback must match the browser's active attempt. Once its request is in
  // flight, it can write only names belonging to that epoch, never the marker
  // (which a newer sign-in or logout may already have changed).
  if (!state || state !== url.searchParams.get('state')) return redirect(failurePath, []);
  if (readCookie(request, cancelledCookie(state)) === '1') return redirect('/?google-sign-in=cancelled#/', []);
  const [nonce, verifier] = readCookie(request, attemptCookie(state))?.split('.') ?? [];
  if (!nonce || !verifier || !tokenPattern.test(nonce) || !tokenPattern.test(verifier)) return redirect(failurePath, []);
  const clearAttempt = cookie(attemptCookie(state), '', 0);
  const failed = () => redirect(failurePath, [clearAttempt]);
  const code = url.searchParams.get('code');
  if (url.searchParams.get('error') === 'access_denied') {
    // A duplicate callback for this same attempt may already be exchanging a
    // valid code. Its later session must stay unusable even though it cannot
    // see this response. Mark only this epoch cancelled; never change the
    // marker or any future attempt's cookies.
    return redirect('/?google-sign-in=cancelled#/', [
      clearAttempt, cookie(sessionCookie(state), '', 0),
      cookie(cancelledCookie(state), '1', sessionLifetime + attemptLifetime)
    ]);
  }
  if (!code) return failed();

  try {
    const token = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        redirect_uri: config.redirectUri,
        client_id: config.clientId,
        client_secret: config.clientSecret
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(8_000)
    });
    if (!token.ok) return failed();
    const { id_token: idToken } = await token.json() as { id_token?: unknown };
    if (typeof idToken !== 'string') return failed();

    const { payload } = await jwtVerify(idToken, googleKeys, {
      algorithms: ['RS256'],
      audience: config.clientId,
      issuer: ['https://accounts.google.com', 'accounts.google.com'],
      requiredClaims: ['sub', 'exp', 'iat', 'nonce'],
      maxTokenAge: '10m',
      clockTolerance: 30
    });
    if (typeof payload.sub !== 'string' || !payload.sub || payload.nonce !== nonce) return failed();
    const multipleAudiences = Array.isArray(payload.aud) && payload.aud.length > 1;
    if ((multipleAudiences || payload.azp !== undefined) && payload.azp !== config.clientId) return failed();

    const email = payload.email_verified === true && typeof payload.email === 'string' ? payload.email : null;
    const session = await sessionCookieFor({ subject: payload.sub, email, epoch: state, sync: true }, url, config);
    return redirect(homePath, [clearAttempt, session]);
  } catch {
    return failed();
  }
}

/** `sync`: they signed in after the button said that signing in syncs their notes. */
type Session = { subject: string; email: string | null; epoch: string; sync: boolean };

async function sessionCookieFor({ subject, ...claims }: Session, url: URL, config: Config): Promise<string> {
  const session = await new EncryptJWT(claims)
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setIssuer(sessionIssuer)
    .setAudience(url.origin)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime(`${sessionLifetime}s`)
    .encrypt(config.sessionKey);
  return cookie(sessionCookie(claims.epoch), session, sessionLifetime);
}

async function sessionFor(request: Request, url: URL, config: Config): Promise<(Session & { issued: number }) | null> {
  const epoch = currentEpoch(request);
  if (!epoch || readCookie(request, cancelledCookie(epoch)) === '1') return null;
  const session = readCookie(request, sessionCookie(epoch));
  if (session) {
    try {
      const { payload } = await jwtDecrypt(session, config.sessionKey, {
        keyManagementAlgorithms: ['dir'],
        contentEncryptionAlgorithms: ['A256GCM'],
        issuer: sessionIssuer,
        audience: url.origin,
        requiredClaims: ['sub', 'exp', 'epoch']
      });
      if (payload.epoch !== epoch || typeof payload.sub !== 'string' || !payload.sub) return null;
      return {
        subject: payload.sub,
        email: typeof payload.email === 'string' ? payload.email : null,
        epoch,
        sync: payload.sync === true,
        issued: payload.iat ?? 0
      };
    } catch {
      return null;
    }
  }
  return null;
}

async function readSession(request: Request, url: URL, config: Config, canSync: boolean): Promise<Response> {
  const cookies = obsoleteCookies(request, currentEpoch(request));
  const session = await sessionFor(request, url, config);
  if (!session) return json({ signedIn: false }, 200, cookies);
  const { issued, ...claims } = session;
  if (Date.now() / 1000 - issued > sessionRenewal) cookies.push(await sessionCookieFor(claims, url, config));
  return json({
    signedIn: true,
    email: session.email,
    ...(canSync ? { account: await syncAccountId(session.subject), sync: session.sync } : {})
  }, 200, cookies);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const sync = url.pathname === syncPath || url.pathname.startsWith(`${syncPath}/`);
    if (!sync && !url.pathname.startsWith(authPath)) return env.ASSETS.fetch(request);

    // A path-specific allowlist keeps the study engine on the static build.
    const method = sync ? syncMethods[url.pathname] : {
      [`${authPath}session`]: 'GET',
      [`${authPath}google`]: 'POST',
      [callbackPath]: 'GET',
      [`${authPath}logout`]: 'POST'
    }[url.pathname];
    if (!method) return json({ error: 'Not found' }, 404);
    if (request.method !== method) {
      const response = json({ error: 'Method not allowed' }, 405);
      response.headers.set('Allow', method);
      return response;
    }
    if (method === 'POST' && request.headers.get('Origin') !== url.origin) return json({ error: 'Forbidden' }, 403);
    if (url.pathname === `${authPath}logout`) {
      // Removing the marker is immediate revocation in this browser, even if a
      // callback response arrives later with an isolated old-epoch cookie.
      return redirect(homePath, [cookie(epochCookie, '', 0), ...obsoleteCookies(request)]);
    }

    const config = configuration(env, url.origin);
    if (!config) return json({ error: 'Google sign-in is unavailable' }, 503);
    if (sync) {
      if (!env.DB) return json({ error: 'unavailable' }, 503);
      const session = await sessionFor(request, url, config);
      if (!session) return json({ error: 'signed-out' }, 401);
      const headers = responseHeaders();
      headers.set('Content-Type', 'application/json');
      return handleSync(request, url, env.DB, await syncAccountId(session.subject), (body, status = 200) => new Response(body, { status, headers }));
    }
    if (url.pathname === callbackPath) return finishSignIn(request, url, config);
    if (method === 'POST') return startSignIn(request, config);
    return readSession(request, url, config, Boolean(env.DB));
  }
};
