import { z } from 'zod';
import { WS_LINK_PORT } from '@pwa-debug/shared';
import {
  errorResponse,
  okResponse,
  type ToolContext,
  type ToolDef,
  type ToolResponse,
} from '../tool_registry.js';
import { androidFailureResponse } from './android.js';
import { nameConnectionHandler } from './name_connection.js';
import { resolveExtensionPath } from '../../browser_launch/node_deps.js';
import { isValidProfileName } from '../../browser_launch/sandbox_paths.js';

const DEFAULT_WAIT_MS = 20_000;
const POLL_MS = 500;

const inputSchema = {
  serial: z.string().min(1).optional().describe('Device serial from pdl_android_devices; optional when one phone is connected.'),
  browser: z
    .string()
    .min(1)
    .optional()
    .describe('Browser package, e.g. "org.barebrowser". Default: the only running extension-capable browser.'),
  name: z
    .string()
    .refine(isValidProfileName, 'name must be 1-32 chars of A-Z a-z 0-9 _ -')
    .optional()
    .describe("Persona name for the phone's extension connection, so tools take extension_id: '<name>'."),
  remove: z.boolean().optional().describe('Unload instead: remove the command-line file and the copied extension, clear the debug app, restart the browser.'),
  wait_ms: z.number().int().min(0).max(60_000).optional().describe('How long to wait for the extension to connect after the restart (default 20000).'),
};

type Args = z.infer<z.ZodObject<typeof inputSchema>>;

const extensionIds = (ctx: ToolContext): ReadonlySet<string> =>
  new Set(ctx.ipcServer.listConnections().filter((c) => c.kind !== 'cdp').map((c) => c.extensionId));

const waitForNewConnection = async (
  ctx: ToolContext,
  before: ReadonlySet<string>,
  waitMs: number,
): Promise<string | null> => {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const fresh = [...extensionIds(ctx)].find((id) => !before.has(id));
    if (fresh !== undefined) return fresh;
    if (Date.now() >= deadline) return null;
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
};

/** Connections from `before` that disappeared within waitMs (empty if none). */
const waitForGoneConnections = async (
  ctx: ToolContext,
  before: ReadonlySet<string>,
  waitMs: number,
): Promise<readonly string[]> => {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const now = extensionIds(ctx);
    const gone = [...before].filter((id) => !now.has(id));
    if (gone.length > 0 || Date.now() >= deadline) return gone;
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
};

export const androidLoadExtensionHandler = async (args: Args, ctx: ToolContext): Promise<ToolResponse> => {
  if (ctx.android?.provisionExtension === undefined) {
    return errorResponse('Android support is not available in this host process', ['Rebuild/restart the pwa-debug host.']);
  }
  const before = extensionIds(ctx);
  const extensionDir = resolveExtensionPath(process.env);
  const r = await ctx.android.provisionExtension({
    ...(args.serial !== undefined ? { serial: args.serial } : {}),
    ...(args.browser !== undefined ? { browser: args.browser } : {}),
    ...(args.remove !== undefined ? { remove: args.remove } : {}),
    ...(extensionDir !== null ? { extensionDir } : {}),
    linkPort: WS_LINK_PORT,
  });
  if (!r.ok) return androidFailureResponse(r);
  if (r.removed) {
    // The phone's extension connection drops when the browser restarts
    // without it; forget names that pointed at it so they cannot go stale.
    const gone = await waitForGoneConnections(ctx, before, Math.min(args.wait_ms ?? DEFAULT_WAIT_MS, 8_000));
    if (gone.length > 0) ctx.dropNamesFor?.(gone);
    return okResponse({ ...r, disconnected: gone }, [
      `Unloaded the pwa-debug extension from ${r.browser} and restarted it.${gone.length > 0 ? ` Its connection (${gone.join(', ')}) is gone and names pointing at it were dropped.` : ''} The adb reverse for port ${WS_LINK_PORT} is left in place (harmless).`,
    ]);
  }

  const connectionId = await waitForNewConnection(ctx, before, args.wait_ms ?? DEFAULT_WAIT_MS);
  if (connectionId === null) {
    return errorResponse(
      `${r.browser} restarted with the extension in place, but no extension connection reached the host within ${(args.wait_ms ?? DEFAULT_WAIT_MS) / 1000}s.`,
      [
        `Ran: ${r.steps.join('; ')}.`,
        'Likely causes: (1) a copy of the same extension installed another way (e.g. a CRX) takes precedence — remove it in the browser\'s extension manager and run this again; (2) the browser does not support extensions or ignores the command-line file; (3) the host\'s WebSocket link is not running (host_status / host stderr says why, e.g. port in use).',
        'pdl_android_attach still drives the browser\'s pages over CDP meanwhile.',
      ],
    );
  }

  const named =
    args.name !== undefined
      ? await nameConnectionHandler({ name: args.name, connection_id: connectionId }, ctx)
      : null;
  return okResponse(
    { ...r, connectionId, ...(named?.ok === true ? { name: args.name } : {}) },
    [
      `The pwa-debug extension is running in ${r.browser} on the phone and connected over the WebSocket link as ${connectionId}.`,
      args.name !== undefined
        ? named?.ok === true
          ? `Target it with extension_id: '${args.name}' on any tool.`
          : `Naming it failed: ${named?.error ?? 'unknown error'}. Use the connection id instead.`
        : `Pass extension_id: '${connectionId}' to any tool, or name it with pdl_name_connection.`,
      'It loads on every start of the browser while the command-line file is there; remove: true unloads it.',
    ],
  );
};

export const androidLoadExtensionTool: ToolDef<typeof inputSchema> = Object.freeze({
  name: 'pdl_android_load_extension',
  description:
    "Load the pwa-debug extension into an extension-capable Android browser (a Chromium fork such as Bare, org.barebrowser) over adb with no taps — the phone counterpart of the desktop --load-extension launch. Copies the bundled extension to the phone, marks the browser as the debug app so it reads /data/local/tmp/chrome-command-line, writes --load-extension there, maps the host's WebSocket link with adb reverse (Android has no native messaging, so the extension connects over it), restarts the browser and waits for the extension to connect. Returns the connection id; name? sets a persona name. remove: true unloads it. Stock Chrome on Android has no extension system — use pdl_android_attach for it. Args: serial?, browser?, name?, remove?, wait_ms?.",
  inputSchema,
  handler: androidLoadExtensionHandler,
});
