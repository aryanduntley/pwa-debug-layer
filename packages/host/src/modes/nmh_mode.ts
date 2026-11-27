import { stdin, stdout, stderr } from 'node:process';
import { createFrameReader, frameMessage } from '../native-messaging/framing.js';
import {
  parseIpcEnvelope,
  type IpcEnvelope,
} from '../mcp/ipc/envelope.js';
import { createIpcClient, type IpcClient } from '../mcp/ipc/ipc_client.js';
import { defaultSocketPath } from '../mcp/ipc/socket_path.js';

/**
 * How long the NMH waits for the extension's opening register frame before
 * registering without an instance id (a legacy extension never sends one: it
 * stays silent until the host pushes its settings snapshot).
 */
export const HANDSHAKE_TIMEOUT_MS = 500;

export type RunNmhInput = {
  readonly origin: string;
};

export const extensionIdFromOrigin = (origin: string): string => {
  const stripped = origin
    .replace(/^chrome-extension:\/\//, '')
    .replace(/\/$/, '');
  if (
    stripped.length === 0 ||
    stripped.includes('/') ||
    stripped.includes(':')
  ) {
    throw new Error(
      `nmh_mode: cannot derive extensionId from origin ${origin}`,
    );
  }
  return stripped;
};

export type NmhRegistration = {
  readonly extensionId: string;
  readonly instanceId?: string;
  /** True when the first frame was the extension's register frame (not forwarded). */
  readonly consumedFirst: boolean;
  readonly warning?: string;
};

/**
 * Decide what the NMH registers with the host from the extension's first
 * frame (null = none arrived in time). The browser-supplied origin is the
 * authority for the extension id; the frame only contributes the instance id.
 */
export const resolveRegistration = (
  originExtensionId: string,
  first: IpcEnvelope | null,
): NmhRegistration => {
  if (first === null || first.type !== 'register') {
    return Object.freeze({ extensionId: originExtensionId, consumedFirst: false });
  }
  const warning =
    first.extensionId === originExtensionId
      ? undefined
      : `register frame extensionId=${first.extensionId} differs from origin ${originExtensionId}; using origin`;
  return Object.freeze({
    extensionId: originExtensionId,
    ...(first.instanceId !== undefined && { instanceId: first.instanceId }),
    consumedFirst: true,
    ...(warning !== undefined && { warning }),
  });
};

export const runNmhMode = (input: RunNmhInput): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    let originExtensionId: string;
    try {
      originExtensionId = extensionIdFromOrigin(input.origin);
    } catch (err) {
      reject(err);
      return;
    }
    const socketPath = defaultSocketPath();

    stderr.write(
      `[pwa-debug-host nmh] origin=${input.origin} extensionId=${originExtensionId} pid=${process.pid}\n`,
    );

    const reader = createFrameReader();
    let settled = false;
    let client: IpcClient | null = null;
    // Frames read before the IPC client is ready; flushed once it is.
    const queued: IpcEnvelope[] = [];
    let handshakeDone = false;
    let handshakeTimer: NodeJS.Timeout | null = null;

    const finish = (err?: Error): void => {
      if (settled) return;
      settled = true;
      if (handshakeTimer !== null) clearTimeout(handshakeTimer);
      stdin.removeAllListeners('data');
      stdin.removeAllListeners('end');
      stdin.removeAllListeners('error');
      client?.close();
      if (err) reject(err);
      else resolve();
    };

    const forward = (c: IpcClient, env: IpcEnvelope): boolean => {
      const result = c.send(env);
      if (!result.ok) {
        finish(new Error(`nmh_mode: ipc send failed: ${result.error}`));
        return false;
      }
      return true;
    };

    const onIpcEnvelope = (env: IpcEnvelope): void => {
      try {
        stdout.write(frameMessage(env));
      } catch (err) {
        finish(err as Error);
      }
    };

    const onIpcClose = (): void => {
      stderr.write('[pwa-debug-host nmh] ipc closed; exiting\n');
      finish();
    };

    const connect = (reg: NmhRegistration): void => {
      if (reg.warning !== undefined) {
        stderr.write(`[pwa-debug-host nmh] ${reg.warning}\n`);
      }
      stderr.write(
        `[pwa-debug-host nmh] registering extensionId=${reg.extensionId} instanceId=${reg.instanceId ?? '(none)'}\n`,
      );
      createIpcClient({
        socketPath,
        extensionId: reg.extensionId,
        ...(reg.instanceId !== undefined && { instanceId: reg.instanceId }),
        onEnvelope: onIpcEnvelope,
        onClose: onIpcClose,
      })
        .then((c) => {
          if (settled) {
            c.close();
            return;
          }
          client = c;
          for (const env of queued.splice(0)) {
            if (!forward(c, env)) return;
          }
        })
        .catch((err: Error) => {
          stderr.write(
            `[pwa-debug-host nmh] ipc connect failed: ${err.message}\n`,
          );
          finish(err);
        });
    };

    const completeHandshake = (first: IpcEnvelope | null): void => {
      if (handshakeDone || settled) return;
      handshakeDone = true;
      if (handshakeTimer !== null) clearTimeout(handshakeTimer);
      const reg = resolveRegistration(originExtensionId, first);
      if (reg.consumedFirst) queued.shift();
      connect(reg);
    };

    stdin.on('data', (chunk: Buffer) => {
      try {
        const arr = new Uint8Array(
          chunk.buffer,
          chunk.byteOffset,
          chunk.byteLength,
        );
        for (const raw of reader.push(arr)) {
          const env = parseIpcEnvelope(raw);
          if (client !== null) {
            if (!forward(client, env)) return;
          } else {
            queued.push(env);
            if (!handshakeDone) completeHandshake(env);
          }
        }
      } catch (err) {
        finish(err as Error);
      }
    });
    stdin.once('end', () => {
      stderr.write('[pwa-debug-host nmh] stdin EOF\n');
      finish();
    });
    stdin.once('error', (err) => finish(err));
    handshakeTimer = setTimeout(() => completeHandshake(null), HANDSHAKE_TIMEOUT_MS);
  });
