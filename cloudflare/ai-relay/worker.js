// BlankLearn AI relay: a tiny CORS bridge to Cloudflare Workers AI.
//
// The Workers AI REST API sends no CORS headers, so a browser cannot read
// its replies. Deploy this file to your own Cloudflare account, then give
// BlankLearn your relay address and your own API token. The relay logs and
// stores nothing, and the upstream host is fixed in this file: a request
// can never choose where it is sent.
//
// Routes:
//   POST /{accountId}/v1/chat/completions   (accountId: 32 lowercase hex)
//   GET  /{accountId}/v1/models
//   GET  /                                  (health text)
//   everything else: JSON 404

// Optional environment variables to lock a personal deployment down further:
//   ALLOWED_ACCOUNT_ID  32 lowercase hex Cloudflare Account ID to restrict to
//   ALLOWED_ORIGIN      exact browser origin allowed to call this relay
//                       (defaults to '*' when unset)

const MAX_AUTH_HEADER_CHARS = 4_096;
const MAX_CHAT_BODY_BYTES = 10 * 1024 * 1024;
const CHAT_CONNECT_TIMEOUT_MS = 30_000;
const MODELS_TIMEOUT_MS = 15_000;
const SAFE_CHAT_RESPONSE_TYPE = /^(?:application\/json|text\/event-stream|text\/plain)(?:\s*;|$)/i;

function configuredOrigin(env) {
  const value = typeof env?.ALLOWED_ORIGIN === 'string' ? env.ALLOWED_ORIGIN.trim() : '';
  return value || '*';
}

function configuredAccountId(env) {
  const value = typeof env?.ALLOWED_ACCOUNT_ID === 'string' ? env.ALLOWED_ACCOUNT_ID.trim().toLowerCase() : '';
  return value || null;
}

function baseHeaders(env) {
  const origin = configuredOrigin(env);
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-max-age': '86400',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...(origin !== '*' ? { vary: 'Origin' } : {})
  };
}

function respond(body, status, contentType, env) {
  const headers = baseHeaders(env);
  if (contentType) headers['content-type'] = contentType;
  return new Response(body, { status, headers });
}

function jsonError(status, message, env) {
  return respond(JSON.stringify({ error: { message } }), status, 'application/json', env);
}

function num(value) {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : undefined;
}

// One model-search result to the OpenAI model shape BlankLearn reads.
// The API reports the callable "@cf/..." slug as `name` (its `id` is a
// UUID) and details as properties: "true"/"false" and number strings.
function toModel(model) {
  if (!model || typeof model !== 'object') return null;
  const id =
    typeof model.name === 'string' && model.name
      ? model.name
      : typeof model.id === 'string' && model.id.includes('/')
        ? model.id
        : null;
  if (!id) return null;

  const props = {};
  if (Array.isArray(model.properties)) {
    for (const item of model.properties) {
      if (item && typeof item.property_id === 'string') props[item.property_id] = item.value;
    }
  } else if (model.properties && typeof model.properties === 'object') {
    Object.assign(props, model.properties);
  }

  const out = { id };
  const context = num(props.context_length ?? props.max_total_tokens ?? model.context_length ?? model.max_total_tokens);
  if (context !== undefined) out.context_length = context;
  if (props.function_calling === true || props.function_calling === 'true') out.tools = true;
  return out;
}

async function upstreamMessage(response) {
  const fallback = `Cloudflare API error ${response.status}`;
  try {
    const body = await response.json();
    const message = body?.errors?.[0]?.message || body?.error?.message || body?.message;
    return typeof message === 'string' && message ? message : fallback;
  } catch {
    if (!response.bodyUsed) await response.body?.cancel().catch(() => {});
    return fallback;
  }
}

