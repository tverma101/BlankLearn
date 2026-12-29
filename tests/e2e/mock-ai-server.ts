#!/usr/bin/env node
/**
 * A tiny OpenAI-compatible AI server for tests. It never calls a provider.
 *
 * Models select a scenario:
 *   mock-text     streamed text
 *   mock-tool     one tool call, then text after the tool result comes back
 *   mock-chatux   reasoning + list_sets, then a quiz + choices reply; a tapped
 *                 "Make 10 flashcards" choice is answered with plain text
 *                 (mock-chatux-slow delays the post-tool reply for screenshots)
 *   mock-pack     create_folder, then create_note + create_set + create_quiz
 *                 into that folder (ids read from the tool results), then text
 *   mock-delay    a slow text stream that notices disconnects
 *   mock-malformed a truncated tool-call argument stream
 *   mock-visuals  a slow stream with a diagram, a chart, a graph and a progress view
 *   mock-design   a slide deck (one slide with a graph), a poster and a concept map
 *   mock-omni     hears audio: replies with the clips the last message carried
 *   mock-make     quick-make Everything: create_study_packs (folder, note,
 *                 cards, quiz, memory tricks in the note), then
 *                 create_presentation, then text
 *   mock-vision-create / google/gemini-mock-create / mock-omni-create
 *                 a Markdown make reply (notes, cards and quiz blocks, plus
 *                 a transcript block when speech or a video link came in)
 *   mock-401      401 with the request's key in the message
 *   mock-429      429 rate limit
 *   mock-memory a memory add tool call, then text
 *   mock-citations a cited answer: one quote in the seeded note, one invented
 *   mock-rubric strict rubric marks JSON for criteria c1 and c2
 *   mock-robust-stringified create_quiz with questions (and each choices,
 *                 answer) as JSON/numeric strings; must save first try
 *   mock-robust-whole the whole create_quiz arguments double-encoded as one
 *                 JSON string; must save first try
 *   mock-robust-retry a create_quiz with a plain-string questions field
 *                 (invalid), then the same 10 questions properly shaped
 *   mock-robust-slow create_set, then a slow multi-chunk text reply, so a
 *                 test can open the saved set while the reply still runs
 *
 * Run directly to use it from a browser e2e:
 *   npx tsx tests/e2e/mock-ai-server.ts --port 4319
 */

import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, '..', 'fixtures', 'ai');

type StreamFixture = { provider: string; description: string; chunks: string[] };
type MockRequest = { method: string | undefined; url: string | undefined; headers: IncomingHttpHeaders; body?: Record<string, unknown> };
export type MockAiServer = {
  server: Server;
  port: number;
  baseUrl: string;
  requests: MockRequest[];
  close: () => Promise<void>;
};

const readJson = (name: string): StreamFixture => JSON.parse(readFileSync(join(fixtures, `${name}.json`), 'utf8')) as StreamFixture;

const MODELS = [
  { id: 'mock-text', object: 'model', owned_by: 'blanklearn-tests', tools: false },
  { id: 'mock-tool', object: 'model', owned_by: 'blanklearn-tests', tools: true },
  { id: 'mock-chatux', object: 'model', owned_by: 'blanklearn-tests', tools: true },
  { id: 'mock-chatux-slow', object: 'model', owned_by: 'blanklearn-tests', tools: true },
  { id: 'mock-pack', object: 'model', owned_by: 'blanklearn-tests', tools: true },
  { id: 'mock-make', object: 'model', owned_by: 'blanklearn-tests', tools: true },
  { id: 'mock-delay', object: 'model', owned_by: 'blanklearn-tests', tools: false },
  { id: 'mock-malformed', object: 'model', owned_by: 'blanklearn-tests' },
  { id: 'mock-visuals', object: 'model', owned_by: 'blanklearn-tests', tools: false },
  { id: 'mock-design', object: 'model', owned_by: 'blanklearn-tests', tools: false },
  { id: 'mock-omni', object: 'model', owned_by: 'blanklearn-tests', tools: false },
  { id: 'mock-recall', object: 'model', owned_by: 'blanklearn-tests' },
  { id: 'mock-recall-bad', object: 'model', owned_by: 'blanklearn-tests' },
  { id: 'mock-401', object: 'model', owned_by: 'blanklearn-tests' },
  { id: 'mock-429', object: 'model', owned_by: 'blanklearn-tests' },
  { id: 'mock-memory', object: 'model', owned_by: 'blanklearn-tests', tools: true },
  // Source models for issue #294: a vision model, a Gemini model routed like
  // an aggregator id (takes a video_url part), and an audio model.
  { id: 'mock-vision-create', object: 'model', owned_by: 'blanklearn-tests', tools: false },
  { id: 'google/gemini-mock-create', object: 'model', owned_by: 'blanklearn-tests', tools: false },
  { id: 'mock-omni-create', object: 'model', owned_by: 'blanklearn-tests', tools: false },
  // Looks through the library for photos with its tools, and says what it was shown.
  { id: 'mock-vision-library', object: 'model', owned_by: 'blanklearn-tests', tools: true },
  { id: 'mock-citations', object: 'model', owned_by: 'blanklearn-tests', tools: false },
  { id: 'mock-rubric', object: 'model', owned_by: 'blanklearn-tests' },
  { id: 'mock-robust-stringified', object: 'model', owned_by: 'blanklearn-tests', tools: true },
  { id: 'mock-robust-whole', object: 'model', owned_by: 'blanklearn-tests', tools: true },
  { id: 'mock-robust-retry', object: 'model', owned_by: 'blanklearn-tests', tools: true },
  { id: 'mock-robust-slow', object: 'model', owned_by: 'blanklearn-tests', tools: true },
  // Quick-make chips (lib/data/ai e2e): reads the chip prompt in the last
  // user message and saves that one kind through its tool (the Everything
  // chip reuses the mock-make packs + presentation script).
  { id: 'mock-quickmake', object: 'model', owned_by: 'blanklearn-tests', tools: true }
];

