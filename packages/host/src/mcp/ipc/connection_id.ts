/**
 * Connection identity for extension (native-messaging) connections.
 *
 * Every browser profile loads the extension under the SAME extension id (the
 * manifest pins a key), so the id alone cannot tell two browsers apart. Each
 * profile's extension keeps its own random instanceId in chrome.storage.local
 * and sends it in its register frame; the host keys the connection by
 * `<extensionId>#<instanceId>`. A legacy extension that sends no instanceId
 * keys by the bare extension id, exactly as before.
 */

import { isValidInstanceId } from '@pwa-debug/shared';

export { isValidInstanceId };

/** Separator between the extension id and the per-profile instance id. */
export const INSTANCE_SEPARATOR = '#';

/** The connection key for an extension connection. */
export const connectionIdOf = (
  extensionId: string,
  instanceId: string | undefined,
): string =>
  instanceId === undefined
    ? extensionId
    : `${extensionId}${INSTANCE_SEPARATOR}${instanceId}`;

/**
 * The extension id a connection id belongs to. A bare extension id and a CDP
 * connection id ('cdp:…', which never contains the separator) come back
 * unchanged.
 */
export const baseExtensionIdOf = (connectionId: string): string => {
  const at = connectionId.indexOf(INSTANCE_SEPARATOR);
  return at === -1 ? connectionId : connectionId.slice(0, at);
};
