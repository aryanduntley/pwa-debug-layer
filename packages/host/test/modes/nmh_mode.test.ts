import { describe, it, expect } from 'vitest';
import { extensionIdFromOrigin, resolveRegistration } from '../../src/modes/nmh_mode.js';

describe('extensionIdFromOrigin', () => {
  it('extracts id from a typical chrome-extension origin', () => {
    expect(extensionIdFromOrigin('chrome-extension://abcdefghijklmnop/')).toBe(
      'abcdefghijklmnop',
    );
  });

  it('accepts an origin without a trailing slash', () => {
    expect(extensionIdFromOrigin('chrome-extension://abcdef')).toBe('abcdef');
  });

  it('rejects an origin missing the chrome-extension scheme', () => {
    expect(() => extensionIdFromOrigin('https://example.com/')).toThrow(
      /cannot derive extensionId/,
    );
  });

  it('rejects an empty origin', () => {
    expect(() => extensionIdFromOrigin('')).toThrow(/cannot derive extensionId/);
  });

  it('rejects an origin with a path beyond the id', () => {
    expect(() =>
      extensionIdFromOrigin('chrome-extension://abc/extra/path'),
    ).toThrow(/cannot derive extensionId/);
  });

  it('rejects an origin with port-style colon in the id position', () => {
    expect(() => extensionIdFromOrigin('chrome-extension://host:8080/')).toThrow(
      /cannot derive extensionId/,
    );
  });
});

describe('resolveRegistration', () => {
  it('registers without an instance id when no frame arrived', () => {
    expect(resolveRegistration('ext', null)).toEqual({
      extensionId: 'ext',
      consumedFirst: false,
    });
  });

  it('does not consume a non-register first frame', () => {
    expect(
      resolveRegistration('ext', { type: 'response', requestId: 'r1' }),
    ).toEqual({ extensionId: 'ext', consumedFirst: false });
  });

  it('takes the instance id from the extension register frame', () => {
    expect(
      resolveRegistration('ext', { type: 'register', extensionId: 'ext', instanceId: 'i1' }),
    ).toEqual({ extensionId: 'ext', instanceId: 'i1', consumedFirst: true });
  });

  it('keeps the origin id and warns when the frame claims another id', () => {
    const r = resolveRegistration('ext', {
      type: 'register',
      extensionId: 'spoof',
      instanceId: 'i1',
    });
    expect(r.extensionId).toBe('ext');
    expect(r.instanceId).toBe('i1');
    expect(r.warning).toMatch(/spoof/);
  });
});
