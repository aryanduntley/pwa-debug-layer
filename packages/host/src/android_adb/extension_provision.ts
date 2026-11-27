/**
 * Pure planning for putting the pwa-debug extension into an extension-capable
 * Android Chromium browser over adb, with no taps — the phone counterpart of
 * the desktop `--load-extension` sandbox launch.
 *
 * Chromium on Android reads startup switches from
 * /data/local/tmp/chrome-command-line when adb is enabled and the browser is
 * the selected debug app (CommandLineInitUtil). The extension then talks to
 * the host over the WebSocket link (Android has no native messaging), which
 * the phone reaches through `adb reverse`.
 */
import type { DevtoolsSocket } from './parse.js';

export const REMOTE_EXTENSION_DIR = '/data/local/tmp/pwa-debug-extension';
export const COMMAND_LINE_FILE = '/data/local/tmp/chrome-command-line';

/** Packages known to have no extension system (stock Chrome on Android). */
const NO_EXTENSIONS: ReadonlySet<string> = new Set(['com.android.chrome', 'com.chrome.beta', 'com.chrome.dev', 'com.chrome.canary']);

/** One adb invocation, without the leading `-s <serial>`. */
export type AdbStep = { readonly label: string; readonly args: readonly string[] };

const step = (label: string, ...args: string[]): AdbStep => Object.freeze({ label, args: Object.freeze(args) });

const restart = (pkg: string): readonly AdbStep[] => [
  step(`stop ${pkg}`, 'shell', 'am', 'force-stop', pkg),
  step(`start ${pkg}`, 'shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1'),
];

/** Steps that load the extension from `localDir` into `pkg` on its next start. */
export const planExtensionLoad = (input: {
  readonly pkg: string;
  readonly localDir: string;
  readonly linkPort: number;
}): readonly AdbStep[] =>
  Object.freeze([
    step('remove the previous copy', 'shell', 'rm', '-rf', REMOTE_EXTENSION_DIR),
    step('copy the extension to the phone', 'push', input.localDir, REMOTE_EXTENSION_DIR),
    step('make it readable by the browser', 'shell', 'chmod', '-R', 'a+rX', REMOTE_EXTENSION_DIR),
    step(`mark ${input.pkg} as the debug app (enables the command-line file)`, 'shell', 'am', 'set-debug-app', '--persistent', input.pkg),
    step('write --load-extension to the command-line file', 'shell', `echo "_ --load-extension=${REMOTE_EXTENSION_DIR}" > ${COMMAND_LINE_FILE}`),
    step(`expose the host's WebSocket link (port ${input.linkPort})`, 'reverse', `tcp:${input.linkPort}`, `tcp:${input.linkPort}`),
    ...restart(input.pkg),
  ]);

/** Steps that undo planExtensionLoad (the reverse mapping is harmless and kept). */
export const planExtensionRemove = (pkg: string): readonly AdbStep[] =>
  Object.freeze([
    step('remove the command-line file', 'shell', 'rm', '-f', COMMAND_LINE_FILE),
    step('clear the debug app', 'shell', 'am', 'clear-debug-app'),
    step('remove the extension copy', 'shell', 'rm', '-rf', REMOTE_EXTENSION_DIR),
    ...restart(pkg),
  ]);

export type BrowserPick =
  | { readonly ok: true; readonly pkg: string }
  | { readonly ok: false; readonly error: string };

/**
 * The browser to provision: the requested package (refused when it has no
 * extension system), or else the only running non-Chrome browser exposing a
 * DevTools socket.
 */
export const pickExtensionBrowser = (
  sockets: readonly DevtoolsSocket[],
  wanted: string | undefined,
): BrowserPick => {
  if (wanted !== undefined) {
    return NO_EXTENSIONS.has(wanted)
      ? { ok: false, error: `${wanted} has no extension system on Android; use a Chromium fork that supports extensions (e.g. Bare, org.barebrowser).` }
      : { ok: true, pkg: wanted };
  }
  const candidates = [
    ...new Set(
      sockets
        .filter((s) => s.kind === 'browser' && s.package !== undefined && !NO_EXTENSIONS.has(s.package))
        .map((s) => s.package as string),
    ),
  ];
  if (candidates.length === 1) return { ok: true, pkg: candidates[0]! };
  return candidates.length === 0
    ? { ok: false, error: 'no extension-capable browser is running on the phone; open it (e.g. Bare) or pass browser: "<package>".' }
    : { ok: false, error: `several browsers are running (${candidates.join(', ')}); pass browser: "<package>".` };
};
