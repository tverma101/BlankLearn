import { base64url, createRemoteJWKSet, EncryptJWT, jwtDecrypt, jwtVerify } from 'jose';

export interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  AUTH_ORIGIN?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  AUTH_SESSION_KEY?: string;
  AUTH_RATE_LIMIT?: RateLimit;
  SESSION_RATE_LIMIT?: RateLimit;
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
const authCodePattern = /^[\x21-\x7e]{1,2048}$/;
const attemptLifetime = 600;
const attemptIssuer = 'blanklearn-google-attempt';
const sessionIssuer = 'blanklearn-google-sign-in';
const sessionLifetime = 8 * 60 * 60;
const maxCookieHeaderBytes = 32_768;
const maxCookieEntries = 200;
const maxSealedCookieChars = 2_048;
const rateLimitRetrySeconds = 60;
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

function parseCookies(request: Request): Array<[string, string]> {
  const header = request.headers.get('Cookie');
  if (!header || header.length > maxCookieHeaderBytes) return [];
  const entries: Array<[string, string]> = [];
  let start = 0;
  while (start < header.length && entries.length < maxCookieEntries) {
    let end = header.indexOf(';', start);
    if (end < 0) end = header.length;
    const raw = header.slice(start, end).trim();
    if (raw) {
      const eq = raw.indexOf('=');
      if (eq > 0) entries.push([raw.slice(0, eq), raw.slice(eq + 1)]);
    }
    start = end + 1;
  }
  return entries;
}

function readCookie(cookies: ReadonlyArray<[string, string]>, name: string): string | undefined {
  for (const [key, value] of cookies) {
    if (key === name) return value;
  }
  return undefined;
}

function isCancelled(cookies: ReadonlyArray<[string, string]>, epoch: string): boolean {
  const name = cancelledCookie(epoch);
  return cookies.some(([key, value]) => key === name && value === '1');
}

function currentEpoch(cookies: ReadonlyArray<[string, string]>): string | undefined {
  const epoch = readCookie(cookies, epochCookie);
  return epoch && tokenPattern.test(epoch) ? epoch : undefined;
}

// Only remove names this request actually observed, never another attempt's
// current-marker cookie. Bound the response size; stale values also expire.
function obsoleteCookies(cookies: ReadonlyArray<[string, string]>, keep?: string): string[] {
  const preserve = keep ? new Set(isCancelled(cookies, keep)
    ? [cancelledCookie(keep)]
    : [attemptCookie(keep), sessionCookie(keep), cancelledCookie(keep)]) : new Set<string>();
  const names = new Set<string>();
  for (const [name] of cookies) {
    if (authCookiePattern.test(name) && !preserve.has(name)) {
      names.add(name);
      if (names.size >= 24) break;
    }
  }
  return [...names].map((name) => cookie(name, '', 0));
}

