/**
 * Connection names: a persona-style alias from a name to a live connection id
 * of any kind (an extension connection, extId#instanceId, or a CDP connection
 * such as a phone tab). Lets connections pwa-debug did not launch with a
 * profileName (phones, the user's existing profile) be targeted by name.
 *
 * Persistence is deliberately narrow, because pwa-debug is for testing and
 * fresh sessions are the norm: only names of EXTENSION connections are saved
 * (their ids are stable for a browser profile; CDP ids change on every
 * attach), and a saved name expires once its connection has not been seen
 * live for NAME_MAX_AGE_MS. The goal is to survive a rare host restart in the
 * middle of a test run, not to carry names between runs.
 */

/** A saved name older than this (since its connection was last live) is dropped. */
export const NAME_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export type ConnectionNames = ReadonlyMap<string, string>;

export type SavedName = {
  readonly name: string;
  readonly connectionId: string;
  /** When the connection was last seen live (epoch ms). */
  readonly lastSeenAt: number;
};

/** Only extension connections keep their id across restarts. */
export const isPersistableConnection = (connectionId: string): boolean =>
  !connectionId.startsWith('cdp:');

/** Bind `name` to `connectionId`, replacing any earlier binding of that name. */
export const withName = (
  names: ConnectionNames,
  name: string,
  connectionId: string,
): ConnectionNames => new Map([...names, [name, connectionId]]);

/** Drop `name`; unchanged when it was not bound. */
export const withoutName = (names: ConnectionNames, name: string): ConnectionNames =>
  new Map([...names].filter(([n]) => n !== name));

/** Validate a saved-names file; malformed entries are dropped, never thrown. */
export const parseSavedNames = (raw: unknown): readonly SavedName[] =>
  Object.freeze(
    (Array.isArray(raw) ? raw : []).flatMap((e: unknown) => {
      if (e === null || typeof e !== 'object') return [];
      const o = e as Record<string, unknown>;
      return typeof o['name'] === 'string' &&
        typeof o['connectionId'] === 'string' &&
        typeof o['lastSeenAt'] === 'number'
        ? [Object.freeze({ name: o['name'], connectionId: o['connectionId'], lastSeenAt: o['lastSeenAt'] })]
        : [];
    }),
  );

/** Saved names still worth restoring: persistable and seen within maxAgeMs. */
export const freshSavedNames = (
  saved: readonly SavedName[],
  now: number,
  maxAgeMs: number = NAME_MAX_AGE_MS,
): readonly SavedName[] =>
  Object.freeze(
    saved.filter((s) => isPersistableConnection(s.connectionId) && now - s.lastSeenAt <= maxAgeMs),
  );

/**
 * What to write: persistable names only, with lastSeenAt refreshed for those
 * whose connection is live now.
 */
export const namesToSave = (
  entries: readonly SavedName[],
  isLive: (connectionId: string) => boolean,
  now: number,
): readonly SavedName[] =>
  Object.freeze(
    entries
      .filter((e) => isPersistableConnection(e.connectionId))
      .map((e) => (isLive(e.connectionId) ? Object.freeze({ ...e, lastSeenAt: now }) : e)),
  );

export type ConnectionNameStore = {
  readonly set: (name: string, connectionId: string) => void;
  /** True when the name existed. */
  readonly remove: (name: string) => boolean;
  /** Drop every name pointing at one of these connections (e.g. unloaded extension). */
  readonly removeForConnections: (connectionIds: readonly string[]) => void;
  readonly list: () => readonly { readonly name: string; readonly connectionId: string }[];
  /** Refresh last-seen times of live connections and save (host shutdown). */
  readonly checkpoint: () => Promise<void>;
};

export type ConnectionNameStoreDeps = {
  readonly now?: () => number;
  /** Names restored from the previous host (already filtered by freshSavedNames). */
  readonly initial?: readonly SavedName[];
  readonly isLive?: (connectionId: string) => boolean;
  /** Write the saved names; omitted -> in memory only. */
  readonly persist?: (saved: readonly SavedName[]) => Promise<void>;
};

export const createConnectionNameStore = (deps: ConnectionNameStoreDeps = {}): ConnectionNameStore => {
  const now = deps.now ?? Date.now;
  const isLive = deps.isLive ?? (() => false);
  let entries: readonly SavedName[] = Object.freeze([...(deps.initial ?? [])]);

  const save = (): Promise<void> =>
    deps.persist === undefined
      ? Promise.resolve()
      : deps.persist(namesToSave(entries, isLive, now())).catch(() => undefined);

  return Object.freeze({
    set: (name: string, connectionId: string) => {
      entries = Object.freeze([
        ...entries.filter((e) => e.name !== name),
        Object.freeze({ name, connectionId, lastSeenAt: now() }),
      ]);
      void save();
    },
    remove: (name: string) => {
      const had = entries.some((e) => e.name === name);
      entries = Object.freeze(entries.filter((e) => e.name !== name));
      if (had) void save();
      return had;
    },
    removeForConnections: (connectionIds: readonly string[]) => {
      const drop = new Set(connectionIds);
      const kept = entries.filter((e) => !drop.has(e.connectionId));
      if (kept.length === entries.length) return;
      entries = Object.freeze(kept);
      void save();
    },
    list: () =>
      Object.freeze(entries.map((e) => Object.freeze({ name: e.name, connectionId: e.connectionId }))),
    checkpoint: save,
  });
};
