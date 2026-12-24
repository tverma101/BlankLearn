import { base64url, createRemoteJWKSet, EncryptJWT, jwtDecrypt, jwtVerify } from 'jose';

interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  AUTH_ORIGIN?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  AUTH_SESSION_KEY?: string;
}

const authPath = '/api/auth/';
const callbackPath = `${authPath}google/callback`;
const settingsPath = '/#/settings';
const attemptCookie = '__Host-blanklearn-google';
const sessionCookie = '__Host-blanklearn-session';
const sessionIssuer = 'blanklearn-google-sign-in';
const sessionLifetime = 8 * 60 * 60;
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

function responseHeaders(): Headers {
  return new Headers({
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff'
  });
}

function json(value: unknown, status = 200): Response {
  return Response.json(value, { status, headers: responseHeaders() });
}

function redirect(location: string, cookies: string[]): Response {
  const headers = responseHeaders();
  headers.set('Location', location);
  for (const value of cookies) headers.append('Set-Cookie', value);
  return new Response(null, { status: 303, headers });
}

async function startSignIn(config: Config): Promise<Response> {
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
  return redirect(google.href, [cookie(attemptCookie, `${state}.${nonce}.${verifier}`, 600)]);
}

async function finishSignIn(request: Request, url: URL, config: Config): Promise<Response> {
  const clearAttempt = cookie(attemptCookie, '', 0);
  const failurePath = '/?google-sign-in=failed#/settings';
  const failed = () => redirect(failurePath, [clearAttempt]);
  const [state, nonce, verifier] = readCookie(request, attemptCookie)?.split('.') ?? [];
  const code = url.searchParams.get('code');
  // A stale callback from another tab must leave the newer attempt intact.
  if (!state || state !== url.searchParams.get('state') || !nonce || !verifier) return redirect(failurePath, []);
  if (url.searchParams.get('error') === 'access_denied') {
    return redirect('/?google-sign-in=cancelled#/settings', [clearAttempt]);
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
    const session = await new EncryptJWT({ email })
      .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
      .setIssuer(sessionIssuer)
      .setAudience(url.origin)
      .setSubject(payload.sub)
      .setIssuedAt()
      .setExpirationTime(`${sessionLifetime}s`)
      .encrypt(config.sessionKey);
    return redirect(settingsPath, [clearAttempt, cookie(sessionCookie, session, sessionLifetime)]);
  } catch {
    return failed();
  }
}

async function readSession(request: Request, url: URL, config: Config): Promise<Response> {
  const session = readCookie(request, sessionCookie);
  if (session) {
    try {
      const { payload } = await jwtDecrypt(session, config.sessionKey, {
        keyManagementAlgorithms: ['dir'],
        contentEncryptionAlgorithms: ['A256GCM'],
        issuer: sessionIssuer,
        audience: url.origin,
        requiredClaims: ['sub', 'exp']
      });
      return json({ signedIn: true, email: typeof payload.email === 'string' ? payload.email : null });
    } catch {
      return json({ signedIn: false });
    }
  }
  return json({ signedIn: false });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith(authPath)) return env.ASSETS.fetch(request);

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
    if (method === 'POST' && request.headers.get('Origin') !== url.origin) return json({ error: 'Forbidden' }, 403);
    if (url.pathname === `${authPath}logout`) {
      return redirect(settingsPath, [cookie(sessionCookie, '', 0), cookie(attemptCookie, '', 0)]);
    }

    const config = configuration(env, url.origin);
    if (!config) return json({ error: 'Google sign-in is unavailable' }, 503);
    if (url.pathname === callbackPath) return finishSignIn(request, url, config);
    if (method === 'POST') return startSignIn(config);
    return readSession(request, url, config);
  }
};
