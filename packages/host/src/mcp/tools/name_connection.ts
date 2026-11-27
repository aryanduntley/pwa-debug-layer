import { z } from 'zod';
import {
  errorResponse,
  okResponse,
  type ToolContext,
  type ToolDef,
  type ToolResponse,
} from '../tool_registry.js';
import { resolveTarget } from './target_resolution.js';
import { isValidProfileName } from '../../browser_launch/sandbox_paths.js';

const inputSchema = {
  name: z
    .string()
    .refine(isValidProfileName, 'name must be 1-32 chars of A-Z a-z 0-9 _ - (not shaped like an extension id)')
    .describe("Persona name to give the connection, e.g. 'bob'. Then pass extension_id: 'bob' to any tool."),
  connection_id: z
    .string()
    .min(1)
    .optional()
    .describe('The connection to name: an id from host_status activeConnections (cdp:… for a phone, extId#instanceId for a browser profile). Omit when exactly one connection is live.'),
  remove: z.boolean().optional().describe('Drop the name instead of setting it.'),
};

type Args = z.infer<z.ZodObject<typeof inputSchema>>;

/**
 * Name a live connection for this host session, or drop a name. A name a
 * named launch (pdl_launch_browser profileName) already owns is refused, so a
 * persona name always means one thing.
 */
export const nameConnectionHandler = async (
  args: Args,
  ctx: ToolContext,
): Promise<ToolResponse> => {
  if (ctx.nameConnection === undefined || ctx.unnameConnection === undefined) {
    return errorResponse('connection naming is not available in this host process', [
      'Rebuild/restart the pwa-debug host.',
    ]);
  }
  if (args.remove === true) {
    return ctx.unnameConnection(args.name)
      ? okResponse({ name: args.name, removed: true }, [`'${args.name}' no longer names a connection.`])
      : errorResponse(`'${args.name}' is not a connection name (only names set with pdl_name_connection can be removed).`, [
          'host_status shows each connection with its persona name.',
        ]);
  }
  const launched = (ctx.personas?.() ?? []).find(
    (p) => p.name === args.name && p.source !== 'named',
  );
  if (launched !== undefined) {
    return errorResponse(
      `'${args.name}' is already the persona of a named launch (${launched.browser}, port ${launched.port ?? '?'}).`,
      ['Pick another name; launched personas are targeted by their profileName already.'],
    );
  }
  const target = resolveTarget(ctx, args.connection_id);
  if (!target.ok) {
    return errorResponse(target.error, [
      'Pass connection_id from host_status activeConnections (for a phone: the cdp:… id pdl_android_attach returned).',
    ]);
  }
  ctx.nameConnection(args.name, target.extensionId);
  return okResponse(
    { name: args.name, connectionId: target.extensionId },
    [
      `'${args.name}' now names ${target.extensionId}. Pass extension_id: '${args.name}' to any pwa-debug tool.`,
      target.extensionId.startsWith('cdp:')
        ? 'The name lasts for this host session. A CDP connection (phone tab, attached page) gets a new id when it is re-attached: name the new one again.'
        : 'The name survives a host restart, and expires after 24h without this connection being seen.',
    ],
  );
};

export const nameConnectionTool: ToolDef<typeof inputSchema> = Object.freeze({
  name: 'pdl_name_connection',
  description:
    "Give a live connection a persona name, so tools accept extension_id: '<name>'. Use it for connections pwa-debug did not launch with a profileName — an Android phone tab from pdl_android_attach (cdp:… id), a page attached with pdl_cdp_attach, or your existing browser profile — e.g. alice in a desktop Brave profile and bob on a real phone. Args: name (1-32 chars [A-Za-z0-9_-]), connection_id? (from host_status activeConnections; omit when exactly one connection is live), remove? (drop the name). Names of named launches cannot be reused. Names of extension connections (stable ids) survive a host restart but expire after 24h without the connection being seen, so new test runs start clean; names of CDP connections (phone tabs, attached pages) last for this host session only, and a re-attached CDP page gets a new id, so name it again.",
  inputSchema,
  handler: nameConnectionHandler,
});
