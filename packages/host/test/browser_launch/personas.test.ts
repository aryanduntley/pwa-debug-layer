import { describe, expect, it } from 'vitest';
import {
  namedLaunches,
  parseLaunchRecords,
  withConnectionId,
  createLaunchRegistry,
  type LaunchRecord,
} from '../../src/browser_launch/registry.js';
import {
  extensionSwWsUrls,
  parseInstanceProbe,
} from '../../src/browser_launch/extension_refresh.js';
import { isValidProfileName } from '../../src/browser_launch/sandbox_paths.js';

const rec = (port: number, extra: Partial<LaunchRecord> = {}): LaunchRecord =>
  Object.freeze({
    browser: 'brave' as const,
    profileType: 'sandbox-persistent' as const,
    port,
    pid: 1,
    browserUrl: `http://127.0.0.1:${port}`,
    launchedAt: 0,
    ...extra,
  });

describe('persona launch records', () => {
  it('namedLaunches keeps only profileName launches', () => {
    expect(
      namedLaunches([
        rec(9222),
        rec(9223, { profileName: 'alice', connectionId: 'ext#a' }),
        rec(9224, { profileName: 'bob' }),
      ]),
    ).toEqual([
      { name: 'alice', browser: 'brave', port: 9223, connectionId: 'ext#a' },
      { name: 'bob', browser: 'brave', port: 9224 },
    ]);
  });

  it('withConnectionId updates only the matching port', () => {
    const out = withConnectionId([rec(9223), rec(9224)], 9224, 'ext#b');
    expect(out[0]?.connectionId).toBeUndefined();
    expect(out[1]?.connectionId).toBe('ext#b');
  });

  it('round-trips profileName/connectionId through persistence parsing', () => {
    const parsed = parseLaunchRecords([
      { ...rec(9223, { profileName: 'alice', connectionId: 'ext#a' }) },
      { ...rec(9224), profileName: 7 },
    ]);
    expect(parsed[0]?.profileName).toBe('alice');
    expect(parsed[0]?.connectionId).toBe('ext#a');
    expect(parsed[1]?.profileName).toBeUndefined();
  });

  it('registry.setConnectionId persists', () => {
    const writes: (readonly LaunchRecord[])[] = [];
    const reg = createLaunchRegistry({ now: () => 5, persist: (r) => writes.push(r) });
    reg.record({ browser: 'brave', profileType: 'sandbox-persistent', port: 9223, pid: 1, browserUrl: null, profileName: 'alice' });
    reg.setConnectionId(9223, 'ext#a');
    expect(reg.list()[0]?.connectionId).toBe('ext#a');
    expect(writes).toHaveLength(2);
  });
});

describe('extension SW instance probe', () => {
  it('lists every extension service worker', () => {
    expect(
      extensionSwWsUrls([
        { type: 'page', url: 'https://x', webSocketDebuggerUrl: 'ws://p' },
        { type: 'service_worker', url: 'chrome-extension://aaa/sw.js', webSocketDebuggerUrl: 'ws://a' },
        { type: 'service_worker', url: 'chrome-extension://bbb/sw.js', webSocketDebuggerUrl: 'ws://b' },
      ]),
    ).toEqual(['ws://a', 'ws://b']);
  });

  it('parses our worker and ignores others', () => {
    expect(parseInstanceProbe({ extensionId: 'ext', instanceId: 'abc123' })).toEqual({
      extensionId: 'ext',
      instanceId: 'abc123',
    });
    expect(parseInstanceProbe({ extensionId: 'other', instanceId: null })).toBeNull();
    expect(parseInstanceProbe(undefined)).toBeNull();
    expect(parseInstanceProbe({ extensionId: 'ext', instanceId: 'bad id' })).toBeNull();
  });
});

describe('profile names vs extension ids', () => {
  it('refuses a name shaped like a bare extension id', () => {
    expect(isValidProfileName('hbfmkcdpaobbhkknplcbihmfcicfcbod')).toBe(false);
    expect(isValidProfileName('alice')).toBe(true);
  });
});

describe('mergeLaunch — re-attach keeps the spawned process', () => {
  it('keeps pid and connectionId when re-attaching to the same profile', async () => {
    const { mergeLaunch } = await import('../../src/browser_launch/registry.js');
    const spawned = rec(9225, { pid: 4242, userDataDir: '/p/carol', profileName: 'carol', connectionId: 'ext#c' });
    const attach = rec(9225, { pid: null, userDataDir: '/p/carol', profileName: 'carol' });
    const out = mergeLaunch([spawned], attach);
    expect(out).toHaveLength(1);
    expect(out[0]?.pid).toBe(4242);
    expect(out[0]?.connectionId).toBe('ext#c');
  });

  it('does not inherit a pid from a different profile on that port', async () => {
    const { mergeLaunch } = await import('../../src/browser_launch/registry.js');
    const out = mergeLaunch(
      [rec(9225, { pid: 4242, userDataDir: '/p/carol' })],
      rec(9225, { pid: null, userDataDir: '/p/dave' }),
    );
    expect(out[0]?.pid).toBeNull();
  });

  it('a fresh spawn replaces the old pid', async () => {
    const { mergeLaunch } = await import('../../src/browser_launch/registry.js');
    const out = mergeLaunch(
      [rec(9225, { pid: 4242, userDataDir: '/p/carol' })],
      rec(9225, { pid: 5555, userDataDir: '/p/carol' }),
    );
    expect(out[0]?.pid).toBe(5555);
  });
});