function cors(res: ServerResponse) {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
  res.setHeader('access-control-allow-headers', 'authorization, content-type');
  res.setHeader('access-control-max-age', '600');
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function sseHead(res: ServerResponse) {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive'
  });
}

function sendChunks(res: ServerResponse, chunks: readonly string[], delay = 0) {
  let i = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
  };
  res.on('close', stop);
  const next = () => {
    if (res.destroyed) return;
    if (i >= chunks.length) {
      res.end();
      return;
    }
    res.write(chunks[i]);
    i += 1;
    timer = setTimeout(next, delay);
  };
  next();
}

const textChunks = () => ['data: {"choices":[{"index":0,"delta":{"content":"Mock "}}]}\n\n', 'data: {"choices":[{"index":0,"delta":{"content":"reply."}}]}\n\ndata: [DONE]\n\n'];

const CREATE_NOTES = '# Cells\n\n- **Mitochondria**: makes ATP\n- **Ribosome**: makes proteins\n- **Nucleus**: holds DNA\n';

/** The pack `mock-make` saves with tools: notes with memory tricks, cards, a quiz, and a presentation with a plot. */
const EVERYTHING_REPLY = {
  notes: '# Energy basics\n\n**Kinetic energy** is the energy of a moving object. It grows with the **square of the speed**.\n\n**Potential energy** is stored energy from position.\n',
  cards: [
    { term: 'Kinetic energy', definition: 'Energy of a moving object' },
    { term: 'Potential energy', definition: 'Stored energy from position' },
    { term: 'Friction', definition: 'A force that slows moving things' },
    { term: 'Speed', definition: 'Distance travelled in a given time' },
    { term: 'Mass', definition: 'The amount of matter in an object' },
    { term: 'Gravity', definition: 'A force that pulls objects together' }
  ],
  quiz: {
    title: 'Energy basics quiz',
    questions: [
      { prompt: 'What does kinetic energy depend on?', choices: ['Mass and speed', 'Colour and size', 'Temperature only'], answer: 0, why: 'Kinetic energy grows with mass and with the square of speed.' },
      { prompt: 'What is potential energy?', choices: ['Energy of a moving object', 'Stored energy from position', 'Energy lost as heat'], answer: 1, why: 'Potential energy is stored because of position.' }
    ]
  },
  slides: {
    title: 'Energy basics',
    theme: 'ocean',
    slides: [
      { title: 'Energy basics', subtitle: 'How moving things carry energy', points: [], body: '', quote: '', by: '', big: '', visual: '', notes: 'Welcome to energy basics.' },
      {
        title: 'Kinetic energy',
        subtitle: '',
        points: ['Depends on mass', 'Grows with speed squared'],
        body: '',
        quote: '',
        by: '',
        big: '',
        visual: '```plot\n' + JSON.stringify({ title: 'Kinetic energy vs speed', fns: ['x^2/2'], x: [0, 3] }) + '\n```',
        notes: 'Double the speed, quadruple the energy.'
      },
      { title: '', subtitle: 'the kinetic energy formula', points: [], body: '', quote: '', by: '', big: '½ mv²', visual: '', notes: 'Sir, memorize this one.' }
    ]
  },
  tricks: 'Picture a bowling ball rolling faster and faster: mass is the heavy ball, speed squared is how fast it rolls.'
};

