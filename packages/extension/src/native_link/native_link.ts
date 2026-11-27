/**
 * The extension's side of its native-messaging link to the pwa-debug host:
 * a per-profile instance id (so the host can tell two browser profiles apart
 * even though both load the extension under the same id), the register frame
 * that carries it, and the reconnect policy after the port drops.
 */

import { isValidInstanceId } from '@pwa-debug/shared';

/** chrome.storage.local key holding this profile's instance id. */
export const INSTANCE_ID_STORAGE_KEY = 'pwaDebugInstanceId';

export type InstanceIdStore = {
  readonly read: () => Promise<unknown>;
  readonly write: (id: string) => Promise<void>;
};

/** A fresh instance id: 16 hex chars from a random UUID. */
export const generateInstanceId = (randomUuid: () => string): string =>
  randomUuid().replace(/-/g, '').slice(0, 16);

/**
 * This profile's instance id: the stored one, or a new one that is stored for
 * next time. Never rejects; if storage fails the id still works for this SW
 * lifetime (the host just sees a new id after the next SW restart).
 */
export const loadOrCreateInstanceId = async (
  store: InstanceIdStore,
  randomUuid: () => string,
): Promise<string> => {
  try {
    const existing = await store.read();
    if (isValidInstanceId(existing)) return existing;
  } catch {
    // fall through to a new id
  }
  const id = generateInstanceId(randomUuid);
  try {
    await store.write(id);
  } catch {
    // not persisted; still usable now
  }
  return id;
};

export type RegisterFrame = {
  readonly type: 'register';
  readonly extensionId: string;
  readonly instanceId: string;
};

/** The first frame the SW posts after connectNative. */
export const buildRegisterFrame = (
  extensionId: string,
  instanceId: string,
): RegisterFrame =>
  Object.freeze({ type: 'register' as const, extensionId, instanceId });

const SETUP_ERROR_PATTERN = /not found|forbidden|access/i;

/**
 * True when a disconnect means the native host is not installed or not
 * allowed for this extension. Retrying cannot fix that; the user has to
 * register the host first.
 */
export const isSetupError = (message: string): boolean =>
  SETUP_ERROR_PATTERN.test(message);

export const RECONNECT_BASE_MS = 1000;
export const RECONNECT_MAX_MS = 30_000;

/** Delay before reconnect attempt `attempt` (0-based): doubling, capped. */
export const reconnectDelayMs = (attempt: number): number =>
  Math.min(RECONNECT_BASE_MS * 2 ** Math.max(0, attempt), RECONNECT_MAX_MS);
