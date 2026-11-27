import { connect, type Socket } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  acceptKeyFor,
  createWsDecoder,
  encodeText,
  OPCODE,
} from '../../src/ws_link/frames.js';
import {
  extensionIdOfOrigin,
  registerFromOrigin,
  startWsLinkServer,
  type WsLinkServer,
} from '../../src/ws_link/server.js';
import { createIpcServer, type IpcServer } from '../../src/mcp/ipc/ipc_server.js';

/** A client frame (masked, as RFC 6455 requires from clients). */
const clientFrame = (opcode: number, payload: Buffer, fin = true): Buffer => {
  const mask = Buffer.from([1, 2, 3, 4]);
  const masked = Buffer.from(payload.map((b, i) => b ^ mask[i % 4]!));
  const len = payload.length;
  const head =
    len < 126
      ? Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | len])
      : Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | 126, len >> 8, len & 0xff]);
  return Buffer.concat([head, mask, masked]);
};

describe('ws frames', () => {
  it('computes the RFC 6455 sample accept key', () => {
    expect(acceptKeyFor('dGhlIHNhbXBsZSBub25jZQ==')).toBe('s3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
  });

  it('decodes masked text, joins fragments, handles split chunks', () => {
    const d = createWsDecoder();
    const whole = clientFrame(OPCODE.text, Buffer.from('hello'));
    expect(d.push(whole.subarray(0, 3))).toEqual({ ok: true, messages: [] });
    expect(d.push(whole.subarray(3))).toEqual({ ok: true, messages: [{ kind: 'text', text: 'hello' }] });
    const parts = Buffer.concat([
      clientFrame(OPCODE.text, Buffer.from('he'), false),
      clientFrame(OPCODE.continuation, Buffer.from('llo')),
    ]);
    expect(d.push(parts)).toEqual({ ok: true, messages: [{ kind: 'text', text: 'hello' }] });
  });

  it('decodes 16-bit lengths and control frames', () => {
    const d = createWsDecoder();
    const big = 'x'.repeat(300);
    const r = d.push(Buffer.concat([clientFrame(OPCODE.text, Buffer.from(big)), clientFrame(OPCODE.ping, Buffer.from('p'))]));
    expect(r.ok && r.messages.map((m) => m.kind)).toEqual(['text', 'ping']);
  });

  it('rejects unmasked client frames', () => {
    expect(createWsDecoder().push(encodeText('x')).ok).toBe(false);
  });
});

describe('ws link origin rules', () => {
  const id = 'hbfmkcdpaobbhkknplcbihmfcicfcbod';
  it('reads the extension id from the origin', () => {
    expect(extensionIdOfOrigin(`chrome-extension://${id}`)).toBe(id);
    expect(extensionIdOfOrigin('https://evil.example')).toBeNull();
    expect(extensionIdOfOrigin(undefined)).toBeNull();
  });
  it('forces the origin id onto the register frame, keeping the instance id', () => {
    expect(registerFromOrigin({ type: 'register', extensionId: 'spoof', instanceId: 'i1' }, id)).toEqual({
      type: 'register',
      extensionId: id,
      instanceId: 'i1',
    });
  });
});

describe('ws link server + ipc server', () => {
  const id = 'hbfmkcdpaobbhkknplcbihmfcicfcbod';
  let dir: string;
  let ipc: IpcServer | null = null;
  let link: WsLinkServer | null = null;
  const sockets: Socket[] = [];
  afterEach(async () => {
    for (const s of sockets) s.destroy();
    await link?.close();
    await ipc?.close();
    link = null;
    ipc = null;
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  const handshake = (port: number, origin: string): Promise<{ socket: Socket; status: string; rest: Buffer }> =>
    new Promise((resolve, reject) => {
      const socket = connect(port, '127.0.0.1');
      sockets.push(socket);
      let buf = Buffer.alloc(0);
      socket.on('data', function onData(chunk) {
        buf = Buffer.concat([buf, chunk]);
        const end = buf.indexOf('\r\n\r\n');
        if (end === -1) return;
        socket.off('data', onData);
        resolve({ socket, status: buf.subarray(0, end).toString().split('\r\n')[0]!, rest: buf.subarray(end + 4) });
      });
      socket.on('error', reject);
      socket.write(
        `GET /pwa-debug-link HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
          `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nOrigin: ${origin}\r\n\r\n`,
      );
    });


  it('refuses an unregistered origin', async () => {
    dir = await mkdtemp(join(tmpdir(), 'wslink-'));
    ipc = await createIpcServer({ socketPath: join(dir, 'ipc.sock') });
    link = await startWsLinkServer({ port: 47391, allowOrigin: async () => null, attachChannel: ipc.attachChannel });
    const r = await handshake(47391, 'https://evil.example');
    expect(r.status).toMatch(/403/);
  });

  it('registers an extension over the link and round-trips a request', async () => {
    dir = await mkdtemp(join(tmpdir(), 'wslink-'));
    ipc = await createIpcServer({ socketPath: join(dir, 'ipc.sock') });
    link = await startWsLinkServer({
      port: 47392,
      allowOrigin: async (o) => (extensionIdOfOrigin(o) === id ? id : null),
      attachChannel: ipc.attachChannel,
    });
    const { socket, status } = await handshake(47392, `chrome-extension://${id}`);
    expect(status).toMatch(/101/);
    socket.write(clientFrame(OPCODE.text, Buffer.from(JSON.stringify({ type: 'register', extensionId: 'spoof', instanceId: 'bare1' }))));
    const start = Date.now();
    while (ipc.listConnections().length === 0 && Date.now() - start < 1000) await new Promise((r) => setTimeout(r, 5));
    expect(ipc.listConnections().map((c) => c.extensionId)).toEqual([`${id}#bare1`]);

    // host -> extension request, extension -> host response
    const decoder = createWsDecoder();
    socket.on('data', (chunk: Buffer) => {
      // server frames are unmasked: re-mask so the client-side decoder accepts them
      const r = decoder.push(Buffer.concat([chunk.subarray(0, 1), Buffer.from([chunk[1]! | 0x80]), Buffer.alloc(4), chunk.subarray(2)]));
      if (!r.ok) return;
      for (const m of r.messages) {
        if (m.kind !== 'text') continue;
        const env = JSON.parse(m.text) as { type: string; requestId?: string };
        if (env.type === 'request') {
          socket.write(clientFrame(OPCODE.text, Buffer.from(JSON.stringify({ type: 'response', requestId: env.requestId, payload: { pong: true } }))));
        }
      }
    });
    const res = await ipc.request(`${id}#bare1`, { type: 'request', requestId: 'r1', tool: 'session_ping' });
    expect(res.payload).toEqual({ pong: true });
  });
});
