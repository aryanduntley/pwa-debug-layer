/**
 * One interface over the two ways the service worker reaches the host:
 * a native-messaging port (desktop, the host installed) and the WebSocket
 * link (Android Chromium forks, which refuse native messaging; reached through
 * adb reverse). The SW speaks the same envelopes over either.
 */
import { WS_LINK_KEEPALIVE_MS, WS_LINK_KEEPALIVE_TOOL } from '@pwa-debug/shared';
import { isSetupError } from './native_link.js';

export type LinkKind = 'native' | 'websocket';

export type LinkPort = {
  readonly kind: LinkKind;
  /** Send one envelope; throws when the link is closed. */
  readonly post: (msg: unknown) => void;
  readonly onMessage: (listener: (msg: unknown) => void) => void;
  /** Called once when the link ends, with the browser's reason ('' if none). */
  readonly onClose: (listener: (reason: string) => void) => void;
};

/**
 * Pure: which link to try next after one closed. A native-messaging setup
 * error (host not installed, or the browser forbids native messaging, as
 * Android does) switches to the WebSocket link for good; otherwise the same
 * kind is retried.
 */
export const nextLinkKind = (closed: LinkKind, reason: string): LinkKind =>
  closed === 'native' && isSetupError(reason) ? 'websocket' : closed;

type NativePort = {
  postMessage: (msg: unknown) => void;
  onMessage: { addListener: (l: (msg: unknown) => void) => void };
  onDisconnect: { addListener: (l: () => void) => void };
};

/**
 * Native-messaging link. connectNative throwing (no such host) is reported
 * as an immediate close with that message, like a disconnect.
 */
export const openNativeLink = (
  connectNative: () => NativePort,
  lastErrorMessage: () => string,
): LinkPort => {
  const closeListeners: ((reason: string) => void)[] = [];
  let port: NativePort | null = null;
  let failure: string | null = null;
  try {
    port = connectNative();
  } catch (e) {
    failure = (e as Error).message;
  }
  port?.onDisconnect.addListener(() => {
    const reason = lastErrorMessage();
    for (const l of closeListeners) l(reason);
  });
  return Object.freeze({
    kind: 'native' as const,
    post: (msg: unknown) => {
      if (port === null) throw new Error(failure ?? 'native port unavailable');
      port.postMessage(msg);
    },
    onMessage: (l: (msg: unknown) => void) => port?.onMessage.addListener(l),
    onClose: (l: (reason: string) => void) => {
      if (failure !== null) {
        const reason = failure;
        queueMicrotask(() => l(reason));
      } else closeListeners.push(l);
    },
  });
};

type WebSocketLike = {
  readonly readyState: number;
  send: (data: string) => void;
  close: () => void;
  addEventListener: (type: string, l: (ev: { data?: unknown; code?: number }) => void) => void;
};

/**
 * WebSocket link to the host. Messages posted before the socket opens are
 * queued; while open, a keepalive envelope goes out every
 * WS_LINK_KEEPALIVE_MS so the MV3 worker is not stopped as idle.
 */
export const openWebSocketLink = (
  url: string,
  makeSocket: (url: string) => WebSocketLike,
): LinkPort => {
  const OPEN = 1;
  const queue: string[] = [];
  const messageListeners: ((msg: unknown) => void)[] = [];
  const closeListeners: ((reason: string) => void)[] = [];
  let closed = false;
  let keepalive: ReturnType<typeof setInterval> | null = null;
  const ws = makeSocket(url);

  ws.addEventListener('open', () => {
    for (const m of queue.splice(0)) ws.send(m);
    keepalive = setInterval(() => {
      if (ws.readyState === OPEN) ws.send(JSON.stringify({ type: 'event', tool: WS_LINK_KEEPALIVE_TOOL }));
    }, WS_LINK_KEEPALIVE_MS);
  });
  ws.addEventListener('message', (ev) => {
    let msg: unknown;
    try {
      msg = JSON.parse(String(ev.data));
    } catch {
      return;
    }
    for (const l of messageListeners) l(msg);
  });
  ws.addEventListener('close', (ev) => {
    if (closed) return;
    closed = true;
    if (keepalive !== null) clearInterval(keepalive);
    for (const l of closeListeners) l(`websocket closed${ev.code !== undefined ? ` (${ev.code})` : ''}`);
  });
  ws.addEventListener('error', () => {
    // 'close' follows
  });

  return Object.freeze({
    kind: 'websocket' as const,
    post: (msg: unknown) => {
      if (closed) throw new Error('websocket link closed');
      const data = JSON.stringify(msg);
      if (ws.readyState === OPEN) ws.send(data);
      else queue.push(data);
    },
    onMessage: (l: (msg: unknown) => void) => {
      messageListeners.push(l);
    },
    onClose: (l: (reason: string) => void) => {
      closeListeners.push(l);
    },
  });
};