function responseHeaders(): Headers {
  return new Headers({
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY'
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

function clientIp(request: Request): string {
  // Trust only Cloudflare's edge-stamped client IP header; never X-Forwarded-For.
  return request.headers.get('CF-Connecting-IP')?.trim() || 'unknown';
}

async function rateLimited(request: Request, env: Env, bucket: 'auth' | 'session'): Promise<Response | null> {
  const limiter = bucket === 'session' ? env.SESSION_RATE_LIMIT : env.AUTH_RATE_LIMIT;
  if (!limiter) return null;
  const { success } = await limiter.limit({ key: `${bucket}:${clientIp(request)}` });
  if (success) return null;
  const response = json({ error: 'Too many requests' }, 429);
  response.headers.set('Retry-After', String(rateLimitRetrySeconds));
  return response;
}

async function startSignIn(cookies: ReadonlyArray<[string, string]>, url: URL, config: Config): Promise<Response> {
  // The UI asks users to sign out before changing account. Do not discard an
  // existing valid session simply because another tab showed an old button.
  if (await sessionFor(cookies, url, config)) return redirect(homePath, []);

  const state = randomToken();
  const nonce = randomToken();
  const verifier = randomToken();
  const challenge = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  // Seal the attempt cookie with the Worker's session key and a short TTL so an
  // attacker cannot forge or replay an expired attempt cookie offline to blast
  // Google's token endpoint with our OAuth client credentials.
  const attempt = await new EncryptJWT({ nonce, verifier, epoch: state })
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setIssuer(attemptIssuer)
    .setAudience(url.origin)
    .setSubject(state)
    .setIssuedAt()
    .setExpirationTime(`${attemptLifetime}s`)
    .encrypt(config.sessionKey);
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
    ...obsoleteCookies(cookies),
    cookie(epochCookie, state, sessionLifetime + attemptLifetime),
    cookie(attemptCookie(state), attempt, attemptLifetime)
  ]);
}

async function readAttempt(
  cookies: ReadonlyArray<[string, string]>,
  state: string,
  url: URL,
  config: Config
): Promise<{ nonce: string; verifier: string } | null> {
  const raw = readCookie(cookies, attemptCookie(state));
  if (!raw || raw.length > maxSealedCookieChars) return null;
  try {
    const { payload } = await jwtDecrypt(raw, config.sessionKey, {
      keyManagementAlgorithms: ['dir'],
      contentEncryptionAlgorithms: ['A256GCM'],
      issuer: attemptIssuer,
      audience: url.origin,
      subject: state,
      requiredClaims: ['sub', 'exp', 'epoch', 'nonce', 'verifier']
    });
    if (
      payload.epoch !== state ||
      typeof payload.nonce !== 'string' ||
      typeof payload.verifier !== 'string' ||
      !tokenPattern.test(payload.nonce) ||
      !tokenPattern.test(payload.verifier)
    ) {
      return null;
    }
    return { nonce: payload.nonce, verifier: payload.verifier };
  } catch {
    return null;
  }
}

async function finishSignIn(cookies: ReadonlyArray<[string, string]>, url: URL, config: Config): Promise<Response> {
  const failurePath = '/?google-sign-in=failed#/';
  const state = currentEpoch(cookies);
  // A callback must match the browser's active attempt. Once its request is in
  // flight, it can write only names belonging to that epoch, never the marker
  // (which a newer sign-in or logout may already have changed).
  if (!state || state !== url.searchParams.get('state')) return redirect(failurePath, []);
  if (isCancelled(cookies, state)) return redirect('/?google-sign-in=cancelled#/', []);
  const clearAttempt = cookie(attemptCookie(state), '', 0);
  const failed = () => redirect(failurePath, [clearAttempt]);
  const attempt = await readAttempt(cookies, state, url, config);
  if (!attempt) return redirect(failurePath, []);
  const { nonce, verifier } = attempt;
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
  if (!code || !authCodePattern.test(code)) return failed();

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
    if (!token.ok) {
      await token.body?.cancel().catch(() => {});
      return failed();
    }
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
    const session = await new EncryptJWT({ email, epoch: state })
      .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
      .setIssuer(sessionIssuer)
      .setAudience(url.origin)
      .setSubject(payload.sub)
      .setIssuedAt()
      .setExpirationTime(`${sessionLifetime}s`)
      .encrypt(config.sessionKey);
    return redirect(homePath, [clearAttempt, cookie(sessionCookie(state), session, sessionLifetime)]);
  } catch {
    return failed();
  }
}

async function sessionFor(cookies: ReadonlyArray<[string, string]>, url: URL, config: Config): Promise<{ signedIn: true; email: string | null } | null> {
  const epoch = currentEpoch(cookies);
  if (!epoch || isCancelled(cookies, epoch)) return null;
  const session = readCookie(cookies, sessionCookie(epoch));
  if (session && session.length <= maxSealedCookieChars) {
    try {
      const { payload } = await jwtDecrypt(session, config.sessionKey, {
        keyManagementAlgorithms: ['dir'],
        contentEncryptionAlgorithms: ['A256GCM'],
        issuer: sessionIssuer,
        audience: url.origin,
        requiredClaims: ['sub', 'exp', 'epoch']
      });
      if (payload.epoch !== epoch || typeof payload.sub !== 'string' || !payload.sub) return null;
      return { signedIn: true, email: typeof payload.email === 'string' ? payload.email : null };
    } catch {
      return null;
    }
  }
  return null;
}

async function readSession(cookies: ReadonlyArray<[string, string]>, url: URL, config: Config): Promise<Response> {
  return json((await sessionFor(cookies, url, config)) ?? { signedIn: false }, 200, obsoleteCookies(cookies, currentEpoch(cookies)));
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith(authPath)) return env.ASSETS.fetch(request);

    const bucket = url.pathname === `${authPath}session` && request.method === 'GET' ? 'session' : 'auth';
    const limited = await rateLimited(request, env, bucket);
    if (limited) return limited;

    // A path-specific allowlist keeps the study engine on the static build.
    const method = {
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
    const fetchSite = request.headers.get('Sec-Fetch-Site');
    if (method === 'POST' && (request.headers.get('Origin') !== url.origin || (fetchSite !== null && fetchSite !== 'same-origin'))) {
      return json({ error: 'Forbidden' }, 403);
    }
    const cookies = parseCookies(request);
    if (url.pathname === `${authPath}logout`) {
      // Removing the marker is immediate revocation in this browser, even if a
      // callback response arrives later with an isolated old-epoch cookie.
      return redirect(homePath, [cookie(epochCookie, '', 0), ...obsoleteCookies(cookies)]);
    }

    const config = configuration(env, url.origin);
    if (!config) return json({ error: 'Google sign-in is unavailable' }, 503);
    if (url.pathname === callbackPath) return finishSignIn(cookies, url, config);
    if (method === 'POST') return startSignIn(cookies, url, config);
    return readSession(cookies, url, config);
  }
};
