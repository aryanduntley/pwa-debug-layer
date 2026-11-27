import { describe, expect, it } from 'vitest';
import {
  describeLaunchConflict,
  findSandboxLaunchConflict,
} from '../../src/browser_launch/launch_conflicts.js';
import type { LaunchRecord } from '../../src/browser_launch/registry.js';

const rec = (port: number, userDataDir?: string): LaunchRecord =>
  Object.freeze({
    browser: 'brave' as const,
    profileType: 'sandbox-persistent' as const,
    port,
    pid: 1,
    browserUrl: `http://127.0.0.1:${port}`,
    ...(userDataDir !== undefined && { userDataDir }),
    launchedAt: 0,
  });

describe('findSandboxLaunchConflict', () => {
  it('no conflict on a free port with a closed profile', () => {
    expect(findSandboxLaunchConflict({ port: 9224, userDataDir: '/p/bob', live: [rec(9223, '/p/alice')] })).toBeNull();
  });
  it('port-taken when a different profile holds the port', () => {
    const c = findSandboxLaunchConflict({ port: 9223, userDataDir: '/p/bob', live: [rec(9223, '/p/alice')] });
    expect(c?.kind).toBe('port-taken');
  });
  it('port-taken for a not-yet-created temp dir on a held port', () => {
    expect(findSandboxLaunchConflict({ port: 9223, userDataDir: null, live: [rec(9223, '/p/alice')] })?.kind).toBe('port-taken');
  });
  it('port-taken when an existing-mode launch (no dir) holds the port', () => {
    expect(findSandboxLaunchConflict({ port: 9222, userDataDir: '/p/bob', live: [rec(9222)] })?.kind).toBe('port-taken');
  });
  it('same profile on its own port is fine (attach)', () => {
    expect(findSandboxLaunchConflict({ port: 9223, userDataDir: '/p/alice', live: [rec(9223, '/p/alice')] })).toBeNull();
  });
  it('profile-open when the profile runs on another port', () => {
    const c = findSandboxLaunchConflict({ port: 9224, userDataDir: '/p/alice', live: [rec(9223, '/p/alice')] });
    expect(c?.kind).toBe('profile-open');
  });
  it('describes both conflicts with a fix', () => {
    const a = describeLaunchConflict({ kind: 'port-taken', port: 9223, heldBy: rec(9223, '/p/alice') });
    expect(a.message).toMatch(/\/p\/alice/);
    expect(a.nextSteps[0]).toMatch(/different port/);
    const b = describeLaunchConflict({ kind: 'profile-open', userDataDir: '/p/alice', openOn: rec(9223, '/p/alice') });
    expect(b.message).toMatch(/port 9223/);
  });
});
