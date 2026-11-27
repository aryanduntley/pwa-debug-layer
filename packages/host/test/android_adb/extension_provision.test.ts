import { describe, expect, it } from 'vitest';
import {
  COMMAND_LINE_FILE,
  REMOTE_EXTENSION_DIR,
  pickExtensionBrowser,
  planExtensionLoad,
  planExtensionRemove,
} from '../../src/android_adb/extension_provision.js';
import { androidLoadExtensionHandler } from '../../src/mcp/tools/android_extension.js';
import type { ToolContext } from '../../src/mcp/tool_registry.js';
import { createConnectionNameStore } from '../../src/transport/connection_names.js';

describe('planExtensionLoad', () => {
  it('pushes, enables the command-line file, reverses the link port and restarts', () => {
    const plan = planExtensionLoad({ pkg: 'org.barebrowser', localDir: '/x/ext', linkPort: 47230 });
    const cmds = plan.map((s) => s.args.join(' '));
    expect(cmds).toEqual([
      `shell rm -rf ${REMOTE_EXTENSION_DIR}`,
      `push /x/ext ${REMOTE_EXTENSION_DIR}`,
      `shell chmod -R a+rX ${REMOTE_EXTENSION_DIR}`,
      'shell am set-debug-app --persistent org.barebrowser',
      `shell echo "_ --load-extension=${REMOTE_EXTENSION_DIR}" > ${COMMAND_LINE_FILE}`,
      'reverse tcp:47230 tcp:47230',
      'shell am force-stop org.barebrowser',
      'shell monkey -p org.barebrowser -c android.intent.category.LAUNCHER 1',
    ]);
  });

  it('remove undoes it and restarts', () => {
    expect(planExtensionRemove('org.barebrowser').map((s) => s.args.join(' '))).toEqual([
      `shell rm -f ${COMMAND_LINE_FILE}`,
      'shell am clear-debug-app',
      `shell rm -rf ${REMOTE_EXTENSION_DIR}`,
      'shell am force-stop org.barebrowser',
      'shell monkey -p org.barebrowser -c android.intent.category.LAUNCHER 1',
    ]);
  });
});

describe('pickExtensionBrowser', () => {
  const chrome = { socket: 'chrome_devtools_remote', kind: 'chrome' as const, package: 'com.android.chrome' };
  const bare = { socket: 'chrome_devtools_remote_4768', kind: 'browser' as const, pid: 4768, package: 'org.barebrowser' };
  it('picks the only extension-capable browser', () => {
    expect(pickExtensionBrowser([chrome, bare], undefined)).toEqual({ ok: true, pkg: 'org.barebrowser' });
  });
  it('refuses stock Chrome and reports none / several', () => {
    expect(pickExtensionBrowser([], 'com.android.chrome').ok).toBe(false);
    expect(pickExtensionBrowser([chrome], undefined).ok).toBe(false);
    const other = { ...bare, socket: 'x_devtools_remote_1', package: 'com.kiwibrowser.browser' };
    const r = pickExtensionBrowser([bare, other], undefined);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/org.barebrowser, com.kiwibrowser.browser/);
  });
});

describe('pdl_android_load_extension handler', () => {
  const makeCtx = (connectAfterProvision: string | null) => {
    let conns: string[] = [];
    const names = createConnectionNameStore();
    const ctx = {
      ipcServer: {
        listConnections: () => conns.map((extensionId) => ({ extensionId, kind: 'extension', connectedAt: 0, lastSeenAt: 0 })),
      },
      personas: () => names.list().map((n) => ({ name: n.name, browser: 'extension', connectionId: n.connectionId, source: 'named' as const })),
      nameConnection: names.set,
      unnameConnection: names.remove,
      android: {
        devices: async () => ({ ok: true }),
        attach: async () => ({ ok: true }),
        provisionExtension: async () => {
          if (connectAfterProvision !== null) conns = [...conns, connectAfterProvision];
          return { ok: true, serial: 'S1', browser: 'org.barebrowser', removed: false, steps: ['a', 'b'] };
        },
      },
    } as unknown as ToolContext;
    return ctx;
  };

  it('returns the new connection and names it', async () => {
    const ctx = makeCtx('ext#bare1');
    const r = await androidLoadExtensionHandler({ name: 'dave', wait_ms: 1000 }, ctx);
    expect(r.ok).toBe(true);
    expect((r.data as { connectionId: string }).connectionId).toBe('ext#bare1');
    expect(ctx.personas!().find((p) => p.name === 'dave')?.connectionId).toBe('ext#bare1');
  });

  it('explains when no extension connects in time', async () => {
    const r = await androidLoadExtensionHandler({ wait_ms: 0 }, makeCtx(null));
    expect(r.ok).toBe(false);
    expect(r.next_steps.join(' ')).toMatch(/CRX/);
  });
});
