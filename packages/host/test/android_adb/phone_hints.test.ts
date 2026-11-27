import { describe, expect, it } from 'vitest';
import { parseDevtoolsSockets, parseForegroundPackage } from '../../src/android_adb/parse.js';
import { phoneTimeoutHint } from '../../src/android_adb/bridge.js';
import { withTimeoutHint, withTimeoutHints } from '../../src/transport/timeout_hints.js';
import type { Transport } from '../../src/transport/types.js';

describe('pid-named browser sockets', () => {
  it('parses chrome_devtools_remote_<pid> with its pid (package resolved later)', () => {
    const unix = '0000: 00000002 00000000 00010000 0001 01 1234 @chrome_devtools_remote_32167\n';
    expect(parseDevtoolsSockets(unix)).toEqual([
      { socket: 'chrome_devtools_remote_32167', kind: 'browser', pid: 32167 },
    ]);
  });
});

describe('parseForegroundPackage', () => {
  it('reads topResumedActivity', () => {
    expect(
      parseForegroundPackage('  topResumedActivity=ActivityRecord{244924155 u0 org.barebrowser/com.google.android.apps.chrome.Main t379}'),
    ).toBe('org.barebrowser');
  });
  it('falls back to mResumedActivity and returns null when absent', () => {
    expect(parseForegroundPackage('  mResumedActivity: ActivityRecord{1 u0 com.android.chrome/x.Main t1}')).toBe('com.android.chrome');
    expect(parseForegroundPackage('nothing here')).toBeNull();
  });
});

describe('phoneTimeoutHint', () => {
  it('names the backgrounded browser and the app in front', () => {
    expect(phoneTimeoutHint('com.android.chrome', 'org.barebrowser')).toMatch(
      /com.android.chrome is in the background.*org.barebrowser/,
    );
  });
  it('says nothing when the browser is in front or the foreground is unknown', () => {
    expect(phoneTimeoutHint('com.android.chrome', 'com.android.chrome')).toBeNull();
    expect(phoneTimeoutHint('com.android.chrome', null)).toBeNull();
  });
});

describe('withTimeoutHints', () => {
  const base = (behaviour: 'error' | 'reject' | 'ok'): Transport =>
    ({
      kind: 'cdp',
      listConnections: () => [],
      sendTo: () => ({ ok: true }),
      close: async () => {},
      request: async () => {
        if (behaviour === 'reject') throw new Error('cdp: Runtime.evaluate timed out after 5000ms');
        return behaviour === 'error'
          ? { type: 'response', requestId: 'r', error: { message: 'cdp: Runtime.evaluate timed out after 5000ms' } }
          : { type: 'response', requestId: 'r', payload: 1 };
      },
    }) as unknown as Transport;
  const env = { type: 'request' as const, requestId: 'r', tool: 'evaluate' };
  const explain = async () => 'bring it to the front';

  it('appends the hint to a timed-out error envelope', async () => {
    const r = await withTimeoutHints(base('error'), explain).request('cdp:x', env);
    expect(r.error?.message).toMatch(/timed out after 5000ms\. bring it to the front/);
  });
  it('appends the hint to a rejected timeout', async () => {
    await expect(withTimeoutHints(base('reject'), explain).request('cdp:x', env)).rejects.toThrow(/bring it to the front/);
  });
  it('leaves successes and non-timeout errors alone', async () => {
    expect((await withTimeoutHints(base('ok'), explain).request('cdp:x', env)).payload).toBe(1);
    expect(withTimeoutHint('boom', 'hint')).toBe('boom');
  });
});
