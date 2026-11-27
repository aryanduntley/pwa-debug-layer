import { describe, expect, it } from 'vitest';
import { resolvePersona, resolveTarget } from '../../../src/mcp/tools/target_resolution.js';
import type { PersonaBinding, ToolContext } from '../../../src/mcp/tool_registry.js';

const ctxWith = (
  ids: readonly string[],
  personas: readonly PersonaBinding[] = [],
  relearned: number[] = [],
): ToolContext =>
  ({
    personas: () => personas,
    relearnPersona: (port: number) => relearned.push(port),
    ipcServer: {
      listConnections: () =>
        ids.map((extensionId) => ({
          extensionId,
          kind: extensionId.startsWith('cdp:') ? 'cdp' : 'extension',
          connectedAt: 0,
          lastSeenAt: 0,
        })),
    },
  }) as unknown as ToolContext;

describe('resolveTarget', () => {
  it('matches an exact connection id', () => {
    expect(resolveTarget(ctxWith(['ext#a', 'ext#b']), 'ext#b')).toEqual({
      ok: true,
      extensionId: 'ext#b',
    });
  });

  it('resolves a bare extension id to its only per-instance connection', () => {
    expect(resolveTarget(ctxWith(['ext#a', 'cdp:h:1:T']), 'ext')).toEqual({
      ok: true,
      extensionId: 'ext#a',
    });
  });

  it('refuses a bare extension id shared by several profiles, listing them', () => {
    const r = resolveTarget(ctxWith(['ext#a', 'ext#b']), 'ext');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/ext#a, ext#b/);
  });

  it('still errors for an unknown id', () => {
    const r = resolveTarget(ctxWith(['ext#a']), 'other');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/no connected NMH/);
  });

  it('auto-picks a single connection when no id is given', () => {
    expect(resolveTarget(ctxWith(['ext#a']), undefined)).toEqual({
      ok: true,
      extensionId: 'ext#a',
    });
  });
});

describe('resolveTarget — persona names', () => {
  const alice: PersonaBinding = { name: 'alice', browser: 'brave', port: 9223, connectionId: 'ext#a' };
  const bob: PersonaBinding = { name: 'bob', browser: 'brave', port: 9224, connectionId: 'ext#b' };

  it('resolves a persona name to its live connection', () => {
    expect(resolveTarget(ctxWith(['ext#a', 'ext#b'], [alice, bob]), 'bob')).toEqual({
      ok: true,
      extensionId: 'ext#b',
    });
  });

  it('prefers an exact connection id over a persona name', () => {
    const odd: PersonaBinding = { name: 'ext#a', browser: 'brave', port: 1, connectionId: 'ext#b' };
    expect(resolveTarget(ctxWith(['ext#a', 'ext#b'], [odd]), 'ext#a')).toEqual({
      ok: true,
      extensionId: 'ext#a',
    });
  });

  it('asks to retry and relearns when the connection is not identified yet', () => {
    const relearned: number[] = [];
    const r = resolveTarget(
      ctxWith(['ext#a'], [{ name: 'carol', browser: 'brave', port: 9225 }], relearned),
      'carol',
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/not identified yet/);
    expect(relearned).toEqual([9225]);
  });

  it('reports a closed persona with the relaunch call', () => {
    const r = resolveTarget(ctxWith(['ext#b'], [alice, bob]), 'alice');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/profileName: 'alice', port: 9223/);
  });
});

describe('resolvePersona', () => {
  it('refuses a name open in two browsers', () => {
    const r = resolvePersona(
      'alice',
      [
        { name: 'alice', browser: 'brave', port: 9223, connectionId: 'ext#a' },
        { name: 'alice', browser: 'chromium', port: 9230, connectionId: 'ext#c' },
      ],
      new Set(['ext#a', 'ext#c']),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/ext#a, ext#c/);
  });
});

describe('resolveTarget — unknown persona hint', () => {
  it('suggests launching a persona when the id looks like a profile name', () => {
    const r = resolveTarget(ctxWith(['ext#a']), 'dave');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/profileName: 'dave'/);
  });
});
