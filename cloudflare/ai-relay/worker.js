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

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-max-age': '86400'
};

function respond(body, status, contentType) {
  const headers = { ...CORS_HEADERS };
  if (contentType) headers['content-type'] = contentType;
  return new Response(body, { status, headers });
}

function jsonError(status, message) {
  return respond(JSON.stringify({ error: { message } }), status, 'application/json');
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
    return fallback;
  }
}

async function chat(request, accountId) {
  // Forward only these two headers; never the query string or any other.
  const headers = { authorization: request.headers.get('authorization') };
  const contentType = request.headers.get('content-type');
  if (contentType) headers['content-type'] = contentType;

  let upstream;
  try {
    upstream = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1/chat/completions`, {
      method: 'POST',
      headers,
      body: request.body,
      redirect: 'manual'
    });
  } catch {
    return jsonError(502, 'Could not reach Cloudflare Workers AI.');
  }
  const headersOut = { ...CORS_HEADERS };
  const upstreamType = upstream.headers.get('content-type');
  if (upstreamType) headersOut['content-type'] = upstreamType;
  const body = upstream.status === 204 || upstream.status === 304 ? null : upstream.body;
  return new Response(body, { status: upstream.status, headers: headersOut });
}

async function models(authorization, accountId) {
  const data = [];
  for (let page = 1; page <= 10; page++) {
    const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/models/search?task=Text%20Generation&per_page=100&page=${page}`;
    let upstream;
    try {
      upstream = await fetch(url, { headers: { authorization }, redirect: 'manual' });
    } catch {
      return jsonError(502, 'Could not reach Cloudflare Workers AI.');
    }
    if (!upstream.ok) return jsonError(upstream.status, await upstreamMessage(upstream));

    let body;
    try {
      body = await upstream.json();
    } catch {
      return jsonError(502, 'Cloudflare sent a model list this relay cannot read.');
    }
    const list = Array.isArray(body?.result) ? body.result : Array.isArray(body?.data) ? body.data : [];
    for (const model of list) {
      const mapped = toModel(model);
      if (mapped) data.push(mapped);
    }
    if (list.length < 100) break;
  }
  return respond(JSON.stringify({ object: 'list', data }), 200, 'application/json');
}

export default {
  async fetch(request) {
    const { pathname } = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (pathname === '/' && request.method === 'GET') {
      return respond(
        'BlankLearn AI relay is working. In BlankLearn, use this address followed by /ACCOUNT_ID/v1 as the server address.\n',
        200,
        'text/plain; charset=utf-8'
      );
    }

    const match = pathname.match(/^\/([0-9a-f]{32})\/v1\/(chat\/completions|models)$/);
    if (!match) return jsonError(404, 'Not found.');
    const [, accountId, route] = match;
    const isChat = route === 'chat/completions';
    if (request.method !== (isChat ? 'POST' : 'GET')) return jsonError(404, 'Not found.');

    const authorization = request.headers.get('authorization');
    if (!authorization || !authorization.trim()) {
      return jsonError(401, 'Missing Authorization header.');
    }
    return isChat ? chat(request, accountId) : models(authorization, accountId);
  }
};
