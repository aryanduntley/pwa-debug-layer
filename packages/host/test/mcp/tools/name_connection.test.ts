import { describe, expect, it } from 'vitest';
import { nameConnectionHandler } from '../../../src/mcp/tools/name_connection.js';
import { keyPressHint } from '../../../src/mcp/tools/interaction_actions.js';
import { resolveTarget } from '../../../src/mcp/tools/target_resolution.js';
import type { PersonaBinding, ToolContext } from '../../../src/mcp/tool_registry.js';
import { createConnectionNameStore } from '../../../src/transport/connection_names.js';

const makeCtx = (ids: readonly string[], launches: readonly PersonaBinding[] = []) => {
  const names = createConnectionNameStore();
  const ctx = {
    ipcServer: {
      listConnections: () =>
        ids.map((extensionId) => ({
          extensionId,
          kind: extensionId.startsWith('cdp:') ? 'cdp' : 'extension',
          connectedAt: 0,
          lastSeenAt: 0,
        })),
    },
    personas: () => [
      ...launches,
      ...names.list().map((n) => ({ name: n.name, browser: 'cdp', connectionId: n.connectionId, source: 'named' as const })),
    ],
    nameConnection: names.set,
    unnameConnection: names.remove,
  } as unknown as ToolContext;
  return ctx;
};

describe('pdl_name_connection', () => {
  it('names a phone connection so extension_id resolves by name', async () => {
    const ctx = makeCtx(['ext#a', 'cdp:127.0.0.1:9230:T1']);
    const r = await nameConnectionHandler({ name: 'bob', connection_id: 'cdp:127.0.0.1:9230:T1' }, ctx);
    expect(r.ok).toBe(true);
    expect(resolveTarget(ctx, 'bob')).toEqual({ ok: true, extensionId: 'cdp:127.0.0.1:9230:T1' });
  });

  it('defaults to the single live connection', async () => {
    const ctx = makeCtx(['cdp:h:1:T']);
    const r = await nameConnectionHandler({ name: 'bob' }, ctx);
    expect((r.data as { connectionId: string }).connectionId).toBe('cdp:h:1:T');
  });

  it('refuses a name a named launch owns', async () => {
    const ctx = makeCtx(['ext#a'], [{ name: 'alice', browser: 'brave', port: 9223, connectionId: 'ext#a', source: 'launch' }]);
    const r = await nameConnectionHandler({ name: 'alice', connection_id: 'ext#a' }, ctx);
    expect(r.ok).toBe(false);
  });

  it('refuses an unknown connection', async () => {
    const r = await nameConnectionHandler({ name: 'bob', connection_id: 'cdp:gone' }, makeCtx(['ext#a']));
    expect(r.ok).toBe(false);
  });

  it('removes a name; a stale name explains how to rename', async () => {
    const ctx = makeCtx(['cdp:h:1:T']);
    await nameConnectionHandler({ name: 'bob', connection_id: 'cdp:h:1:T' }, ctx);
    expect((await nameConnectionHandler({ name: 'bob', remove: true }, ctx)).ok).toBe(true);
    expect((await nameConnectionHandler({ name: 'bob', remove: true }, ctx)).ok).toBe(false);

    const stale = makeCtx(['ext#a']);
    stale.nameConnection!('bob', 'cdp:h:1:OLD');
    const r = resolveTarget(stale, 'bob');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/no longer connected.*pdl_name_connection/);
  });
});

describe('keyPressHint', () => {
  it('flags keys whose browser default action a synthetic press skips', () => {
    expect(keyPressHint('Enter')).toMatch(/pdl_submit/);
    expect(keyPressHint('Tab')).toMatch(/pdl_focus/);
    expect(keyPressHint('a')).toMatch(/pdl_type_sequence/);
    expect(keyPressHint('ArrowDown')).toBeNull();
  });
});