/** Stream one text reply as OpenAI-compatible SSE chunks. */
function textChunksFor(text: string): string[] {
  const parts = text.match(/[\s\S]{1,40}/g) ?? [];
  return [
    ...parts.map((part) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: part } }] })}\n\n`),
    'data: [DONE]\n\n'
  ];
}

/** A reply with every kind of visual, for the chat's fenced-block renderers. */
const DESIGN_DECK = {
  title: 'Photosynthesis',
  theme: 'forest',
  slides: [
    { title: 'Photosynthesis', subtitle: 'How plants store sunlight' },
    { title: 'Two stages', points: ['Light reactions make ATP', 'Calvin cycle fixes CO₂'], notes: 'Ask who has seen a leaf under a microscope.' },
    { title: 'Rate vs light', points: ['Rises, then levels off'], visual: { kind: 'plot', title: 'Rate', fns: ['10x/(2+x)'], x: [0, 10] } },
    { big: '~1%', subtitle: 'of sunlight becomes sugar' }
  ]
};
const DESIGN_POSTER = {
  title: 'Cell organelles',
  subtitle: 'What each part does',
  theme: 'ocean',
  stats: [{ value: '~37 trillion', label: 'cells in a human body' }],
  sections: [
    { heading: 'Nucleus', points: ['Holds DNA', 'Controls the cell'] },
    { heading: 'Mitochondria', points: ['Aerobic respiration', 'Makes ATP'] },
    { heading: 'Ribosomes', points: ['Build proteins'] }
  ],
  callout: 'Plant cells add a cell wall, chloroplasts and a large vacuole.'
};
const DESIGN_MAP = {
  center: 'Cell',
  branches: [
    { label: 'Nucleus', link: 'contains', children: ['DNA', 'Nucleolus'] },
    { label: 'Ribosome', link: 'has', children: ['Makes proteins'] },
    { label: 'Membrane', children: ['Controls entry', 'Phospholipids'] }
  ],
  links: [{ from: 'DNA', to: 'Ribosome', label: 'codes for' }]
};
export const DESIGN_REPLY = [
  'Here is a short deck, a revision poster and a concept map.',
  '',
  ...[
    ['slides', DESIGN_DECK],
    ['poster', DESIGN_POSTER],
    ['map', DESIGN_MAP]
  ].flatMap(([kind, body]) => ['```' + kind, JSON.stringify(body), '```', ''])
].join('\n');

export const VISUALS_REPLY = [
  'The light reactions make ATP and NADPH; the Calvin cycle spends them to fix CO₂.',
  '',
  '```mermaid',
  'flowchart LR',
  '  L[Light] --> LR[Light reactions]',
  '  W[H₂O] --> LR',
  '  LR --> O[O₂]',
  '  LR -->|ATP, NADPH| CC[Calvin cycle]',
  '  C[CO₂] --> CC',
  '  CC --> G[Glucose]',
  '```',
  '',
  'Boiling point rises with chain length:',
  '',
  '```vega-lite',
  '{"title":"Boiling points of alkanes","data":{"values":[{"alkane":"Methane","bp":-162},{"alkane":"Ethane","bp":-89},{"alkane":"Propane","bp":-42},{"alkane":"Butane","bp":-1},{"alkane":"Pentane","bp":36},{"alkane":"Hexane","bp":69}]},"mark":"bar","encoding":{"x":{"field":"alkane","type":"nominal","sort":null,"title":null},"y":{"field":"bp","type":"quantitative","title":"°C"}}}',
  '```',
  '',
  'The derivative of sin x is cos x:',
  '',
  '```plot',
  '{"title":"sin x and its derivative","x":["-2pi","2pi"],"fns":["sin(x)","cos(x)"]}',
  '```',
  '',
  'And here is what you have due:',
  '',
  '```stats',
  '{"view":"forecast"}',
  '```'
].join('\n');

/** Text cut into small streamed deltas, so a block arrives over several chunks. */
const streamed = (text: string, size = 24) => {
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += size) {
    chunks.push(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text.slice(i, i + size) } }] })}\n\n`);
  }
  chunks.push('data: [DONE]\n\n');
  return chunks;
};

/** OpenAI-compatible SSE chunks for one reply carrying parallel tool calls. */
function toolCallChunks(calls: ReadonlyArray<{ id: string; name: string; args: Record<string, unknown> }>): string[] {
  return [
    ...calls.map((call, index) =>
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index, id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }] } }] })}\n\n`
    ),
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`,
    'data: [DONE]\n\n'
  ];
}

/** The whole study pack `mock-pack` saves, one step at a time. */
export const PACK = {
  folder: 'Mock pack',
  noteTitle: 'Mock pack notes',
  noteMarkdown: '# Mock pack notes\n\n- **Mitochondria**: makes ATP\n- **Ribosome**: makes proteins\n',
  setTitle: 'Mock pack cards',
  setCards: [
    { term: 'Mitochondria', definition: 'makes ATP' },
    { term: 'Ribosome', definition: 'makes proteins' }
  ],
  quizTitle: 'Mock pack quiz',
  quizQuestions: [{ prompt: 'What makes ATP?', choices: ['Mitochondria', 'Nucleus'], answer: 0, why: 'Mitochondria makes ATP.' }],
  reply: 'Your pack is ready.'
} as const;

/** Ten spelling questions for the robustness scenarios: the real-world trigger sent 10 and the app must save all 10. */
export const ROBUST_QUESTIONS = [
  { prompt: 'Which is spelt right?', choices: ['separate', 'seperate'], answer: 0, why: 'Separate has an "a" in the middle.' },
  { prompt: 'Which is spelt right?', choices: ['occured', 'occurred'], answer: 1, why: 'Occurred doubles the r.' },
  { prompt: 'Which is spelt right?', choices: ['neccessary', 'necessary'], answer: 1, why: 'Necessary has one c and two s letters.' },
  { prompt: 'Which is spelt right?', choices: ['definately', 'definitely'], answer: 1, why: 'Definitely ends in -itely.' },
  { prompt: 'Which is spelt right?', choices: ['accommodate', 'accomodate'], answer: 0, why: 'Accommodate has double c and double m.' },
  { prompt: 'Which is spelt right?', choices: ['goverment', 'government'], answer: 1, why: 'Government keeps the n.' },
  { prompt: 'Which is spelt right?', choices: ['enviroment', 'environment'], answer: 1, why: 'Environment ends in -ment with an n.' },
  { prompt: 'Which is spelt right?', choices: ['untill', 'until'], answer: 1, why: 'Until has one l at the end.' },
  { prompt: 'Which is spelt right?', choices: ['wich', 'which'], answer: 1, why: 'Which keeps the h after w.' },
  { prompt: 'Which is spelt right?', choices: ['beleive', 'believe'], answer: 1, why: 'Believe is i before e, after l.' }
] as const;

/** Like toolCallChunks, but the wire arguments are the raw string given (for double-encoded arguments). */
function toolCallRawChunks(calls: ReadonlyArray<{ id: string; name: string; rawArguments: string }>): string[] {
  return [
    ...calls.map((call, index) =>
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index, id: call.id, type: 'function', function: { name: call.name, arguments: call.rawArguments } }] } }] })}\n\n`
    ),
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`,
    'data: [DONE]\n\n'
  ];
}

/** One text delta SSE chunk, for multi-part slow replies. */
const textDelta = (content: string) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}\n\n`;

