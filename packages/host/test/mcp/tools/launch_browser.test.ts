import { describe, it, expect } from 'vitest';
import {
  launchBrowserCore,
  type LaunchBrowserCoreDeps,
} from '../../../src/mcp/tools/launch_browser.js';
import type { BrowserDiscoveryResult } from '../../../src/browser_discovery/types.js';
import type {
  LaunchExistingInput,
  LaunchResult,
  LaunchSandboxInput,
} from '../../../src/browser_launch/types.js';
import type { BrowserVersion } from '../../../src/browser_launch/extension_load.js';
import type { LaunchRecord } from '../../../src/browser_launch/registry.js';

const discovery = (
  browsers: BrowserDiscoveryResult['browsers'],
  defaultBrowser: BrowserDiscoveryResult['defaultBrowser'],
): BrowserDiscoveryResult =>
  Object.freeze({ platform: 'linux', browsers, defaultBrowser });

/** Core deps fake; records the inputs each launch path was given. */
const makeDeps = (opts: {
  discovery: BrowserDiscoveryResult;
  userDataDir?: string | null;
  sandboxDir?: string | null;
  extensionPath?: string | null;
  result?: Partial<LaunchResult>;
  defaultPort?: number;
  version?: BrowserVersion | null;
  live?: readonly LaunchRecord[];
}): LaunchBrowserCoreDeps & {
  launched: LaunchExistingInput[];
  sandboxed: LaunchSandboxInput[];
  recorded: Array<{ port: number; browser: string }>;
} => {
  const launched: LaunchExistingInput[] = [];
  const sandboxed: LaunchSandboxInput[] = [];
  const recorded: Array<{ port: number; browser: string }> = [];
  return {
    launched,
    sandboxed,
    recorded,
    recordLaunch: (result, port) =>
      recorded.push({ port, browser: result.browser }),
    discover: async () => opts.discovery,
    resolveUserDataDir: () =>
      opts.userDataDir === undefined ? '/h/.config/google-chrome' : opts.userDataDir,
    defaultPort: () => opts.defaultPort ?? 9222,
    launch: async (input) => {
      launched.push(input);
      return Object.freeze({
        ok: true,
        browser: input.browser,
        browserUrl: 'http://127.0.0.1:9222',
        profileType: 'existing',
        attached: true,
        action: 'spawn-fresh',
        pid: 99,
        ...opts.result,
      });
    },
    resolveSandboxProfileDir: (browser, mode, _packaging, _env, profileName) =>
      opts.sandboxDir !== undefined
        ? opts.sandboxDir
        : profileName !== undefined
          ? `/h/.pwa-debug/profiles/named/${browser}/${profileName}`
          : `/h/.pwa-debug/profiles/${browser}-${mode}`,
    ...(opts.live !== undefined ? { liveLaunches: async () => opts.live! } : {}),
    resolveExtensionPath: () =>
      opts.extensionPath === undefined ? '/ext/dist' : opts.extensionPath,
    readVersion: async () => opts.version ?? null,
    launchSandbox: async (input) => {
      sandboxed.push(input);
      return Object.freeze({
        ok: true,
        browser: input.browser,
        browserUrl: 'http://127.0.0.1:9222',
        profileType: input.mode,
        attached: true,
        action: 'spawn-fresh',
        pid: 77,
        userDataDir: input.userDataDir,
        // mirror the real launchSandbox: manual-guided spawns degrade (extension
        // not preloaded) so nextStepsFor drops the "preloaded" claim.
        ...(input.loadStrategy === 'manual-guided'
          ? { degradation: 'extension NOT auto-loaded (manual-guided)' }
          : {}),
        ...opts.result,
      });
    },
  };
};