async function chat(request, accountId, authorization, env) {
  const contentType = request.headers.get('content-type');
  if (!contentType || !/^application\/json(?:\s*;|$)/i.test(contentType.trim())) {
    return jsonError(415, 'Content-Type must be application/json.', env);
  }
  const rawLength = request.headers.get('content-length');
  if (rawLength !== null) {
    const trimmed = rawLength.trim();
    if (!/^\d+$/.test(trimmed)) return jsonError(400, 'Invalid Content-Length header.', env);
    if (Number(trimmed) > MAX_CHAT_BODY_BYTES) return jsonError(413, 'Request body is too large.', env);
  }

  // Forward only these two headers; never the query string or any other.
  const headers = { authorization, 'content-type': contentType };

  // Time out only waiting for upstream response headers so long SSE streams
  // are never cut off mid-reply.
  const connectTimeout = new AbortController();
  const timer = setTimeout(() => connectTimeout.abort(), CHAT_CONNECT_TIMEOUT_MS);
  let upstream;
  try {
    upstream = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1/chat/completions`, {
      method: 'POST',
      headers,
      body: request.body,
      redirect: 'manual',
      signal: connectTimeout.signal
    });
  } catch {
    return jsonError(502, 'Could not reach Cloudflare Workers AI.', env);
  } finally {
    clearTimeout(timer);
  }
  const headersOut = baseHeaders(env);
  const upstreamType = upstream.headers.get('content-type');
  if (upstreamType) {
    headersOut['content-type'] = SAFE_CHAT_RESPONSE_TYPE.test(upstreamType.trim())
      ? upstreamType
      : 'application/octet-stream';
  }
  if (upstream.status === 204 || upstream.status === 304) {
    await upstream.body?.cancel().catch(() => {});
    return new Response(null, { status: upstream.status, headers: headersOut });
  }
  return new Response(upstream.body, { status: upstream.status, headers: headersOut });
}

async function models(authorization, accountId, env) {
  const data = [];
  for (let page = 1; page <= 10; page++) {
    const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/models/search?task=Text%20Generation&per_page=100&page=${page}`;
    let upstream;
    try {
      upstream = await fetch(url, {
        headers: { authorization },
        redirect: 'manual',
        signal: AbortSignal.timeout(MODELS_TIMEOUT_MS)
      });
    } catch {
      return jsonError(502, 'Could not reach Cloudflare Workers AI.', env);
    }
    if (!upstream.ok) return jsonError(upstream.status, await upstreamMessage(upstream), env);

    let body;
    try {
      body = await upstream.json();
    } catch {
      if (!upstream.bodyUsed) await upstream.body?.cancel().catch(() => {});
      return jsonError(502, 'Cloudflare sent a model list this relay cannot read.', env);
    }
    const list = Array.isArray(body?.result) ? body.result : Array.isArray(body?.data) ? body.data : [];
    for (const model of list) {
      const mapped = toModel(model);
      if (mapped) data.push(mapped);
    }
    if (list.length < 100) break;
  }
  return respond(JSON.stringify({ object: 'list', data }), 200, 'application/json', env);
}

export default {
  async fetch(request, env = {}) {
    const { pathname } = new URL(request.url);
    const allowedOrigin = configuredOrigin(env);
    const requestOrigin = request.headers.get('origin');

    if (request.method === 'OPTIONS') {
      if (allowedOrigin !== '*' && requestOrigin !== allowedOrigin) {
        return jsonError(403, 'Origin not allowed.', env);
      }
      return new Response(null, { status: 204, headers: baseHeaders(env) });
    }
    if (allowedOrigin !== '*' && requestOrigin && requestOrigin !== allowedOrigin) {
      return jsonError(403, 'Origin not allowed.', env);
    }
    if (pathname === '/' && request.method === 'GET') {
      return respond(
        'BlankLearn AI relay is working. Paste this address into BlankLearn: Settings, AI connections, Cloudflare.\n',
        200,
        'text/plain; charset=utf-8',
        env
      );
    }

    const match = pathname.match(/^\/([0-9a-f]{32})\/v1\/(chat\/completions|models)$/);
    if (!match) return jsonError(404, 'Not found.', env);
    const [, accountId, route] = match;
    const isChat = route === 'chat/completions';
    if (request.method !== (isChat ? 'POST' : 'GET')) return jsonError(404, 'Not found.', env);

    const allowedAccount = configuredAccountId(env);
    if (allowedAccount && accountId !== allowedAccount) {
      return jsonError(403, 'Account not allowed.', env);
    }

    const rawAuth = request.headers.get('authorization');
    const authorization = rawAuth?.trim() ?? '';
    if (!authorization) {
      return jsonError(401, 'Missing Authorization header.', env);
    }
    if (authorization.length > MAX_AUTH_HEADER_CHARS || !/^Bearer\s+\S+$/i.test(authorization)) {
      return jsonError(401, 'Invalid Authorization header.', env);
    }
    return isChat ? chat(request, accountId, authorization, env) : models(authorization, accountId, env);
  }
};