/** The folder id out of a tool-result message's JSON content, or null. */
function toolResultId(message: unknown): string | null {
  if (!message || typeof message !== 'object') return null;
  const content = (message as { content?: unknown }).content;
  if (typeof content !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(content);
    const id = parsed && typeof parsed === 'object' ? (parsed as { id?: unknown }).id : undefined;
    return typeof id === 'string' && id ? id : null;
  } catch {
    return null;
  }
}

function errorBody(status: number, key: string) {
  if (status === 401) return { error: { message: `Incorrect API key provided: ${key || 'none'}` } };
  return { error: { message: 'Rate limit reached for mock-model.' } };
}

/** Start the server on 127.0.0.1; port 0 picks a free one. */
export function startMockAiServer({ port = 0 }: { port?: number } = {}): Promise<MockAiServer> {
  const requests: MockRequest[] = [];
  const server = createServer((req, res) => {
    cors(res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/v1/models') {
      requests.push({ method: req.method, url: req.url, headers: req.headers });
      json(res, 200, { object: 'list', data: MODELS });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/health') {
      json(res, 200, { status: 'ok' });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/__requests') {
      // Test-only inspection: title, URL and body only; never the Authorization header.
      json(
        res,
        200,
        requests.map(({ method, url, body }) => ({ method, url, body }))
      );
      return;
    }
    if (req.method === 'POST' && url.pathname === '/__reset') {
      requests.length = 0;
      json(res, 200, { status: 'ok' });
      return;
    }
    if (req.method !== 'POST' || url.pathname !== '/v1/chat/completions') {
      json(res, 404, { error: { message: 'Not found' } });
      return;
    }

    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      let body: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(raw);
        body = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
      } catch {
        json(res, 400, { error: { message: 'Invalid JSON body' } });
        return;
      }
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      const key = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
      const model = typeof body?.model === 'string' ? body.model : '';

      if (model === 'mock-401' || model === 'mock-429') {
        const status = model === 'mock-401' ? 401 : 429;
        json(res, status, errorBody(status, key));
        return;
      }
      if (model === 'mock-delay') {
        sseHead(res);
        const chunks = textChunks();
        const timer = setTimeout(() => sendChunks(res, chunks, 25), 2_000);
        res.on('close', () => clearTimeout(timer));
        return;
      }
      if (model === 'mock-empty') {
        sseHead(res);
        sendChunks(res, textChunksFor(''), 2);
        return;
      }
      if (model === 'mock-cutoff') {
        sseHead(res);
        sendChunks(
          res,
          [
            `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '# Cells\n\n```cards\nMitochondria | makes ATP\nRibosome | makes pro' } }] })}\n\n`,
            `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'length' }] })}\n\n`,
            'data: [DONE]\n\n'
          ],
          2
        );
        return;
      }
      if (model === 'mock-visuals') {
        sseHead(res);
        sendChunks(res, streamed(VISUALS_REPLY), 15);
        return;
      }
      if (model === 'mock-design') {
        sseHead(res);
        // "hold the end": the whole reply is there, but it finishes only 2.5 s later.
        const chunks = streamed(DESIGN_REPLY);
        if (raw.includes('hold the end')) {
          res.write(chunks.slice(0, -1).join(''));
          const timer = setTimeout(() => res.end(chunks.at(-1)), 2_500);
          res.on('close', () => clearTimeout(timer));
          return;
        }
        sendChunks(res, chunks, 5);
        return;
      }
      if (model === 'mock-omni') {
        // Describe the input_audio parts of the last user message: format and WAV header.
        const messages = Array.isArray(body?.messages) ? (body.messages as { role?: string; content?: unknown }[]) : [];
        const last = [...messages].reverse().find((m) => m.role === 'user');
        const parts = Array.isArray(last?.content) ? (last.content as { type?: string; input_audio?: { data?: string; format?: string } }[]) : [];
        const clips = parts.filter((p) => p.type === 'input_audio' && p.input_audio);
        const described = clips.map((c) => {
          const bytes = Buffer.from(c.input_audio?.data ?? '', 'base64');
          return `${c.input_audio?.format} ${bytes.subarray(0, 4).toString('latin1')} ${bytes.readUInt32LE(24)} Hz, ${bytes.length} bytes`;
        });
        sseHead(res);
        sendChunks(res, streamed(clips.length ? `Heard ${clips.length} clip: ${described.join('; ')}.` : 'Heard no audio.'), 5);
        return;
      }
      if (/vision/.test(model) && JSON.stringify(body.messages ?? []).includes('Write out the text')) {
        // Reading a photo in the library out into text to study.
        sseHead(res);
        sendChunks(res, textChunksFor(CREATE_NOTES.trim()), 2);
        return;
      }
      if (model === 'mock-vision-create' || model === 'google/gemini-mock-create' || model === 'mock-omni-create') {
        // One-go make from a picture, clip or video link, as a chat reply:
        // notes with cards and quiz blocks, plus a transcript block when speech came in.
        const wire = JSON.stringify(body.messages ?? []);
        const hasSpeech = wire.includes('input_audio') || wire.includes('video_url');
        const text = [
          ...(hasSpeech ? ['```transcript\nMitochondria makes ATP. Ribosomes make proteins.\n```', ''] : []),
          CREATE_NOTES.trim(),
          '',
          '```cards',
          'What makes ATP? | Mitochondria.',
          '```',
          '',
          '```quiz',
          JSON.stringify({
            title: 'Cells',
            questions: [{ prompt: 'What makes ATP?', choices: ['Mitochondria', 'Ribosome'], answer: 0, why: 'Mitochondria makes ATP.' }]
          }),
          '```'
        ].join('\n');
        sseHead(res);
        sendChunks(res, textChunksFor(text), 2);
        return;
      }
      if (model === 'mock-vision-library') {
        // Folder first, then every note in it that holds pictures, then how many pictures arrived.
        const messages = (body.messages ?? []) as { role?: string; content?: unknown }[];
        const results = messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
        sseHead(res);
        if (!results.length) {
          const folderId = /\(id ([a-z0-9]+)\)/.exec(JSON.stringify(messages))?.[1];
          sendChunks(res, toolCallChunks([{ id: 'call_list', name: 'list_library', args: folderId ? { folderId } : {} }]), 2);
        } else if (results.length === 1) {
          const { notes } = JSON.parse(results[0] as string) as { notes: { id: string; pictures?: number }[] };
          sendChunks(res, toolCallChunks(notes.filter((n) => n.pictures).map((n, i) => ({ id: `call_read_${i}`, name: 'read_note', args: { noteId: n.id } }))), 2);
        } else {
          const seen = messages.flatMap((m) => (Array.isArray(m.content) ? (m.content as { type?: string }[]) : [])).filter((part) => part.type === 'image_url').length;
          sendChunks(res, textChunksFor(`I looked at ${seen} pictures in that folder.`), 2);
        }
        return;
      }
      if (model === 'mock-malformed') {
        sseHead(res);
        sendChunks(res, readJson('openai-malformed-arguments').chunks, 2);
        return;
      }
      if (model === 'mock-recall') {
        sseHead(res);
        sendChunks(res, readJson('recall-verdicts').chunks, 2);
        return;
      }
      if (model === 'mock-recall-bad') {
        sseHead(res);
        sendChunks(res, [`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '{"verdicts":[]}' } }] })}\n\ndata: [DONE]\n\n`], 2);
        return;
      }
      if (model === 'mock-memory') {
        sseHead(res);
        const messages = Array.isArray(body.messages) ? body.messages : [];
        const lastIsTool = messages.length > 0 && (messages[messages.length - 1] as { role?: unknown })?.role === 'tool';
        if (!lastIsTool) {
          sendChunks(
            res,
            toolCallChunks([
              {
                id: 'call_memory_1',
                name: 'memory',
                args: { action: 'add', target: 'user', content: 'Learner is studying cell biology and has an exam on 12 June' }
              }
            ]),
            2
          );
          return;
        }
        // Reflect the actual tool result. A cancelled or disabled operation
        // is not a successful save, even if the provider called an unoffered tool.
        const result = JSON.parse(String((messages[messages.length - 1] as { content?: unknown }).content ?? '{}'));
        sendChunks(res, textChunksFor(result.ok === true ? 'Saved to memory.' : 'Memory was not saved.'), 2);
        return;
      }
      if (model === 'mock-pack') {
        sseHead(res);
        const messages = Array.isArray(body.messages) ? body.messages : [];
        const results = messages.filter(
          (m) => Boolean(m) && typeof m === 'object' && (m as { role?: unknown }).role === 'tool'
        ) as Array<Record<string, unknown>>;
        const folderResult = results.find((m) => m.tool_call_id === 'call_pack_folder');
        if (!results.length) {
          sendChunks(res, toolCallChunks([{ id: 'call_pack_folder', name: 'create_folder', args: { name: PACK.folder } }]), 2);
          return;
        }
        const folderId = folderResult ? toolResultId(folderResult) : null;
        if (results.length === 1 && folderId) {
          sendChunks(
            res,
            toolCallChunks([
              { id: 'call_pack_note', name: 'create_note', args: { title: PACK.noteTitle, markdown: PACK.noteMarkdown, folderId } },
              { id: 'call_pack_set', name: 'create_set', args: { title: PACK.setTitle, cards: [...PACK.setCards], folderId } },
              { id: 'call_pack_quiz', name: 'create_quiz', args: { title: PACK.quizTitle, questions: [...PACK.quizQuestions], folderId } }
            ]),
            2
          );
          return;
        }
        sendChunks(res, textChunksFor(PACK.reply), 2);
        return;
      }
      if (model === 'mock-make') {
        sseHead(res);
        const messages = Array.isArray(body.messages) ? body.messages : [];
        const results = messages.filter(
          (m) => Boolean(m) && typeof m === 'object' && (m as { role?: unknown }).role === 'tool'
        ) as Array<Record<string, unknown>>;
        if (!results.length) {
          sendChunks(
            res,
            toolCallChunks([
              {
                id: 'call_make_packs',
                name: 'create_study_packs',
                args: {
                  packs: [
                    {
                      folder: { name: 'Energy basics' },
                      note: { title: 'Energy basics notes', markdown: `${EVERYTHING_REPLY.notes}\n\n## Memory tricks\n\n${EVERYTHING_REPLY.tricks}\n` },
                      set: { title: 'Energy basics cards', cards: EVERYTHING_REPLY.cards },
                      quiz: EVERYTHING_REPLY.quiz
                    }
                  ]
                }
              }
            ]),
            2
          );
          return;
        }
        if (results.length === 1) {
          sendChunks(
            res,
            toolCallChunks([
              {
                id: 'call_make_deck',
                name: 'create_presentation',
                args: { title: 'Energy basics slides', theme: EVERYTHING_REPLY.slides.theme, slides: EVERYTHING_REPLY.slides.slides }
              }
            ]),
            2
          );
          return;
        }
        sendChunks(
          res,
          textChunksFor('Made everything about energy basics: notes, flashcards and a quiz saved together in the Energy basics folder, plus a presentation.'),
          2
        );
        return;
      }
      if (model === 'mock-quickmake') {
        // One quick-make chip per conversation: the chip's own instruction
        // is in the last user message, so branch on its distinctive phrase.
        sseHead(res);
        const messages = Array.isArray(body.messages) ? body.messages : [];
        const results = messages.filter(
          (m) => Boolean(m) && typeof m === 'object' && (m as { role?: unknown }).role === 'tool'
        ) as Array<Record<string, unknown>>;
        const wire = JSON.stringify(messages);
        const lastUser = [...messages].reverse().find(
          (m) => Boolean(m) && typeof m === 'object' && (m as { role?: unknown }).role === 'user'
        );
        const userText = JSON.stringify(lastUser ?? '');
        const isEverything = wire.includes('complete study pack');
        if (!results.length) {
          if (isEverything) {
            sendChunks(
              res,
              toolCallChunks([
                {
                  id: 'call_quick_packs',
                  name: 'create_study_packs',
                  args: {
                    packs: [
                      {
                        folder: { name: 'Energy basics' },
                        note: { title: 'Energy basics notes', markdown: `${EVERYTHING_REPLY.notes}\n\n## Memory tricks\n\n${EVERYTHING_REPLY.tricks}\n` },
                        set: { title: 'Energy basics cards', cards: EVERYTHING_REPLY.cards },
                        quiz: EVERYTHING_REPLY.quiz
                      }
                    ]
                  }
                }
              ]),
              2
            );
            return;
          }
          if (wire.includes('Make 20 flashcards') || userText.includes('Make 10 flashcards')) {
            sendChunks(
              res,
              toolCallChunks([
                {
                  id: 'call_quick_set',
                  name: 'create_set',
                  args: {
                    title: 'Quickmake cards',
                    cards: [
                      { term: 'Mitochondria', definition: 'makes ATP' },
                      { term: 'Ribosome', definition: 'makes proteins' },
                      { term: 'Nucleus', definition: 'holds DNA' }
                    ]
                  }
                }
              ]),
              2
            );
            return;
          }
          if (wire.includes('saved quiz of 10')) {
            const questions = Array.from({ length: 10 }, (_, i) => ({
              prompt: `Quickmake question ${i + 1}: what makes ATP?`,
              choices: ['Mitochondria', 'Nucleus'],
              answer: 0,
              why: 'Mitochondria makes ATP.'
            }));
            sendChunks(res, toolCallChunks([{ id: 'call_quick_quiz', name: 'create_quiz', args: { title: 'Quickmake quiz', questions } }]), 2);
            return;
          }
          if (wire.includes('short memory tricks')) {
            sendChunks(
              res,
              toolCallChunks([
                {
                  id: 'call_quick_tricks',
                  name: 'create_note',
                  args: {
                    title: 'Memory tricks for cells',
                    markdown: '# Memory tricks for cells\n\n- **Mitochondria**: picture a tiny power station humming with ATP.\n- **Ribosome**: picture a chef reading a recipe (DNA) and cooking proteins.\n'
                  }
                }
              ]),
              2
            );
            return;
          }
          if (wire.includes('Write study notes in Markdown')) {
            sendChunks(
              res,
              toolCallChunks([
                {
                  id: 'call_quick_note',
                  name: 'create_note',
                  args: { title: 'Quickmake notes', markdown: '# Quickmake notes\n\n- **Mitochondria**: makes ATP\n- **Ribosome**: makes proteins\n' }
                }
              ]),
              2
            );
            return;
          }
          if (wire.includes('Make a presentation of 6 to 10 slides')) {
            sendChunks(
              res,
              toolCallChunks([
                {
                  id: 'call_quick_deck',
                  name: 'create_presentation',
                  args: {
                    title: 'Quickmake slides',
                    theme: 'ocean',
                    slides: [
                      { title: 'Quickmake slides', subtitle: 'Made by the Slides chip', points: [], body: '', quote: '', by: '', big: '', visual: '', notes: 'Welcome.' },
                      { title: 'Mitochondria', subtitle: '', points: ['Makes ATP'], body: '', quote: '', by: '', big: '', visual: '', notes: 'Power station.' }
                    ]
                  }
                }
              ]),
              2
            );
            return;
          }
          sendChunks(res, textChunksFor('Tell me a topic and I will make it.'), 2);
          return;
        }
        const hasDeck = results.some((m) => String(m.tool_call_id ?? '') === 'call_quick_deck');
        if (isEverything && results.length === 1 && !hasDeck) {
          sendChunks(
            res,
            toolCallChunks([
              {
                id: 'call_quick_deck',
                name: 'create_presentation',
                args: { title: 'Energy basics slides', theme: EVERYTHING_REPLY.slides.theme, slides: EVERYTHING_REPLY.slides.slides }
              }
            ]),
            2
          );
          return;
        }
        sendChunks(res, textChunksFor('Done — saved through tools. Open it from the card above.'), 2);
        return;
      }
      if (model === 'mock-chatux' || model === 'mock-chatux-slow') {
        // Chat UX flow: reason, call list_sets, then reply with a playable
        // quiz (one chart question) and tappable choices. Tapping a choice
        // sends it as the next user message; answer that with plain text.
        const messages = (Array.isArray(body.messages) ? body.messages : []).filter(
          (m): m is Record<string, unknown> => Boolean(m) && typeof m === 'object'
        );
        const lastUser = [...messages].reverse().find((m) => m.role === 'user');
        const lastUserText = typeof lastUser?.content === 'string' ? lastUser.content : '';
        const hasToolResult = messages.some((m) => m.role === 'tool');
        if (hasToolResult && lastUserText.includes('Make 10 flashcards')) {
          sseHead(res);
          sendChunks(res, textChunksFor('Here are your flashcards — ten cells cards, saved as a set.'), 2);
          return;
        }
        if (hasToolResult) {
          const quiz = {
            title: 'Cells check',
            questions: [
              { prompt: 'What makes ATP?', choices: ['Mitochondria', 'Nucleus'], answer: 0, why: 'Mitochondria make ATP.' },
              {
                prompt: 'Read the chart: what is y at x=3?\n\n```plot\n{"title": "squares", "fns": ["x^2"]}\n```',
                choices: ['9', '6', '3'],
                answer: 0,
                why: '3 squared is 9.'
              }
            ]
          };
          const reply = [
            'Mitochondria make ATP for the cell. Try these:',
            '',
            '```quiz',
            JSON.stringify(quiz),
            '```',
            '',
            '```choices',
            JSON.stringify(['Make 10 flashcards', 'Quiz me again']),
            '```'
          ].join('\n');
          const sendReply = () => {
            sseHead(res);
            sendChunks(res, textChunksFor(reply), 2);
          };
          // The slow variant holds the reply so screenshots can catch the
          // work log mid-run (spinner row, ticking header).
          if (model === 'mock-chatux-slow') setTimeout(sendReply, 2500);
          else sendReply();
          return;
        }
        sseHead(res);
        sendChunks(
          res,
          [
            `data: ${JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: 'The learner wants cells help. I will check their sets first.' } }] })}\n\n`,
            ...toolCallChunks([{ id: 'call_chatux_sets', name: 'list_sets', args: {} }])
          ],
          2
        );
        return;
      }
      if (model === 'mock-citations') {
        // One quote from the seeded Photosynthesis note (helpers.ts) and one invented.
        sseHead(res);
        sendChunks(
          res,
          textChunksFor(
            'Chlorophyll absorbs sunlight to drive photosynthesis. [[cite:Chlorophyll: absorbs sunlight]] Glucose stores the energy captured this way. [[cite:Penguins photosynthesise by moonlight in winter]]'
          ),
          2
        );
        return;
      }
      if (model === 'mock-rubric') {
        sseHead(res);
        sendChunks(
          res,
          textChunksFor(
            JSON.stringify({
              marks: [
                { criterion: 'c1', verdict: 'strong', evidence: 'a clear opening claim', suggestion: 'Keep the claim, then support it.' },
                { criterion: 'c2', verdict: 'developing', evidence: 'only one example given', suggestion: 'Add a second example.' }
              ]
            })
          ),
          2
        );
        return;
      }
      if (model === 'mock-robust-stringified' || model === 'mock-robust-whole' || model === 'mock-robust-retry' || model === 'mock-robust-slow') {
        sseHead(res);
        const messages = Array.isArray(body.messages) ? body.messages : [];
        const toolResults = messages.filter(
          (m) => Boolean(m) && typeof m === 'object' && (m as { role?: unknown }).role === 'tool'
        ) as Array<Record<string, unknown>>;

        if (model === 'mock-robust-stringified') {
          if (!toolResults.length) {
            // The shape some providers send: questions as one JSON string, and
            // inside it each choices as a JSON string and each answer numeric text.
            const questions = ROBUST_QUESTIONS.map((q) => ({ prompt: q.prompt, choices: JSON.stringify(q.choices), answer: String(q.answer), why: q.why }));
            sendChunks(res, toolCallChunks([{ id: 'call_robust_stringified', name: 'create_quiz', args: { title: 'Spelling check', questions: JSON.stringify(questions) } }]), 2);
            return;
          }
          sendChunks(res, textChunksFor('Saved your spelling quiz with 10 questions.'), 2);
          return;
        }

        if (model === 'mock-robust-whole') {
          if (!toolResults.length) {
            // The whole arguments object arrives as one JSON-encoded string
            // (double-encoded on the wire), a shape prepareCall must unwrap.
            const whole = JSON.stringify({ title: 'Whole args quiz', questions: ROBUST_QUESTIONS });
            sendChunks(res, toolCallRawChunks([{ id: 'call_robust_whole', name: 'create_quiz', rawArguments: JSON.stringify(whole) }]), 2);
            return;
          }
          sendChunks(res, textChunksFor('Saved your whole-args quiz with 10 questions.'), 2);
          return;
        }

        if (model === 'mock-robust-retry') {
          if (!toolResults.length) {
            // Invalid on purpose: a plain string where the questions array belongs.
            sendChunks(res, toolCallChunks([{ id: 'call_robust_invalid', name: 'create_quiz', args: { title: 'Spelling retry quiz', questions: 'ten spelling questions' } }]), 2);
            return;
          }
          if (toolResults.length === 1) {
            // Whatever shape complaint came back, resend the same 10 questions properly shaped.
            sendChunks(
              res,
              toolCallChunks([{ id: 'call_robust_fixed', name: 'create_quiz', args: { title: 'Spelling retry quiz', questions: [...ROBUST_QUESTIONS] } }]),
              2
            );
            return;
          }
          sendChunks(res, textChunksFor('Fixed the shape and saved all 10 questions.'), 2);
          return;
        }

        // mock-robust-slow: save a set, then write slowly in spaced chunks.
        if (!toolResults.length) {
          sendChunks(
            res,
            toolCallChunks([
              {
                id: 'call_robust_slow_set',
                name: 'create_set',
                args: {
                  title: 'Slow reply set',
                  cards: [
                    { term: 'Mitochondria', definition: 'makes ATP' },
                    { term: 'Ribosome', definition: 'makes proteins' }
                  ]
                }
              }
            ]),
            2
          );
          return;
        }
        sendChunks(
          res,
          [textDelta('Set saved. Still writing '), textDelta('the explanation for you — '), textDelta('opening it should not stop this reply. '), textDelta('All done now.'), 'data: [DONE]\n\n'],
          900
        );
        return;
      }
      if (model === 'mock-tool') {
        sseHead(res);
        const messages = Array.isArray(body.messages) ? body.messages : [];
        const hasToolResult = messages.some((m) => Boolean(m) && typeof m === 'object' && (m as { role?: unknown }).role === 'tool');
        sendChunks(res, hasToolResult ? textChunks() : readJson('openai-tool-split').chunks, 2);
        return;
      }
      sseHead(res);
      sendChunks(res, textChunks(), 2);
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Mock AI server has no TCP address'));
        return;
      }
      resolve({
        server,
        port: address.port,
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
        requests,
        close: () => new Promise((done) => server.close(() => done()))
      });
    });
  });
}

// Running this file directly starts a fixed-port server for Playwright.
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const at = process.argv.indexOf('--port');
  const port = at >= 0 ? Number(process.argv[at + 1]) : 4319;
  const started = await startMockAiServer({ port });
  console.log(`Mock AI server: ${started.baseUrl}`);
  const stop = async () => {
    await started.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
