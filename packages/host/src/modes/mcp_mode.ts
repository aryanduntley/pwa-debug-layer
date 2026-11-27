import { randomUUID } from 'node:crypto';
import { access, mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { stderr, stdin } from 'node:process';
import type { SettingChange } from '@pwa-debug/shared';
import { registerTools } from '../mcp/tool_registry.js';
import { TOOLS } from '../mcp/tools/index.js';
import { createIpcServer, type IpcServer } from '../mcp/ipc/ipc_server.js';
import type { IpcEventEnvelope } from '../mcp/ipc/envelope.js';
import { defaultSocketPath, socketParentDir } from '../mcp/ipc/socket_path.js';
import { installedSnapSocketTargets } from '../native-messaging/snap_host.js';
import {
  createCapturesRegistry,
  dispatchCapturesEvent,
} from '../captures_in/captures_in.js';
import {
  bridgeWriterToOnEvict,
  createArchiveWriter,
  pruneArchives,
} from '../host_archive/host_archive.js';
import {
  createSettingsStore,
  type SettingsStore,
} from '../host_settings/host_settings.js';
import {
  getLaunchRegistry,
  identifyConnectionImpl,
  reclaimLingeringTempProfiles,
} from '../browser_launch/node_deps.js';
import { namedLaunches } from '../browser_launch/registry.js';
import {
  createConnectionNameStore,
  freshSavedNames,
  parseSavedNames,
} from '../transport/connection_names.js';
import { atomicWriteJson, xdgConfigPath } from '../host_io/host_io.js';
import { withTimeoutHints } from '../transport/timeout_hints.js';
import { extensionIdOfOrigin, startWsLinkServer } from '../ws_link/server.js';
import { WS_LINK_PORT } from '@pwa-debug/shared';
import { defaultStatePath, loadHostState } from '../state/host_state.js';
import { deriveBundledExtensionId } from '../extension_identity/extension_id.js';
import { isCdpConnectionId } from '../cdp_session/protocol.js';
import type { PersonaBinding } from '../mcp/tool_registry.js';
import { tmpdir } from 'node:os';
import { SERVER_INSTRUCTIONS } from '../help/instructions.js';
import { shouldCaptureEvent } from '@pwa-debug/shared';
import { fromIpcServer } from '../transport/extension_transport.js';
import { createTransportRouter } from '../transport/router.js';
import { createCdpTransport } from '../transport/cdp_transport.js';
import { createAndroidBridge } from '../android_adb/bridge.js';
import { defaultAdbDeps } from '../android_adb/node_deps.js';
import { resolveExtensionPath } from '../browser_launch/node_deps.js';
import type { TransportRouter } from '../transport/types.js';

const snapshotEvent = (store: SettingsStore): IpcEventEnvelope => ({
  type: 'event',
  tool: 'settings_snapshot',
  payload: { values: store.getAll() },
});

const changedEvent = (change: SettingChange): IpcEventEnvelope => ({
  type: 'event',
  tool: 'settings_changed',
  payload: change,
});

const broadcastChange = (
  router: TransportRouter,
  store: SettingsStore,
  change: SettingChange,
): void => {
  const env = changedEvent(change);
  for (const conn of router.listConnections()) {
    router.sendTo(conn.extensionId, env);
  }
  void store; // store kept in scope; receivers re-read by id, not by closure
};

const FALLBACK_VERSION = '0.0.0';

const readHostVersion = async (): Promise<string> => {
  const mainJsPath = process.argv[1];
  if (typeof mainJsPath !== 'string' || mainJsPath === '') {
    return FALLBACK_VERSION;
  }
  try {
    const pkgPath = join(dirname(mainJsPath), '..', 'package.json');
    const parsed = JSON.parse(await readFile(pkgPath, 'utf-8')) as {
      version?: unknown;
    };
    return typeof parsed.version === 'string' ? parsed.version : FALLBACK_VERSION;
  } catch {
    return FALLBACK_VERSION;
  }
};

const waitForShutdown = (): Promise<string> =>
  new Promise<string>((resolve) => {
    const onceOnly = (reason: string): void => resolve(reason);
    stdin.once('end', () => onceOnly('stdin EOF'));
    process.once('SIGINT', () => onceOnly('SIGINT'));
    process.once('SIGTERM', () => onceOnly('SIGTERM'));
  });

export const runMcpMode = async (): Promise<void> => {
  const socketPath = defaultSocketPath();
  const parentDir = socketParentDir(socketPath);
  if (parentDir !== null) {
    await mkdir(parentDir, { recursive: true });
  }

  // Snap confinement: a snap-spawned relay can only connect() to a socket under
  // ~/snap/<pkg>/common/, so bind one extra socket per installed snap browser
  // (in addition to the canonical socket above). Their parent dirs must exist
  // before listen(). No-op when no snap browser is installed.
  const pathExists = async (p: string): Promise<boolean> => {
    try {
      await access(p);
      return true;
    } catch {
      return false;
    }
  };
  const snapTargets = await installedSnapSocketTargets(process.env, pathExists);
  const extraSocketPaths = snapTargets.map((t) => t.socketPath);
  for (const p of extraSocketPaths) {
    await mkdir(dirname(p), { recursive: true });
  }

  const hostVersion = await readHostVersion();
  const settingsStore = createSettingsStore();
  await settingsStore.init();

  // Reclaim sandbox-temp profile dirs from earlier hosts whose browser has
  // exited. Dirs a still-running browser holds (it outlived its host, as
  // detached launches do) are kept, so a restarted host can reattach to them.
  const reclaim = reclaimLingeringTempProfiles();
  if (reclaim.removed.length > 0 || reclaim.kept.length > 0) {
    stderr.write(
      `[pwa-debug-host mcp] sandbox-temp profiles under ${tmpdir()}: removed ${reclaim.removed.length} no longer in use, kept ${reclaim.kept.length} still held by a running browser (or newer than the grace period).\n`,
    );
  }

  // M8: one host-process session id scopes all archive output for this run.
  // Boot-time prune reaps anything from prior sessions before the writer
  // opens fresh files; the rotation hook fires a fire-and-forget prune so
  // both age + size caps are enforced as new files appear.
  const hostSessionId = randomUUID();
  await pruneArchives({ getSetting: settingsStore.getSetting }).catch((err) => {
    stderr.write(`[pwa-debug-host mcp] boot prune failed: ${String(err)}\n`);
  });
  const archiveWriter = createArchiveWriter({
    sessionId: hostSessionId,
    getSetting: settingsStore.getSetting,
    onRotate: () => {
      void pruneArchives({ getSetting: settingsStore.getSetting }).catch(
        () => undefined,
      );
    },
  });
  // Share hostSessionId across the registry so cursors the tail tools
  // encode (via the CapturesIn-attached sessionId metadata) match the
  // archive subtree the writer spills into. Without this, console.tail /
  // network.tail cursors would point at a different sessionId than
  // host_archive uses on disk.
  const capturesRegistry = createCapturesRegistry({
    sessionId: hostSessionId,
    onEvict: bridgeWriterToOnEvict(archiveWriter),
  });

  // Persona bindings: a named sandbox-persistent launch learns its extension
  // connection id over CDP. Re-learn in the background when a lookup misses
  // or a new connection registers that no persona claims yet (the extension
  // was still starting at launch, the host restarted, or the profile was
  // recreated with a new instance id). One in-flight probe per port.
  const relearning = new Set<number>();
  const relearnPersona = (port: number): void => {
    if (relearning.has(port)) return;
    relearning.add(port);
    void identifyConnectionImpl(port)
      .then((connectionId) => {
        if (connectionId !== null) getLaunchRegistry().setConnectionId(port, connectionId);
      })
      .finally(() => relearning.delete(port));
  };
  // pdl_name_connection aliases. Extension-connection names survive a host
  // restart (their ids are stable) but expire after NAME_MAX_AGE_MS without
  // being seen, so separate test runs start clean; CDP names stay in memory.
  const namesPath = (() => {
    try {
      return xdgConfigPath('connection-names.json');
    } catch {
      return null;
    }
  })();
  const savedNames =
    namesPath === null
      ? []
      : await readFile(namesPath, 'utf8')
          .then((raw) => freshSavedNames(parseSavedNames(JSON.parse(raw)), Date.now()))
          .catch(() => []);
  const connectionNames = createConnectionNameStore({
    initial: savedNames,
    isLive: (id) => (ipcServerRef?.listConnections() ?? []).some((c) => c.extensionId === id),
    ...(namesPath !== null ? { persist: (saved) => atomicWriteJson(namesPath, saved) } : {}),
  });
  const connectionKind = (id: string): string => (isCdpConnectionId(id) ? 'cdp' : 'extension');
  const personas = (): readonly PersonaBinding[] => [
    ...namedLaunches(getLaunchRegistry().list()).map((l) =>
      Object.freeze({ ...l, source: 'launch' as const }),
    ),
    ...connectionNames.list().map((n) =>
      Object.freeze({
        name: n.name,
        browser: connectionKind(n.connectionId),
        connectionId: n.connectionId,
        source: 'named' as const,
      }),
    ),
  ];

  // The ipcServer reference is needed inside its own onRegister callback for
  // the initial snapshot push; bind via a late-initialized holder.
  let ipcServerRef: IpcServer | null = null;
  const ipcServer = await createIpcServer({
    socketPath,
    extraSocketPaths,
    onRegister: (info) => {
      ipcServerRef?.sendTo(info.extensionId, snapshotEvent(settingsStore));
      const bound = personas();
      if (bound.some((p) => p.connectionId === info.extensionId)) return;
      const live = new Set((ipcServerRef?.listConnections() ?? []).map((c) => c.extensionId));
      for (const p of bound) {
        if (p.source !== 'launch' || p.port === undefined) continue;
        if (p.connectionId === undefined || !live.has(p.connectionId)) relearnPersona(p.port);
      }
    },
    onEvent: (extensionId, env) =>
      dispatchCapturesEvent(capturesRegistry, extensionId, env, {
        onMismatch: (msg) => stderr.write(`[pwa-debug-host mcp] ${msg}\n`),
        onInvalid: (msg) => stderr.write(`[pwa-debug-host mcp] ${msg}\n`),
      }),
  });
  ipcServerRef = ipcServer;

  // CDP transport: pages the extension cannot reach (Android Chrome, browsers
  // without the extension). Its captures feed the same intake as the NMH.
  // Read on every attach (~0.5MB, once per page) so a rebuilt bundle applies
  // without restarting the host.
  const loadCdpBundle = async (): Promise<string> => {
    const dir = resolveExtensionPath(process.env);
    if (dir === null) {
      throw new Error('pwa-debug extension build not found; cannot load page-world-cdp.js (build the extension and host)');
    }
    return readFile(join(dir, 'page-world-cdp.js'), 'utf8');
  };
  const cdpTransport = createCdpTransport({
    loadBundle: loadCdpBundle,
    // Same gate the extension SW applies, read live so settings_set applies at once.
    shouldCapture: (event) =>
      shouldCaptureEvent(
        { ...event, frameUrl: typeof event['frameUrl'] === 'string' ? (event['frameUrl'] as string) : '' },
        settingsStore.getAll(),
      ),
    onEvent: (connectionId, env) =>
      dispatchCapturesEvent(capturesRegistry, connectionId, env, {
        onMismatch: (msg) => stderr.write(`[pwa-debug-host mcp] ${msg}\n`),
        onInvalid: (msg) => stderr.write(`[pwa-debug-host mcp] ${msg}\n`),
      }),
  });
  const android = createAndroidBridge({ adb: defaultAdbDeps(), cdp: cdpTransport });
  // Phone tabs time out when their browser is backgrounded (Android freezes
  // it); the hint says so instead of a bare timeout.
  const router = createTransportRouter([
    fromIpcServer(ipcServer),
    withTimeoutHints(cdpTransport, android.explainTimeout),
  ]);

  // WebSocket link for extensions without native messaging (Android forks).
  // Accepts only registered or bundled pwa-debug extension origins. A port
  // already in use (another host) leaves this host on native messaging only.
  const allowLinkOrigin = async (origin: string): Promise<string | null> => {
    const id = extensionIdOfOrigin(origin);
    if (id === null) return null;
    const state = await loadHostState(defaultStatePath());
    if (state.extensionIds.includes(id)) return id;
    const dir = resolveExtensionPath(process.env);
    const bundled = dir === null ? null : await deriveBundledExtensionId(join(dir, 'manifest.json'), (f) => readFile(f, 'utf8'));
    return bundled === id ? id : null;
  };
  const wsLink = await startWsLinkServer({
    port: WS_LINK_PORT,
    allowOrigin: allowLinkOrigin,
    attachChannel: ipcServer.attachChannel,
    log: (line) => stderr.write(`[pwa-debug-host mcp] ${line}\n`),
  }).catch((err: Error) => {
    stderr.write(`[pwa-debug-host mcp] ws link not started on 127.0.0.1:${WS_LINK_PORT}: ${err.message}\n`);
    return null;
  });

  const unsubscribeSettings = settingsStore.subscribe((change) => {
    broadcastChange(router, settingsStore, change);
  });

  try {
    const server = new McpServer(
      { name: 'pwa-debug', version: hostVersion },
      { instructions: SERVER_INSTRUCTIONS },
    );

    registerTools(server, TOOLS, {
      ipcServer: router,
      cdp: cdpTransport,
      android,
      personas,
      relearnPersona,
      nameConnection: connectionNames.set,
      unnameConnection: connectionNames.remove,
      dropNamesFor: connectionNames.removeForConnections,
      hostVersion,
      capturesRegistry,
      settingsStore,
    });

    const transport = new StdioServerTransport();
    await server.connect(transport);

    stderr.write(
      `[pwa-debug-host mcp] server up on stdio; ${TOOLS.length} tools registered; ipc socket=${socketPath}${extraSocketPaths.length > 0 ? ` (+${extraSocketPaths.length} snap socket(s): ${extraSocketPaths.join(', ')})` : ''}${wsLink !== null ? `; ws link 127.0.0.1:${wsLink.port}` : ''}\n`,
    );

    const reason = await waitForShutdown();
    stderr.write(`[pwa-debug-host mcp] ${reason}; shutting down\n`);
  } finally {
    unsubscribeSettings();
    // Save name last-seen times while the connections are still listed.
    await connectionNames.checkpoint();
    await wsLink?.close().catch(() => undefined);
    await router.close();
    // Remove only the adb forwards/reverses this host created.
    await android.cleanup().catch(() => undefined);
    settingsStore.dispose();
    stderr.write('[pwa-debug-host mcp] ipc server closed\n');
  }
};
