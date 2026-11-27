import { describe, expect, it, vi } from 'vitest';
import {
  RECONNECT_MAX_MS,
  buildRegisterFrame,
  generateInstanceId,
  isSetupError,
  loadOrCreateInstanceId,
  reconnectDelayMs,
} from '../../src/native_link/native_link.js';

const uuid = () => '0123abcd-4567-89ef-0123-456789abcdef';

describe('native_link', () => {
  it('generates a 16-char hex instance id', () => {
    expect(generateInstanceId(uuid)).toBe('0123abcd456789ef');
  });

  it('reuses a stored instance id', async () => {
    const write = vi.fn();
    const id = await loadOrCreateInstanceId(
      { read: async () => 'stored_1', write },
      uuid,
    );
    expect(id).toBe('stored_1');
    expect(write).not.toHaveBeenCalled();
  });

  it('creates and stores an id when none (or an invalid one) is stored', async () => {
    const write = vi.fn(async () => {});
    expect(
      await loadOrCreateInstanceId({ read: async () => 'bad id!', write }, uuid),
    ).toBe('0123abcd456789ef');
    expect(write).toHaveBeenCalledWith('0123abcd456789ef');
  });

  it('never rejects when storage fails', async () => {
    const id = await loadOrCreateInstanceId(
      {
        read: async () => {
          throw new Error('no storage');
        },
        write: async () => {
          throw new Error('no storage');
        },
      },
      uuid,
    );
    expect(id).toBe('0123abcd456789ef');
  });

  it('builds the register frame', () => {
    expect(buildRegisterFrame('ext', 'i1')).toEqual({
      type: 'register',
      extensionId: 'ext',
      instanceId: 'i1',
    });
  });

  it('classifies setup errors (no retry) vs transient disconnects', () => {
    expect(isSetupError('Specified native messaging host not found.')).toBe(true);
    expect(isSetupError('Access to the specified native messaging host is forbidden.')).toBe(true);
    expect(isSetupError('Native host has exited.')).toBe(false);
    expect(isSetupError('')).toBe(false);
  });

  it('backs off exponentially and caps', () => {
    expect(reconnectDelayMs(0)).toBe(1000);
    expect(reconnectDelayMs(1)).toBe(2000);
    expect(reconnectDelayMs(3)).toBe(8000);
    expect(reconnectDelayMs(20)).toBe(RECONNECT_MAX_MS);
  });
});
