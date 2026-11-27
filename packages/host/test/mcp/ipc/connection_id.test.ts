import { describe, expect, it } from 'vitest';
import {
  baseExtensionIdOf,
  connectionIdOf,
  isValidInstanceId,
} from '../../../src/mcp/ipc/connection_id.js';

describe('connection_id', () => {
  it('keys a legacy extension by its bare id', () => {
    expect(connectionIdOf('ext-a', undefined)).toBe('ext-a');
  });

  it('keys a per-profile extension as extId#instanceId', () => {
    expect(connectionIdOf('ext-a', 'i1')).toBe('ext-a#i1');
  });

  it('recovers the base extension id', () => {
    expect(baseExtensionIdOf('ext-a#i1')).toBe('ext-a');
    expect(baseExtensionIdOf('ext-a')).toBe('ext-a');
    expect(baseExtensionIdOf('cdp:127.0.0.1:9222:T1')).toBe('cdp:127.0.0.1:9222:T1');
  });

  it('validates instance ids', () => {
    expect(isValidInstanceId('abc_DEF-123')).toBe(true);
    expect(isValidInstanceId('')).toBe(false);
    expect(isValidInstanceId('a#b')).toBe(false);
    expect(isValidInstanceId('x'.repeat(65))).toBe(false);
    expect(isValidInstanceId(5)).toBe(false);
  });
});
