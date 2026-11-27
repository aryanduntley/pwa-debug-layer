// Multi-persona chat fixture for pwa-debug's multi-session testing.
//
// Several personas (each in its own named browser profile) open
// http://127.0.0.1:5180/?as=<name>; a message one of them POSTs to /send is
// fanned out to every open page over Server-Sent Events (/events). No
// dependencies, in-memory only, bound to 127.0.0.1.
//
//   node examples/multi-persona-chat/server.mjs [port]
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const MAX_TEXT = 500;
const NAME_RE = /^[A-Za-z0-9_-]{1,32}$/;

/** Validate a POST /send body: { from, text } with a persona-shaped name. */
export const parseMessage = (raw) => {
  let v;
  try {
    v = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'body is not JSON' };
  }
  if (v === null || typeof v !== 'object') return { ok: false, error: 'body must be an object' };
  if (typeof v.from !== 'string' || !NAME_RE.test(v.from)) return { ok: false, error: 'from must match [A-Za-z0-9_-]{1,32}' };
  if (typeof v.text !== 'string' || v.text.length === 0 || v.text.length > MAX_TEXT) {
    return { ok: false, error: `text must be 1-${MAX_TEXT} chars` };
  }
  return { ok: true, value: Object.freeze({ from: v.from, text: v.text }) };
};

/** One SSE frame. */
export const sseFrame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/** Pure state transition: append a message (keeps the last 200). */
export const withMessage = (state, msg) =>
  Object.freeze({ ...state, messages: Object.freeze([...state.messages, msg]).slice(-200) });

const readBody = (req) =>
  new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
      if (body.length > 10_000) req.destroy();
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });

export const startServer = async (port) => {
  const here = dirname(fileURLToPath(import.meta.url));
  const page = await readFile(join(here, 'index.html'), 'utf8');
  let state = Object.freeze({ messages: Object.freeze([]), nextId: 1 });
  const streams = new Map(); // response -> persona name

  const broadcast = (event, data) => {
    for (const res of streams.keys()) res.write(sseFrame(event, data));
  };
  const online = () => [...new Set(streams.values())].sort();

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(page);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/events') {
      const who = url.searchParams.get('as') ?? 'anonymous';
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      });
      streams.set(res, NAME_RE.test(who) ? who : 'anonymous');
      res.write(sseFrame('history', state.messages));
      broadcast('presence', online());
      req.on('close', () => {
        streams.delete(res);
        broadcast('presence', online());
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/send') {
      const parsed = parseMessage(await readBody(req));
      if (!parsed.ok) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: parsed.error }));
        return;
      }
      const msg = Object.freeze({ id: state.nextId, ...parsed.value, ts: Date.now() });
      state = Object.freeze({ ...withMessage(state, msg), nextId: state.nextId + 1 });
      broadcast('message', msg);
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify(msg));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/state') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ online: online(), messages: state.messages }));
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return server;
};

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.argv[2] ?? 5180);
  await startServer(port);
  process.stdout.write(`multi-persona-chat on http://127.0.0.1:${port}/?as=<name>\n`);
}
