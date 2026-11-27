/**
 * The extension <-> host WebSocket link, used when native messaging is not
 * available (Android Chromium forks such as Bare, or a browser the host is not
 * installed for). The host listens on 127.0.0.1 at this port; a phone reaches
 * it through `adb reverse tcp:<port> tcp:<port>`. Both sides import the port
 * from here so they cannot drift.
 */
export const WS_LINK_PORT = 47230;

/** Path the host serves the link on. */
export const WS_LINK_PATH = '/pwa-debug-link';

/** ws:// URL the extension connects to. */
export const wsLinkUrl = (port: number = WS_LINK_PORT): string =>
  `ws://127.0.0.1:${port}${WS_LINK_PATH}`;

/**
 * How often the extension sends a keepalive over the link. An MV3 service
 * worker stops after ~30s idle; WebSocket traffic resets that timer (Chrome
 * 116+), while a native-messaging port keeps it alive on its own.
 */
export const WS_LINK_KEEPALIVE_MS = 20_000;

/** Event tool name of the keepalive envelope (the host ignores its payload). */
export const WS_LINK_KEEPALIVE_TOOL = 'keepalive';
