import { unlink } from 'node:fs/promises';
import {
  createConnection,
  createServer,
  type Server,
  type Socket,
} from 'node:net';
import {
  createIpcFrameReader,
  encodeIpcEnvelope,
  type IpcEnvelope,
  type IpcEventEnvelope,
  type IpcRequestEnvelope,
  type IpcResponseEnvelope,
} from './envelope.js';
import { connectionIdOf } from './connection_id.js';

export type IpcConnectionInfo = {
  /**
   * The connection key: the bare extension id for a legacy extension, or
   * `<extensionId>#<instanceId>` when the extension sent a per-profile
   * instance id (see connection_id.ts). Kept under its historical name.
   */
  readonly extensionId: string;
  readonly instanceId?: string;
  readonly connectedAt: number;
  readonly lastSeenAt: number;
};

export type IpcSendResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: string };

export type IpcServerOptions = {
  readonly socketPath: string;
  /**
   * Additional unix socket paths to listen on, all feeding the SAME
   * connection-id-keyed map. Used for snap confinement: a
   * snap-spawned relay can only connect() to a socket under
   * ~/snap/<pkg>/common/, so the host binds one there per installed snap in
   * addition to the canonical socketPath (native/flatpak). Empty/omitted on
   * platforms or installs without confined snaps.
   */
  readonly extraSocketPaths?: readonly string[];
  readonly onRegister?: (info: IpcConnectionInfo) => void;
  readonly onRequest?: (extensionId: string, env: IpcRequestEnvelope) => void;
  readonly onEvent?: (extensionId: string, env: IpcEventEnvelope) => void;
  readonly onDisconnect?: (extensionId: string) => void;
  readonly defaultRequestTimeoutMs?: number;
};

export type IpcServer = {
  readonly close: () => Promise<void>;
  readonly sendTo: (extensionId: string, env: IpcEnvelope) => IpcSendResult;
  readonly request: (
    extensionId: string,
    env: IpcRequestEnvelope,
    opts?: { readonly timeoutMs?: number },
  ) => Promise<IpcResponseEnvelope>;
  readonly listConnections: () => readonly IpcConnectionInfo[];
  /**
   * Add a connection that arrives some other way than the unix sockets (the
   * WebSocket link). It registers and exchanges envelopes exactly like an NMH.
   */
  readonly attachChannel: (channel: IpcChannel) => IpcChannelHandle;
};

/**
 * One connection's transport, whatever carries it: an NMH unix socket or the
 * WebSocket link. send may throw; destroy closes it.
 */
export type IpcChannel = {
  readonly send: (env: IpcEnvelope) => void;
  readonly destroy: () => void;
};

/** What a channel's owner feeds back into the server. */
export type IpcChannelHandle = {
  readonly receive: (env: IpcEnvelope) => void;
  readonly closed: () => void;
};

type Conn = {
  readonly extensionId: string;
  readonly instanceId?: string;
  readonly channel: IpcChannel;
  readonly connectedAt: number;
  lastSeenAt: number;
};

type Pending = {
  readonly extensionId: string;
  readonly resolve: (env: IpcResponseEnvelope) => void;
  readonly reject: (err: Error) => void;
  readonly timeoutHandle: NodeJS.Timeout;
};

const DEFAULT_TIMEOUT_MS = 5000;

const snapshotConn = (c: Conn): IpcConnectionInfo =>
  Object.freeze({
    extensionId: c.extensionId,
    ...(c.instanceId !== undefined && { instanceId: c.instanceId }),
    connectedAt: c.connectedAt,
    lastSeenAt: c.lastSeenAt,
  });

// Probe whether a unix socket path has a live listener. Resolves 'live' if a
// connection is accepted, 'stale' if the path refuses connection (ECONNREFUSED)
// or is gone (ENOENT) — i.e. an orphaned socket file left behind by a host that
// was hard-killed (SIGKILL / terminal close / crash) before close() could
// unlink it. Used to decide whether an EADDRINUSE bind failure is a genuine
// conflict (another host is up) or a reclaimable stale file.
const probeSocketLiveness = (path: string): Promise<'live' | 'stale'> =>
  new Promise((resolve) => {
    const probe = createConnection(path);
    const settle = (result: 'live' | 'stale'): void => {
      probe.destroy();
      resolve(result);
    };
    probe.once('connect', () => settle('live'));
    probe.once('error', () => settle('stale'));
  });

