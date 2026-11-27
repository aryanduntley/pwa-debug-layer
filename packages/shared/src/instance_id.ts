/**
 * Per-profile extension instance id, shared by the extension (which creates
 * and stores it) and the host (which validates it from the register frame and
 * keys the connection by it). URL- and log-safe, bounded length, and never
 * contains the '#' the host uses to join it to the extension id.
 */
const INSTANCE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export const isValidInstanceId = (value: unknown): value is string =>
  typeof value === 'string' && INSTANCE_ID_PATTERN.test(value);
