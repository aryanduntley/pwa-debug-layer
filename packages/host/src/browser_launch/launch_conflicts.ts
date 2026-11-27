/**
 * Sandbox launch conflicts (pure), checked before anything is spawned or
 * created. With several sandbox sessions running at once (one per persona),
 * two mistakes would otherwise go unnoticed:
 *
 *  - port-taken: the debug port is already held by a different managed
 *    launch. launchSandbox treats a live port as "our sandbox is already up"
 *    and attaches, so the caller would get the OTHER profile's browser.
 *  - profile-open: the requested persistent profile is already open on
 *    another port. Chromium's profile lock makes a second spawn on the same
 *    --user-data-dir just open a window in the running instance, so the new
 *    port never comes up.
 *
 * `live` is the launch registry filtered to records whose debug port still
 * answers (stale records from closed browsers must not block a launch).
 */
import type { LaunchRecord } from './registry.js';

export type LaunchConflict =
  | {
      readonly kind: 'port-taken';
      readonly port: number;
      readonly heldBy: LaunchRecord;
    }
  | {
      readonly kind: 'profile-open';
      readonly userDataDir: string;
      readonly openOn: LaunchRecord;
    };

export type SandboxLaunchConflictInput = {
  readonly port: number;
  /** The profile dir to launch; null for a sandbox-temp dir not created yet. */
  readonly userDataDir: string | null;
  readonly live: readonly LaunchRecord[];
};

export const findSandboxLaunchConflict = (
  input: SandboxLaunchConflictInput,
): LaunchConflict | null => {
  const onPort = input.live.find((r) => r.port === input.port);
  if (onPort !== undefined) {
    // Same profile already up on this port: the idempotent attach is fine.
    if (input.userDataDir !== null && onPort.userDataDir === input.userDataDir) {
      return null;
    }
    return Object.freeze({ kind: 'port-taken' as const, port: input.port, heldBy: onPort });
  }
  if (input.userDataDir === null) return null;
  const elsewhere = input.live.find(
    (r) => r.port !== input.port && r.userDataDir === input.userDataDir,
  );
  return elsewhere === undefined
    ? null
    : Object.freeze({
        kind: 'profile-open' as const,
        userDataDir: input.userDataDir,
        openOn: elsewhere,
      });
};

/** The tool-facing explanation and fix for a conflict. */
export const describeLaunchConflict = (
  c: LaunchConflict,
): { readonly message: string; readonly nextSteps: readonly string[] } => {
  if (c.kind === 'port-taken') {
    const who = c.heldBy.userDataDir ?? `${c.heldBy.browser} (${c.heldBy.profileType})`;
    return Object.freeze({
      message: `Port ${c.port} is already used by another managed browser: ${c.heldBy.browser} ${c.heldBy.profileType} at ${who}.`,
      nextSteps: Object.freeze([
        `Pass a different port (each concurrent browser needs its own), or close that browser first with pdl_close_browser({ port: ${c.port} }). pdl_browser_status lists the ports in use.`,
      ]),
    });
  }
  return Object.freeze({
    message: `Profile ${c.userDataDir} is already open in ${c.openOn.browser} on port ${c.openOn.port}. A profile can only be open in one browser at a time.`,
    nextSteps: Object.freeze([
      `Use the running one (port ${c.openOn.port}, ${c.openOn.browserUrl ?? 'its debug URL'}), launch it again with port ${c.openOn.port}, or pick a different profileName for a separate session.`,
    ]),
  });
};
