/**
 * Temp-profile cleanup registry (pure closure).
 *
 * sandbox-temp profile dirs are registered here; cleanupAll removes them on
 * host shutdown. Browsers are spawned detached and outlive the host, so a dir a
 * running browser still holds is KEPT (deleting it would pull the profile out
 * from under a live session); a later host reclaims it once that browser has
 * exited (selectReclaimableTempProfiles). removeDir and isInUse are injected
 * so this is testable; node_deps wires the real fs.rmSync, a pgrep-based
 * in-use check and the SIGINT/SIGTERM/exit handlers. Best-effort: per-dir
 * errors are swallowed so one bad dir cannot block the rest.
 */
export type TempCleanupResult = {
  readonly removed: readonly string[];
  readonly kept: readonly string[];
};

export type TempCleanupRegistry = {
  readonly register: (dir: string) => void;
  readonly cleanupAll: () => TempCleanupResult;
  readonly list: () => readonly string[];
};

/** mkdtemp name prefix for sandbox-temp profile dirs (under os.tmpdir()). */
export const TEMP_PROFILE_PREFIX = 'pwa-debug-';

/**
 * Filter a directory listing (os.tmpdir() entries) down to pwa-debug sandbox-
 * temp profiles. Used at boot to detect dirs left by a previous crashed run —
 * graceful shutdown cleans its own, so survivors imply a SIGKILL/crash.
 */
export const filterTempProfileNames = (
  names: readonly string[],
): readonly string[] => names.filter((n) => n.startsWith(TEMP_PROFILE_PREFIX));

/** Grace period before boot reclaim may delete a temp dir (see below). */
export const TEMP_RECLAIM_MIN_AGE_MS = 60_000;

export type LingeringTempProfile = {
  readonly dir: string;
  readonly ageMs: number;
  readonly inUse: boolean;
};

/**
 * Which lingering sandbox-temp dirs a booting host may delete: no process
 * still holds them, and they are older than the grace period. The age check
 * covers the window where another host has just created a dir but its browser
 * has not started yet (nothing references it so far).
 */
export const selectReclaimableTempProfiles = (
  entries: readonly LingeringTempProfile[],
  minAgeMs: number = TEMP_RECLAIM_MIN_AGE_MS,
): readonly string[] =>
  Object.freeze(
    entries.filter((e) => !e.inUse && e.ageMs >= minAgeMs).map((e) => e.dir),
  );

export const createTempCleanupRegistry = (deps: {
  readonly removeDir: (dir: string) => void;
  /** True while a running process (the browser) still references the dir. */
  readonly isInUse?: (dir: string) => boolean;
}): TempCleanupRegistry => {
  const dirs = new Set<string>();
  return Object.freeze({
    register: (dir: string) => {
      dirs.add(dir);
    },
    cleanupAll: (): TempCleanupResult => {
      const removed: string[] = [];
      const kept: string[] = [];
      for (const dir of dirs) {
        let inUse = false;
        try {
          inUse = deps.isInUse?.(dir) ?? false;
        } catch {
          // unknown → treat as free, the pre-existing behaviour
        }
        if (inUse) {
          kept.push(dir);
          continue;
        }
        try {
          deps.removeDir(dir);
          removed.push(dir);
        } catch {
          // best-effort; a lingering temp dir is acceptable across crashes.
        }
      }
      dirs.clear();
      return Object.freeze({
        removed: Object.freeze(removed),
        kept: Object.freeze(kept),
      });
    },
    list: () => Object.freeze([...dirs]),
  });
};
