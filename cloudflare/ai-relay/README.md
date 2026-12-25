# BlankLearn AI relay

Cloudflare Workers AI does not allow browser calls. Its API sends no CORS headers. So BlankLearn cannot call it directly.

This relay fixes that. It is a tiny Worker that runs in **your own** Cloudflare account. It passes requests to Workers AI and adds the CORS headers browsers need.

It stores nothing. It logs nothing. It has no keys of its own. Your API token goes in each request header. Only BlankLearn and Cloudflare see it.

You need two things from Cloudflare:

- your **Account ID** (32 letters and numbers)
- an **API token** with only the Workers AI permissions

Then you paste the relay address and the token into BlankLearn. BlankLearn calls your relay. Your relay calls Workers AI.

## Option A: Deploy button (easiest)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/tverma101/BlankLearn/tree/main/cloudflare/ai-relay)

1. Click the button above.
2. Sign in to Cloudflare if asked. Connect GitHub if asked.
3. Keep the Worker name `blanklearn-ai`.
4. Deploy.
5. Copy the Worker address. It looks like `https://blanklearn-ai.example.workers.dev`.

## Option B: Paste the code yourself

Use this if you do not want the button.

1. Go to the [Cloudflare dashboard](https://dash.cloudflare.com) and sign in.
2. Open **Workers & Pages**.
3. Choose **Create app**, then **Create Worker**.
4. Name it `blanklearn-ai`. Deploy it. You can replace its code right away.
5. Choose **Edit code**.
6. Open [`worker.js`](worker.js) in this folder. Copy all of it.
7. Delete the sample code in the editor. Paste the relay code.
8. Choose **Deploy**.
9. Copy the Worker address. It looks like `https://blanklearn-ai.example.workers.dev`.

Test it. Open the Worker address in a browser. It should say the relay is working.

## Find your Account ID

1. In the dashboard, open **Workers & Pages**.
2. The Account ID is on the right side of the overview page. Copy it.

You can also find it under **Workers AI**, then **Use REST API**. The Account ID is shown there.

## Create the API token

The easy way:

1. Open **Workers AI** in the dashboard.
2. Choose **Use REST API**.
3. Choose **Create a Workers AI API Token**.
4. Keep the prefilled permissions. Choose **Create API Token**.
5. Choose **Copy API Token** and save it somewhere safe.

By hand, the same token is:

1. Open your profile, then **API Tokens**, then **Create Token**, then **Create Custom Token**.
2. Under Account permissions, add **Workers AI - Read**.
3. Add **Workers AI - Edit** too.
4. Set the account to your account. Create the token and copy it.

That token can only use Workers AI in your account. Nothing else.

Treat the token like a password. Paste it only into BlankLearn's **Key** field. Never paste it into this relay. This relay has nowhere to put it, and it needs none.

## Use it in BlankLearn

1. Open BlankLearn **Settings**, then **AI connections**.
2. Choose **Cloudflare**.
3. Set **Relay** to your Worker address.
4. Set **Account** to your Account ID.
5. Set **Key** to your API token.
6. Choose **Test**. Choose **Load list** to pick other models.

A good first model is [`@cf/openai/gpt-oss-20b`](https://developers.cloudflare.com/workers-ai/models/gpt-oss-20b/). It supports tools, which BlankLearn's AI features use. The model list also shows each model's context size and tool support, so you can pick another.

## Free allowance

Workers AI is free for **10,000 Neurons per day**. The allowance resets at 00:00 UTC. More than that needs the paid Workers plan. See Cloudflare's [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/) for what each model costs in Neurons.

For small study chats, the free allowance goes a long way.

## How the relay behaves

- It only talks to `api.cloudflare.com`. A request cannot change that host.
- It forwards only the `Authorization` and `Content-Type` headers. It drops the query string and every other header.
- It never follows a redirect to another host.
- It streams chat replies back without holding them in memory.
- It answers browser preflight requests and puts CORS headers on every reply, including errors.
- It requires a `Bearer` token and `application/json` on chat requests, caps declared chat bodies at 10 MB, and times out stalled upstream connections.
- Optional lockdown variables (under Worker **Settings → Variables and Secrets**): set `ALLOWED_ACCOUNT_ID` to your 32-character Account ID and `ALLOWED_ORIGIN` to your BlankLearn origin (for example `https://blanklearn.blanklearn.workers.dev`) so no other site or account can spend your Worker's free request quota.
- It logs and stores nothing.

If your token ever leaks, delete it under **API Tokens** and make a new one. Anyone with the token can use your daily allowance.