const chrome = Object.freeze({
  browser: 'chrome' as const,
  execPath: '/usr/bin/google-chrome',
  source: 'path' as const,
  packaging: 'native' as const,
  isDefault: true,
});
const brave = Object.freeze({
  browser: 'brave' as const,
  execPath: '/usr/bin/brave-browser',
  source: 'path' as const,
  packaging: 'native' as const,
  isDefault: false,
});
const chromiumSnap = Object.freeze({
  browser: 'chromium' as const,
  execPath: '/snap/bin/chromium',
  source: 'standard-path' as const,
  packaging: 'snap' as const,
  isDefault: false,
});
const chromiumFlatpak = Object.freeze({
  browser: 'chromium' as const,
  execPath: 'org.chromium.Chromium',
  source: 'flatpak' as const,
  packaging: 'flatpak' as const,
  isDefault: false,
  appId: 'org.chromium.Chromium',
});

describe('launchBrowserCore', () => {
  it('launches the system-default browser when none requested', async () => {
    const deps = makeDeps({ discovery: discovery([chrome, brave], 'chrome') });
    const res = await launchBrowserCore({}, 'linux', {}, deps);
    expect(res.ok).toBe(true);
    expect(deps.launched[0]).toMatchObject({
      browser: 'chrome',
      execPath: '/usr/bin/google-chrome',
      port: 9222,
      userDataDir: '/h/.config/google-chrome',
    });
    expect(deps.recorded).toEqual([{ port: 9222, browser: 'chrome' }]);
  });

  it('existing mode: flags debugPortBlockedOnDefaultProfile for Chromium >= 136', async () => {
    const deps = makeDeps({
      discovery: discovery([chrome], 'chrome'),
      version: { brand: 'google-chrome', major: 148 },
    });
    await launchBrowserCore({}, 'linux', {}, deps);
    expect(deps.launched[0]?.debugPortBlockedOnDefaultProfile).toBe(true);
  });

  it('existing mode: does not flag the port block below 136 (or when version unknown)', async () => {
    const deps = makeDeps({
      discovery: discovery([chrome], 'chrome'),
      version: { brand: 'google-chrome', major: 135 },
    });
    await launchBrowserCore({}, 'linux', {}, deps);
    expect(deps.launched[0]?.debugPortBlockedOnDefaultProfile).toBe(false);
    const deps2 = makeDeps({ discovery: discovery([chrome], 'chrome') }); // version null
    await launchBrowserCore({}, 'linux', {}, deps2);
    expect(deps2.launched[0]?.debugPortBlockedOnDefaultProfile).toBe(false);
  });

  it('honours an explicit browser request', async () => {
    const deps = makeDeps({ discovery: discovery([chrome, brave], 'chrome') });
    await launchBrowserCore({ browser: 'brave' }, 'linux', {}, deps);
    expect(deps.launched[0]?.browser).toBe('brave');
  });

  it('passes a custom port through', async () => {
    const deps = makeDeps({ discovery: discovery([chrome], 'chrome') });
    await launchBrowserCore({ port: 9333 }, 'linux', {}, deps);
    expect(deps.launched[0]?.port).toBe(9333);
  });

  it('falls back to the injected default port (launch.defaultPort setting)', async () => {
    const deps = makeDeps({
      discovery: discovery([chrome], 'chrome'),
      defaultPort: 9444,
    });
    await launchBrowserCore({}, 'linux', {}, deps);
    expect(deps.launched[0]?.port).toBe(9444);
  });

  it('errors when the requested browser is not installed', async () => {
    const deps = makeDeps({ discovery: discovery([chrome], 'chrome') });
    const res = await launchBrowserCore({ browser: 'edge' }, 'linux', {}, deps);
    expect(res.ok).toBe(false);
    expect(res.error).toContain("'edge'");
    expect(deps.launched).toHaveLength(0);
  });

  it('errors when no browser is detected at all', async () => {
    const deps = makeDeps({ discovery: discovery([], null) });
    const res = await launchBrowserCore({}, 'linux', {}, deps);
    expect(res.ok).toBe(false);
    expect(res.error).toContain('No Chromium-family browser');
  });

  it('errors when the user-data-dir cannot be resolved', async () => {
    const deps = makeDeps({
      discovery: discovery([chrome], 'chrome'),
      userDataDir: null,
    });
    const res = await launchBrowserCore({}, 'linux', {}, deps);
    expect(res.ok).toBe(false);
    expect(res.error).toContain('user-data-dir');
  });

  it('surfaces the degradation message in next_steps for new-window', async () => {
    const deps = makeDeps({
      discovery: discovery([chrome], 'chrome'),
      result: {
        action: 'new-window',
        attached: false,
        browserUrl: null,
        degradation: 'CDP unavailable — restart to enable.',
      },
    });
    const res = await launchBrowserCore({}, 'linux', {}, deps);
    expect(res.ok).toBe(true);
    expect(res.next_steps[0]).toContain('CDP unavailable');
  });

  it('includes the chrome-devtools-mcp registration snippet on attach', async () => {
    const deps = makeDeps({
      discovery: discovery([chrome], 'chrome'),
      result: { action: 'attach', attached: true, pid: null },
    });
    const res = await launchBrowserCore({}, 'linux', {}, deps);
    expect(res.next_steps[0]).toContain('claude mcp add chrome-devtools');
    expect(res.next_steps[0]).toContain('http://127.0.0.1:9222');
  });

  it('threads the flatpak app-id into the launch input + appends flatpak guidance', async () => {
    const deps = makeDeps({
      discovery: discovery([chromiumFlatpak], 'chromium'),
      userDataDir: '/h/.var/app/org.chromium.Chromium/config/chromium',
    });
    const res = await launchBrowserCore(
      { browser: 'chromium' },
      'linux',
      {},
      deps,
    );
    expect(res.ok).toBe(true);
    expect(deps.launched[0]).toMatchObject({
      browser: 'chromium',
      execPath: 'org.chromium.Chromium',
      appId: 'org.chromium.Chromium',
    });
    const steps = res.next_steps.join(' ');
    expect(steps).toContain('Developer Mode');
    expect(steps).toContain('debug toggle');
    expect(steps).toContain('--filesystem=host org.chromium.Chromium');
  });

  it('does NOT append flatpak guidance for a native browser', async () => {
    const deps = makeDeps({ discovery: discovery([chrome], 'chrome') });
    const res = await launchBrowserCore({}, 'linux', {}, deps);
    expect(res.next_steps.join(' ')).not.toContain('Developer Mode');
  });

  it('with snap+flatpak both present and no packaging: picks snap, lists flatpak as an alternative', async () => {
    const deps = makeDeps({
      discovery: discovery([chromiumSnap, chromiumFlatpak], 'chromium'),
    });
    const res = await launchBrowserCore(
      { browser: 'chromium' },
      'linux',
      {},
      deps,
    );
    expect(deps.launched[0]?.execPath).toBe('/snap/bin/chromium'); // snap preferred over flatpak
    const steps = res.next_steps.join(' ');
    expect(steps).toContain('also installed as: flatpak');
    expect(steps).toContain("packaging='flatpak'");
  });

  it('packaging=flatpak targets the flatpak app even when snap is also present', async () => {
    const deps = makeDeps({
      discovery: discovery([chromiumSnap, chromiumFlatpak], 'chromium'),
      userDataDir: '/h/.var/app/org.chromium.Chromium/config/chromium',
    });
    const res = await launchBrowserCore(
      { browser: 'chromium', packaging: 'flatpak' },
      'linux',
      {},
      deps,
    );
    expect(deps.launched[0]).toMatchObject({
      browser: 'chromium',
      execPath: 'org.chromium.Chromium',
      appId: 'org.chromium.Chromium',
    });
    // packaging explicitly requested → no "also installed as" choice hint.
    expect(res.next_steps.join(' ')).not.toContain('also installed as');
    expect(res.next_steps.join(' ')).toContain('Developer Mode'); // flatpak guidance still present
  });

  it('threads extraArgs into the existing-mode launch input', async () => {
    const deps = makeDeps({ discovery: discovery([chrome], 'chrome') });
    await launchBrowserCore(
      { extraArgs: ['--enable-speech-dispatcher'] },
      'linux',
      {},
      deps,
    );
    expect(deps.launched[0]?.extraArgs).toEqual(['--enable-speech-dispatcher']);
  });

  it('omits extraArgs from the launch input when not supplied', async () => {
    const deps = makeDeps({ discovery: discovery([chrome], 'chrome') });
    await launchBrowserCore({}, 'linux', {}, deps);
    expect(deps.launched[0]?.extraArgs).toBeUndefined();
  });

  it('errors when the requested packaging is not installed', async () => {
    const deps = makeDeps({
      discovery: discovery([chromiumSnap], 'chromium'),
    });
    const res = await launchBrowserCore(
      { browser: 'chromium', packaging: 'flatpak' },
      'linux',
      {},
      deps,
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain("packaging 'flatpak'");
    expect(deps.launched).toHaveLength(0);
  });

  it('returns a discovery-failure error when discover throws', async () => {
    const deps: LaunchBrowserCoreDeps = {
      discover: async () => {
        throw new Error('boom');
      },
      resolveUserDataDir: () => '/x',
      defaultPort: () => 9222,
      launch: async () => {
        throw new Error('should not reach');
      },
      resolveSandboxProfileDir: () => '/x',
      resolveExtensionPath: () => '/x',
      launchSandbox: async () => {
        throw new Error('should not reach');
      },
      recordLaunch: () => {},
    };
    const res = await launchBrowserCore({}, 'linux', {}, deps);
    expect(res.ok).toBe(false);
    expect(res.error).toContain('discovery failed');
  });
});

describe('launchBrowserCore — sandbox modes', () => {
  it('routes sandbox-persistent through launchSandbox with the resolved dir + extension', async () => {
    const deps = makeDeps({ discovery: discovery([chrome], 'chrome') });
    const res = await launchBrowserCore(
      { mode: 'sandbox-persistent' },
      'linux',
      {},
      deps,
    );
    expect(res.ok).toBe(true);
    expect(deps.launched).toHaveLength(0);
    expect(deps.sandboxed[0]).toMatchObject({
      browser: 'chrome',
      execPath: '/usr/bin/google-chrome',
      port: 9222,
      userDataDir: '/h/.pwa-debug/profiles/chrome-sandbox-persistent',
      extensionPath: '/ext/dist',
      mode: 'sandbox-persistent',
    });
    // version unreadable (fake → null) → optimistic load-flag strategy
    expect(deps.sandboxed[0]?.loadStrategy).toBe('load-flag');
    expect(res.next_steps.join(' ')).toContain('preloaded');
  });

  it('threads extraArgs into the sandbox launch input', async () => {
    const deps = makeDeps({ discovery: discovery([chrome], 'chrome') });
    await launchBrowserCore(
      { mode: 'sandbox-persistent', extraArgs: ['--enable-speech-dispatcher'] },
      'linux',
      {},
      deps,
    );
    expect(deps.sandboxed[0]?.extraArgs).toEqual(['--enable-speech-dispatcher']);
  });

  it('routes sandbox-temp through launchSandbox', async () => {
    const deps = makeDeps({ discovery: discovery([brave], 'brave') });
    await launchBrowserCore(
      { browser: 'brave', mode: 'sandbox-temp' },
      'linux',
      {},
      deps,
    );
    expect(deps.sandboxed[0]?.mode).toBe('sandbox-temp');
    expect(deps.sandboxed[0]?.browser).toBe('brave');
  });

  it('non-Google Chromium (Brave) preloads via the flag regardless of version', async () => {
    const deps = makeDeps({
      discovery: discovery([brave], 'brave'),
      version: { brand: 'brave', major: 148 },
    });
    const res = await launchBrowserCore(
      { browser: 'brave', mode: 'sandbox-persistent' },
      'linux',
      {},
      deps,
    );
    expect(deps.sandboxed[0]?.loadStrategy).toBe('load-flag');
    expect(res.next_steps.join(' ')).not.toContain('Load unpacked');
  });

  it('branded Google Chrome 142+ → manual-guided strategy + Load-unpack guidance', async () => {
    const deps = makeDeps({
      discovery: discovery([chrome], 'chrome'),
      version: { brand: 'google-chrome', major: 148 },
    });
    const res = await launchBrowserCore(
      { mode: 'sandbox-persistent' },
      'linux',
      {},
      deps,
    );
    expect(res.ok).toBe(true);
    expect(deps.sandboxed[0]?.loadStrategy).toBe('manual-guided');
    const steps = res.next_steps.join(' ');
    expect(steps).toContain('Load unpacked');
    expect(steps).toContain('/ext/dist');
    expect(steps).toContain('Developer mode');
    // steers to a browser where the flag still works
    expect(steps).toContain('brave');
    // must NOT contradict itself with the generic "preloaded" claim
    expect(steps).not.toContain('extension preloaded');
  });

  it('branded Google Chrome 137-141 → escape-hatch strategy (still preloads)', async () => {
    const deps = makeDeps({
      discovery: discovery([chrome], 'chrome'),
      version: { brand: 'google-chrome', major: 139 },
    });
    const res = await launchBrowserCore(
      { mode: 'sandbox-persistent' },
      'linux',
      {},
      deps,
    );
    expect(deps.sandboxed[0]?.loadStrategy).toBe('load-flag-escape-hatch');
    expect(res.next_steps.join(' ')).not.toContain('Load unpacked');
  });

  it('errors when the sandbox profile dir cannot be resolved', async () => {
    const deps = makeDeps({
      discovery: discovery([chrome], 'chrome'),
      sandboxDir: null,
    });
    const res = await launchBrowserCore(
      { mode: 'sandbox-persistent' },
      'linux',
      {},
      deps,
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain('profile dir');
    expect(deps.sandboxed).toHaveLength(0);
  });

  it('errors with build/install guidance when the extension is missing', async () => {
    const deps = makeDeps({
      discovery: discovery([chrome], 'chrome'),
      extensionPath: null,
    });
    const res = await launchBrowserCore(
      { mode: 'sandbox-temp' },
      'linux',
      {},
      deps,
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain('pwa-debug extension');
    expect(res.next_steps.join(' ')).toContain('PWA_DEBUG_EXTENSION_PATH');
    expect(deps.sandboxed).toHaveLength(0);
  });
});

describe('launchBrowserCore — named profiles + concurrent-launch guards', () => {
  const rec = (port: number, userDataDir: string): LaunchRecord =>
    Object.freeze({
      browser: 'brave' as const,
      profileType: 'sandbox-persistent' as const,
      port,
      pid: 1,
      browserUrl: `http://127.0.0.1:${port}`,
      userDataDir,
      launchedAt: 0,
    });
  const alice = '/h/.pwa-debug/profiles/named/brave/alice';

  it('launches a named persistent profile in its own dir', async () => {
    const deps = makeDeps({ discovery: discovery([brave], 'brave'), live: [] });
    const r = await launchBrowserCore(
      { browser: 'brave', mode: 'sandbox-persistent', profileName: 'alice', port: 9223 },
      'linux',
      {},
      deps,
    );
    expect(r.ok).toBe(true);
    expect(deps.sandboxed[0]?.userDataDir).toBe(alice);
    expect(deps.sandboxed[0]?.port).toBe(9223);
  });

  it('refuses profileName outside sandbox-persistent', async () => {
    const deps = makeDeps({ discovery: discovery([brave], 'brave') });
    const r = await launchBrowserCore(
      { browser: 'brave', mode: 'sandbox-temp', profileName: 'alice' },
      'linux',
      {},
      deps,
    );
    expect(r.ok).toBe(false);
    expect(deps.sandboxed).toHaveLength(0);
  });

  it('refuses a port another managed browser holds (instead of attaching to it)', async () => {
    const deps = makeDeps({ discovery: discovery([brave], 'brave'), live: [rec(9223, alice)] });
    const r = await launchBrowserCore(
      { browser: 'brave', mode: 'sandbox-persistent', profileName: 'bob', port: 9223 },
      'linux',
      {},
      deps,
    );
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).toMatch(/Port 9223 is already used/);
    expect(deps.sandboxed).toHaveLength(0);
  });

  it('refuses a sandbox-temp launch on a held port before creating its dir', async () => {
    let resolved = 0;
    const base = makeDeps({ discovery: discovery([brave], 'brave'), live: [rec(9223, alice)] });
    const deps = {
      ...base,
      resolveSandboxProfileDir: (...a: Parameters<typeof base.resolveSandboxProfileDir>) => {
        resolved += 1;
        return base.resolveSandboxProfileDir(...a);
      },
    };
    const r = await launchBrowserCore(
      { browser: 'brave', mode: 'sandbox-temp', port: 9223 },
      'linux',
      {},
      deps,
    );
    expect(r.ok).toBe(false);
    expect(resolved).toBe(0);
  });

  it('refuses a profile already open on another port', async () => {
    const deps = makeDeps({ discovery: discovery([brave], 'brave'), live: [rec(9223, alice)] });
    const r = await launchBrowserCore(
      { browser: 'brave', mode: 'sandbox-persistent', profileName: 'alice', port: 9224 },
      'linux',
      {},
      deps,
    );
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).toMatch(/already open in brave on port 9223/);
  });

  it('allows re-launching the same profile on its own port (idempotent attach)', async () => {
    const deps = makeDeps({ discovery: discovery([brave], 'brave'), live: [rec(9223, alice)] });
    const r = await launchBrowserCore(
      { browser: 'brave', mode: 'sandbox-persistent', profileName: 'alice', port: 9223 },
      'linux',
      {},
      deps,
    );
    expect(r.ok).toBe(true);
    expect(deps.sandboxed).toHaveLength(1);
  });
});

describe('launchBrowserCore — persona identification', () => {
  it('identifies the named launch and returns how to target it', async () => {
    const recorded: unknown[] = [];
    const base = makeDeps({ discovery: discovery([brave], 'brave'), live: [] });
    const deps = {
      ...base,
      identifyConnection: async () => 'ext#a',
      recordLaunch: (_r: unknown, port: number, persona?: unknown) => recorded.push({ port, persona }),
    };
    const r = await launchBrowserCore(
      { browser: 'brave', mode: 'sandbox-persistent', profileName: 'alice', port: 9223 },
      'linux',
      {},
      deps,
    );
    expect(r.ok).toBe(true);
    expect((r.data as { persona?: unknown }).persona).toEqual({ name: 'alice', connectionId: 'ext#a' });
    expect(recorded).toEqual([{ port: 9223, persona: { profileName: 'alice', connectionId: 'ext#a' } }]);
    expect(r.next_steps.join(' ')).toMatch(/extension_id: 'alice'/);
  });

  it('still succeeds when the connection is not identified in time', async () => {
    const base = makeDeps({ discovery: discovery([brave], 'brave'), live: [] });
    const r = await launchBrowserCore(
      { browser: 'brave', mode: 'sandbox-persistent', profileName: 'alice', port: 9223 },
      'linux',
      {},
      { ...base, identifyConnection: async () => null },
    );
    expect(r.ok).toBe(true);
    expect((r.data as { persona?: { connectionId: unknown } }).persona?.connectionId).toBeNull();
  });
});
