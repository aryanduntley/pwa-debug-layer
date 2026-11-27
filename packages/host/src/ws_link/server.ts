/**
 * The host's WebSocket link: an HTTP server on 127.0.0.1 that upgrades
 * requests on WS_LINK_PATH from a pwa-debug extension and hands each socket
 * to the IPC server as one more connection (same envelopes as native
 * messaging). Used where native messaging is unavailable — Android browsers
 * reach it through `adb reverse`.
 *
 * Only extension origins the caller allows are accepted (any web page could
 * otherwise open a socket to localhost). The extension id comes from the
 * Origin header and overrides whatever the register frame claims.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WS_LINK_PATH } from '@pwa-debug/shared';
import { parseIpcEnvelope, type IpcEnvelope } from '../mcp/ipc/envelope.js';
import type { IpcChannel, IpcChannelHandle } from '../mcp/ipc/ipc_server.js';
import {
  acceptKeyFor,
  createWsDecoder,
  encodeClose,
  encodeFrame,
  encodeText,
  OPCODE,
} from './frames.js';

export type WsLinkServerOptions = {
  readonly port: number;
  /** Extension id for an allowed Origin (chrome-extension://<id>), else null. */
  readonly allowOrigin: (origin: string) => Promise<string | null>;
  readonly attachChannel: (channel: IpcChannel) => IpcChannelHandle;
  readonly log?: (line: string) => void;
};

export type WsLinkServer = {
  readonly port: number;
  readonly connectionCount: () => number;
  readonly close: () => Promise<void>;
};

/** Pure: the extension id in a chrome-extension:// origin, else null. */
export const extensionIdOfOrigin = (origin: string | undefined): string | null => {
  const m = /^chrome-extension:\/\/([a-p]{32})\/?$/.exec(origin ?? '');
  return m?.[1] ?? null;
};

/**
 * Pure: the envelope to hand the IPC server for an incoming register frame —
 * the Origin-derived id replaces the claimed one; the instance id is kept.
 */
export const registerFromOrigin = (env: IpcEnvelope, originId: string): IpcEnvelope =>
  env.type === 'register'
    ? Object.freeze({ ...env, extensionId: originId })
    : env;

const reject = (socket: Duplex, status: string): void => {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
};

export const startWsLinkServer = async (opts: WsLinkServerOptions): Promise<WsLinkServer> => {
  const log = opts.log ?? (() => undefined);
  const sockets = new Set<Duplex>();
  const server: Server = createServer((_req, res) => {
    res.writeHead(426, { 'content-type': 'text/plain' }).end('pwa-debug WebSocket link: upgrade required\n');
  });

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    void (async () => {
      const key = req.headers['sec-websocket-key'];
      const isUpgrade =
        req.url?.split('?')[0] === WS_LINK_PATH &&
        String(req.headers.upgrade ?? '').toLowerCase() === 'websocket' &&
        typeof key === 'string';
      if (!isUpgrade) return reject(socket, '400 Bad Request');
      const originId = await opts.allowOrigin(String(req.headers.origin ?? '')).catch(() => null);
      if (originId === null) {
        log(`ws link: refused origin ${String(req.headers.origin ?? '(none)')}`);
        return reject(socket, '403 Forbidden');
      }
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${acceptKeyFor(key as string)}\r\n\r\n`,
      );
      sockets.add(socket);
      log(`ws link: connected ${originId}`);

      let open = true;
      const shut = (code: number, reason: string): void => {
        if (!open) return;
        open = false;
        try {
          socket.write(encodeClose(code, reason));
        } catch {
          /* already gone */
        }
        socket.end();
      };
      const handle = opts.attachChannel(
        Object.freeze({
          send: (env: IpcEnvelope) => {
            if (!open) throw new Error('ws link: socket closed');
            socket.write(encodeText(JSON.stringify(env)));
          },
          destroy: () => shut(1000, 'replaced'),
        }),
      );
      const decoder = createWsDecoder();
      const onData = (chunk: Buffer): void => {
        const r = decoder.push(chunk);
        if (!r.ok) return shut(1002, r.error);
        for (const m of r.messages) {
          if (m.kind === 'ping') socket.write(encodeFrame(OPCODE.pong, m.data));
          else if (m.kind === 'close') shut(1000, 'bye');
          else if (m.kind === 'text') {
            let env: IpcEnvelope;
            try {
              env = parseIpcEnvelope(JSON.parse(m.text));
            } catch (err) {
              return shut(1007, `bad envelope: ${(err as Error).message}`.slice(0, 120));
            }
            handle.receive(registerFromOrigin(env, originId));
          }
        }
      };
      socket.on('data', onData);
      socket.on('close', () => {
        open = false;
        sockets.delete(socket);
        handle.closed();
      });
      socket.on('error', () => {
        // 'close' follows
      });
      if (head.length > 0) onData(head);
    })();
  });

  await new Promise<void>((resolve, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(opts.port, '127.0.0.1', () => {
      server.off('error', rejectListen);
      resolve();
    });
  });

  const close = async (): Promise<void> => {
    for (const s of sockets) s.destroy();
    sockets.clear();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };

  return Object.freeze({ port: opts.port, connectionCount: () => sockets.size, close });
};
