# Google sign-in on Cloudflare

BlankLearn can use Google to sign in from **Sign in**, at the top right (on a phone, above Home). The study
engine still runs in the browser. Signed in, notes, sets, quizzes, progress and saved AI keys
also sync to the account, in a Cloudflare D1 database: see "Account sync" in
[`docs/SECURITY_MODEL.md`](../docs/SECURITY_MODEL.md). Without the `DB` binding
people can still sign in, and nothing syncs.

## Test on localhost

1. In [Google Auth Platform](https://console.cloud.google.com/auth/overview),
   select a development project, set the app name to **BlankLearn**, and
   supply your support and contact emails. For a personal Google account,
   choose **External** and start in **Testing**.
2. In **Clients → Create client**, choose **Web application** and add this
   **Authorized redirect URI**:
   `http://localhost:8787/api/auth/google/callback`. This is a server redirect
   flow, so the **Authorized JavaScript origins** field can stay empty. The
   application requests `openid email` for identity.
3. Create `.dev.vars` beside `wrangler.auth.jsonc` with these entries. Keep
   this file private. Generate a fresh key with
   `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`.

   ```dotenv
   AUTH_ORIGIN=http://localhost:8787
   GOOGLE_CLIENT_ID=your-development-client-id
   GOOGLE_CLIENT_SECRET=your-development-client-secret
   AUTH_SESSION_KEY=your-generated-session-key
   ```

4. Make the local sync tables with
   `npx wrangler@4 d1 migrations apply DB --local --config wrangler.auth.jsonc`.
   Run `npm run build:cloudflare:auth`, then
   `npx wrangler@4 dev --config wrangler.auth.jsonc --ip localhost --port 8787`.
   Open `http://localhost:8787/` and try sign-in and sign-out. Confirm
   that a sample note is still available signed out. Use the exact `localhost`
   address in the redirect URI.

## Enable it on the live site

1. Use a separate Google production project and register
   `https://blanklearn.blanklearn.workers.dev/api/auth/google/callback` as the
   **Authorized redirect URI**. Prepare Google's brand verification and use
   the site's **About & privacy** page for the privacy disclosure. Google may
   require a domain you can verify in Search Console. If the current address
   cannot be verified, choose an owned domain before publishing, then update
   `AUTH_ORIGIN` and the callback URI together. See
   [Google's brand verification requirements](https://developers.google.com/identity/verification/authentication-verification).
2. Put `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and a separately generated
   `AUTH_SESSION_KEY` into a private `.dev.vars.production` file. The OAuth
   secret and session key belong in Worker secrets. Keep them out of the
   browser build and Git.
3. For a new Cloudflare account, make the sync database with
   `npx wrangler@4 d1 create blanklearn-sync` and put its `database_id` in
   `wrangler.auth.jsonc`.

4. Build and deploy the sign-in configuration when the rollout is approved:

   ```bash
   npm run build:cloudflare:auth
   npx wrangler@4 d1 migrations apply DB --remote --config wrangler.auth.jsonc
   npx wrangler@4 deploy --config wrangler.auth.jsonc --secrets-file .dev.vars.production
   ```

   Cloudflare keeps the secrets, so later releases only need
   `npm run deploy:cloudflare:auth`, which also adds any new sync tables. The regular `npm run deploy:cloudflare`
   deploys the same site without sign-in, which turns it off.
   The sign-in configuration serves `/api/auth/*` and `/api/sync` with the small
   Worker and study assets from the static build. Check sign-in, sign-out, and signed-out
   study after publishing.

## What the sign-in Worker keeps

The Worker seals each sign-in attempt's nonce and PKCE verifier in an encrypted,
ten-minute, host-only cookie bound to the attempt epoch before sending the browser
to Google, so forged or expired callbacks are rejected locally before touching
Google's token endpoint. Native Cloudflare Workers per-IP rate limits cap auth
and session endpoints against request floods. After exchanging the authorization
code with Google and verifying the ID token on the server, the Worker discards
the Google tokens and stores the Google account ID and verified email in an
encrypted, host-only, HTTP-only session cookie for 30 days from the last
visit, bound to a host-only browser epoch marker. Starting sign-in rotates the marker; signing out removes it. A delayed callback can write only its
own epoch's cookies, which are ignored if that epoch is no longer current and
cleared on subsequent auth requests. Explicit provider cancellation marks only
that epoch cancelled, including when another callback for the same attempt is
still in flight. An already signed-in browser must sign out before changing
Google accounts. Since sessions are stateless, a copied matching marker and
session can be replayed until they expire or the session key is rotated. Rotating
the key ends all sessions, and makes the synced AI keys unreadable until a device
that has them syncs again.

The button image is from [Google's approved sign-in assets](https://developers.google.com/identity/branding-guidelines).
