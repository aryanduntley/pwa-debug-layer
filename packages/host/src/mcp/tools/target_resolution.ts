import type { PersonaBinding, ToolContext } from '../tool_registry.js';
import { baseExtensionIdOf } from '../ipc/connection_id.js';
import { isValidProfileName } from '../../browser_launch/sandbox_paths.js';

export type ResolvedTarget =
  | { readonly ok: true; readonly extensionId: string }
  | { readonly ok: false; readonly error: string };

/**
 * Pick the connection a tool call goes to. `argId` (the tools' extension_id
 * arg) may name any live connection: an extension id or a CDP connection id.
 */
export const resolveTarget = (
  ctx: ToolContext,
  argId: string | undefined,
): ResolvedTarget => {
  const conns = ctx.ipcServer.listConnections();
  if (argId !== undefined) {
    if (conns.some((c) => c.extensionId === argId)) {
      return { ok: true, extensionId: argId };
    }
    // A persona name (the profileName of a named sandbox-persistent launch).
    const named = (ctx.personas?.() ?? []).filter((p) => p.name === argId);
    if (named.length > 0) {
      const r = resolvePersona(argId, named, new Set(conns.map((c) => c.extensionId)));
      if (!r.ok) for (const port of r.relearnPorts) ctx.relearnPersona?.(port);
      return r.ok ? { ok: true, extensionId: r.extensionId } : { ok: false, error: r.error };
    }
    // A bare extension id still works while exactly one browser profile runs
    // that extension; with several, the caller must pick a connection id.
    const byBase = conns.filter(
      (c) => c.extensionId !== argId && baseExtensionIdOf(c.extensionId) === argId,
    );
    if (byBase.length === 1) {
      return { ok: true, extensionId: byBase[0]!.extensionId };
    }
    if (byBase.length > 1) {
      return {
        ok: false,
        error: `extension_id=${argId} is connected from ${byBase.length} browser profiles; pass one connection id: ${byBase.map((c) => c.extensionId).join(', ')}`,
      };
    }
    const personaHint = isValidProfileName(argId)
      ? ` If '${argId}' is a persona, no running browser is recorded under that profileName (never launched, or closed): launch or re-attach it with pdl_launch_browser({ mode: 'sandbox-persistent', profileName: '${argId}', port: <its port> }).`
      : '';
    return {
      ok: false,
      error: `no connected NMH for extension_id=${argId} (no extension or CDP connection has that id; host_status lists activeConnections).${personaHint}`,
    };
  }
  if (conns.length === 0) {
    return { ok: false, error: 'no NMH connected (no extension or CDP connection is live)' };
  }
  if (conns.length > 1) {
    return {
      ok: false,
      error: `multiple NMH connections (${conns.length} live extension/CDP connections); pass extension_id explicitly (a persona name such as 'alice' for a named profile, or a connection id from host_status activeConnections)`,
    };
  }
  return { ok: true, extensionId: conns[0]!.extensionId };
};

export type PersonaResolution =
  | { readonly ok: true; readonly extensionId: string }
  | { readonly ok: false; readonly error: string; readonly relearnPorts: readonly number[] };

const describeBinding = (b: PersonaBinding): string =>
  b.port !== undefined
    ? `${b.browser}, port ${b.port}`
    : `named ${b.browser} connection ${b.connectionId ?? '?'}`;

const isNamed = (b: PersonaBinding): boolean => b.source === 'named';

/**
 * Pick the live connection behind a persona name. `bindings` are the named
 * launches with that name (one per browser that has such a profile); `live`
 * the connection ids connected now. On a miss, relearnPorts names the
 * launches whose connection id should be read again (not learned yet, or
 * stale because the profile was recreated).
 */
export const resolvePersona = (
  name: string,
  bindings: readonly PersonaBinding[],
  live: ReadonlySet<string>,
): PersonaResolution => {
  const connected = bindings.filter(
    (b) => b.connectionId !== undefined && live.has(b.connectionId),
  );
  if (connected.length === 1) {
    return { ok: true, extensionId: connected[0]!.connectionId! };
  }
  if (connected.length > 1) {
    return {
      ok: false,
      error: `persona '${name}' is open in ${connected.length} browsers (${connected.map(describeBinding).join('; ')}); pass the connection id instead: ${connected.map((b) => b.connectionId).join(', ')}`,
      relearnPorts: [],
    };
  }
  const relearnPorts = bindings.flatMap((b) =>
    !isNamed(b) && b.port !== undefined ? [b.port] : [],
  );
  const where = bindings.map(describeBinding).join('; ');
  if (bindings.every(isNamed)) {
    return {
      ok: false,
      error: `'${name}' names connection ${bindings.map((b) => b.connectionId).join(', ')}, which is no longer connected (a re-attached CDP page or phone tab gets a new id). Attach again, then pdl_name_connection({ name: '${name}', connection_id: '<new id>' }).`,
      relearnPorts,
    };
  }
  const launched = bindings.find((b) => !isNamed(b) && b.port !== undefined);
  return bindings.some((b) => !isNamed(b) && b.connectionId === undefined)
    ? {
        ok: false,
        error: `persona '${name}' (${where}) was launched but its extension connection is not identified yet; retry in a few seconds (host_status lists connections meanwhile).`,
        relearnPorts,
      }
    : {
        ok: false,
        error: `persona '${name}' (${where}) is not connected: the browser was closed or its extension is still reconnecting. Relaunch it with pdl_launch_browser({ mode: 'sandbox-persistent', profileName: '${name}', port: ${launched?.port ?? '<its port>'} }).`,
        relearnPorts,
      };
};
