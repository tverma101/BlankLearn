# BlankLearn agent notes

## Commands
- Install: `npm install`
- Typecheck: `npm run typecheck`
- Tests: `npm test`
- Quality benchmark: `npm run quality` (deterministic, ~0.2s; `npm run quality:update` only after a reviewed metric change)
- Build: `npm run build`
- Browser tests: `npm run test:e2e:ai` (all, about 4 minutes, 3 workers); while working, pass just the specs for the screens you changed, e.g. `npm run test:e2e:ai -- nav study-hub`. It builds and serves its own copy of the app on its own ports, so don't start servers for it, raise the workers or run several at once.
- Dev: `npm run dev` (Fastify on :4242, Vite on :5173)

## Pull requests
- Use the [PR checklist](.github/pull_request_template.md) when writing or reviewing a PR.
- Report bugs you can verify from the code and a reachable runtime path. Keep fixes and tests proportional to the behavior being changed. Ask before expanding a fix beyond about two to three times its core change.
- Do at most two review or revision passes. Use the second pass to verify the core change and check the concrete findings from the first. When it works, say the PR is ready to merge and stop the review.
- Review subagents report **Round 1: findings** (one verified problem per line, with `path:line` and a focused fix; use `None` if clean). If needed, **Round 2: verification** records whether the core change works and which findings remain open. End with **Verdict: Ready to merge / Needs changes**. The author pastes the report into a PR comment, not the PR description.

## Architecture
- `src/core/` is framework-independent deterministic cloze logic. No DOM, Fastify, React, wall-clock randomness, or LLM calls.
- `src/server/` is the thin API layer. Validate input, call core, shape errors. Routes live once in `routes.ts`; `app.ts` (Fastify, Node) and `worker.ts` (Freebuff Sites / Cloudflare Workers, no Node APIs) both serve them. `tests/server/worker.test.ts` checks they reply identically.
- `src/client/` is the React UX. Notes, folders and quizzes are `collection.ts` stores (one `blanklearn:` key each, held in IndexedDB by `clientStorage.ts` since #275, with a localStorage fallback); sets are in `recent.ts`. Feature CSS lives in `src/client/styles/`; `main.tsx` imports `styles.css` before `App` so it can be overridden. Plan: `docs/ROADMAP.md`. It must use the server API for generation/grading rather than embedding answer keys in generated exercises.
- Relative imports in core/server files need `.js` extensions because the production server compiles with NodeNext.

## Product invariants
- Never corrupt Markdown, code, or math spans.
- Never include correct answers in generate responses. Per-mode rules for tests, learn, flashcards and match are in `docs/SECURITY_MODEL.md`.
- Identical input and config must produce identical output.
- No giant ML model or hosted AI dependency.
- AI (Ask AI) is optional. Keys are the learner's own (a few presets need none), kept per connection: in tab memory (`src/client/ai/keyStore.ts`) and, unless the learner unticks "Remember on this device", encrypted in this browser's IndexedDB (`keyVault.ts`). The browser calls the provider directly. Signed in and syncing, remembered keys also sync through the account, locked in the browser with a code the server never gets (`src/client/sync/lock.ts`); that is the only form in which a key may reach the server. Never put keys in localStorage or backups, proxy AI calls through the server, or make any other feature need AI. AI tools may add and move, never delete or overwrite notes, sets, quizzes, presentations, cards or folders; study settings (stars, exam plan, difficulty, daily goal) may change, each with Undo; memory entries (Settings → AI → Memory) may be added, changed or removed by the AI, each with Undo, and are editable in Settings. See `docs/SECURITY_MODEL.md`.

## Deploying to Cloudflare
Static site with the study engine in the browser, so it fits the free plan: `npm run deploy:cloudflare` (config `wrangler.jsonc`, output `dist-cloudflare/`). Check it locally with `npm run preview:cloudflare`. Never add `main` to `wrangler.jsonc`: the API exceeds the free plan's 10 ms CPU limit. `wrangler.worker.jsonc` is the paid-plan API Worker. `wrangler.auth.jsonc` is the same static site plus optional Google sign-in and account sync (`cloudflare/google-sign-in.md`; one D1 database, `src/server/accountSync.ts` and `src/client/sync/`); both deploy to the same site. When `https://blanklearn.blanklearn.workers.dev/api/auth/session` answers 200, sign-in is live: deploy with `npm run deploy:cloudflare:auth`, because plain `deploy:cloudflare` would remove it.

This is the one public address. The app is at `/` and the landing page (`site/`, no scripts) at `/welcome/`; `landingPage()` in `vite.config.ts` puts it there and sends a first visit to the bare address to it. GitHub Pages (`pages/`) only forwards the old address, keeps the old `/app/` copy for notes saved in it, and hosts the film, which Cloudflare's static files can't stream to Safari. The film's source is `scripts/film/`.

## Deploying to Freebuff Sites
1. From a clean checkout of `main`: `npm install && npm run build` (writes `dist/` and `dist-worker/worker.js`).
2. `sites_create` once (reuse the site if `sites_list` already shows `blanklearn`), then `sites_deploy` with manifest `freebuff-sites.json`.
3. Check the preview: `GET /api/health` returns `{"status":"ok",...}` and `/` loads the app. Then `sites_set_published`.
No secrets, variables, D1 or R2 are needed. Never add an AI key or proxy to the Worker.