export const createIpcServer = async (
  opts: IpcServerOptions,
): Promise<IpcServer> => {
  const connections = new Map<string, Conn>();
  const pending = new Map<string, Pending>();
  const defaultTimeout = opts.defaultRequestTimeoutMs ?? DEFAULT_TIMEOUT_MS;

  const rejectPendingFor = (extensionId: string, reason: string): void => {
    for (const [reqId, p] of pending) {
      if (p.extensionId === extensionId) {
        clearTimeout(p.timeoutHandle);
        pending.delete(reqId);
        p.reject(new Error(reason));
      }
    }
  };

  const attachChannel = (channel: IpcChannel): IpcChannelHandle => {
    let registeredId: string | null = null;

    const receive = (env: IpcEnvelope): void => {
      if (env.type === 'register') {
        if (registeredId !== null) return;
        // Keyed per browser profile when the extension sent an instanceId,
        // so two browsers loading the same extension id coexist. The same
        // key re-registering (that profile's SW restarted) replaces.
        const connId = connectionIdOf(env.extensionId, env.instanceId);
        const prior = connections.get(connId);
        if (prior) {
          connections.delete(connId);
          rejectPendingFor(connId, `ipc server: connection replaced for ${connId}`);
          prior.channel.destroy();
        }
        registeredId = connId;
        const now = Date.now();
        const conn: Conn = {
          extensionId: connId,
          ...(env.instanceId !== undefined && { instanceId: env.instanceId }),
          channel,
          connectedAt: now,
          lastSeenAt: now,
        };
        connections.set(connId, conn);
        opts.onRegister?.(snapshotConn(conn));
        return;
      }
      if (registeredId === null) {
        channel.destroy();
        return;
      }
      const conn = connections.get(registeredId);
      if (!conn) return;
      conn.lastSeenAt = Date.now();
      if (env.type === 'response') {
        const p = pending.get(env.requestId);
        if (p && p.extensionId === registeredId) {
          clearTimeout(p.timeoutHandle);
          pending.delete(env.requestId);
          p.resolve(env);
        }
      } else if (env.type === 'request') {
        opts.onRequest?.(registeredId, env);
      } else if (env.type === 'event') {
        opts.onEvent?.(registeredId, env);
      }
    };

    const closed = (): void => {
      if (registeredId === null) return;
      const conn = connections.get(registeredId);
      if (conn && conn.channel === channel) {
        connections.delete(registeredId);
        rejectPendingFor(registeredId, `ipc server: connection closed for ${registeredId}`);
        opts.onDisconnect?.(registeredId);
      }
    };

    return Object.freeze({ receive, closed });
  };

  const handleSocket = (socket: Socket): void => {
    const reader = createIpcFrameReader();
    const handle = attachChannel(
      Object.freeze({
        send: (env: IpcEnvelope) => {
          socket.write(encodeIpcEnvelope(env));
        },
        destroy: () => {
          socket.destroy();
        },
      }),
    );
    socket.on('data', (chunk: Buffer) => {
      let envelopes: readonly IpcEnvelope[];
      try {
        envelopes = reader.push(chunk);
      } catch (err) {
        socket.destroy(err as Error);
        return;
      }
      for (const env of envelopes) handle.receive(env);
    });
    socket.on('close', () => handle.closed());
    socket.on('error', () => {
      // 'close' will follow; intentional no-op to avoid uncaught error events.
    });
  };

  const socketPaths = [opts.socketPath, ...(opts.extraSocketPaths ?? [])];
  const servers: Server[] = socketPaths.map(() => createServer(handleSocket));

  const listenOne = (server: Server, path: string): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      const attempt = (recovered: boolean): void => {
        const onError = (err: NodeJS.ErrnoException): void => {
          const recoverable =
            err.code === 'EADDRINUSE' &&
            !recovered &&
            process.platform !== 'win32';
          if (!recoverable) {
            reject(err);
            return;
          }
          // A prior host may have been hard-killed without unlinking its socket.
          // Probe before clobbering: only reclaim a path nothing is listening on
          // — never unlink out from under a host that is genuinely up.
          void probeSocketLiveness(path).then(async (liveness) => {
            if (liveness === 'live') {
              reject(
                new Error(
                  `ipc server: another pwa-debug host is already listening on ${path}`,
                ),
              );
              return;
            }
            try {
              await unlink(path);
            } catch {
              // already gone — fine, just retry the bind
            }
            attempt(true);
          });
        };
        server.once('error', onError);
        server.listen(path, () => {
          server.off('error', onError);
          resolve();
        });
      };
      attempt(false);
    });

  await Promise.all(servers.map((s, i) => listenOne(s, socketPaths[i] as string)));

  const sendTo = (extensionId: string, env: IpcEnvelope): IpcSendResult => {
    const conn = connections.get(extensionId);
    if (!conn) {
      return Object.freeze({
        ok: false as const,
        error: `no connected NMH for ${extensionId}`,
      });
    }
    try {
      conn.channel.send(env);
      return Object.freeze({ ok: true as const });
    } catch (err) {
      return Object.freeze({
        ok: false as const,
        error: (err as Error).message,
      });
    }
  };

  const request = (
    extensionId: string,
    env: IpcRequestEnvelope,
    o?: { readonly timeoutMs?: number },
  ): Promise<IpcResponseEnvelope> => {
    const timeoutMs = o?.timeoutMs ?? defaultTimeout;
    return new Promise<IpcResponseEnvelope>((resolve, reject) => {
      if (pending.has(env.requestId)) {
        reject(
          new Error(`ipc server: duplicate requestId ${env.requestId}`),
        );
        return;
      }
      const sendResult = sendTo(extensionId, env);
      if (!sendResult.ok) {
        reject(new Error(sendResult.error));
        return;
      }
      const timeoutHandle = setTimeout(() => {
        pending.delete(env.requestId);
        reject(
          new Error(
            `ipc server: request ${env.requestId} timed out after ${timeoutMs}ms`,
          ),
        );
      }, timeoutMs);
      pending.set(
        env.requestId,
        Object.freeze({ extensionId, resolve, reject, timeoutHandle }),
      );
    });
  };

  const listConnections = (): readonly IpcConnectionInfo[] =>
    Object.freeze(Array.from(connections.values(), snapshotConn));

  const close = async (): Promise<void> => {
    for (const [, p] of pending) {
      clearTimeout(p.timeoutHandle);
      p.reject(new Error('ipc server: closed'));
    }
    pending.clear();
    for (const conn of connections.values()) {
      conn.channel.destroy();
    }
    connections.clear();
    await Promise.all(
      servers.map(
        (s) =>
          new Promise<void>((resolve, reject) => {
            s.close((err) => (err ? reject(err) : resolve()));
          }),
      ),
    );
    if (process.platform !== 'win32') {
      await Promise.all(
        socketPaths.map(async (p) => {
          try {
            await unlink(p);
          } catch {
            // socket file may already be gone
          }
        }),
      );
    }
  };

  return Object.freeze({ close, sendTo, request, listConnections, attachChannel });
};
