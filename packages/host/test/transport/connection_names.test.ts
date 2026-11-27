import { describe, expect, it } from 'vitest';
import {
  createConnectionNameStore,
  withName,
  withoutName,
} from '../../src/transport/connection_names.js';

describe('connection names', () => {
  it('binds, rebinds and drops names without mutating', () => {
    const a = withName(new Map(), 'bob', 'cdp:1');
    const b = withName(a, 'bob', 'cdp:2');
    expect(a.get('bob')).toBe('cdp:1');
    expect(b.get('bob')).toBe('cdp:2');
    expect(withoutName(b, 'bob').has('bob')).toBe(false);
  });

  it('store lists and reports removals', () => {
    const s = createConnectionNameStore();
    s.set('bob', 'cdp:1');
    s.set('dana', 'ext#d');
    expect(s.list()).toEqual([
      { name: 'bob', connectionId: 'cdp:1' },
      { name: 'dana', connectionId: 'ext#d' },
    ]);
    expect(s.remove('bob')).toBe(true);
    expect(s.remove('bob')).toBe(false);
  });
});

describe('connection name persistence', () => {
  it('restores only fresh, extension-connection names', async () => {
    const { freshSavedNames, parseSavedNames, NAME_MAX_AGE_MS } = await import('../../src/transport/connection_names.js');
    const now = 10 * NAME_MAX_AGE_MS;
    const saved = parseSavedNames([
      { name: 'dave', connectionId: 'ext#bare', lastSeenAt: now - 1000 },
      { name: 'old', connectionId: 'ext#gone', lastSeenAt: now - NAME_MAX_AGE_MS - 1 },
      { name: 'tab', connectionId: 'cdp:127.0.0.1:9223:T', lastSeenAt: now },
      { name: 7 },
    ]);
    expect(saved).toHaveLength(3);
    expect(freshSavedNames(saved, now).map((s) => s.name)).toEqual(['dave']);
  });

  it('saves extension names only, refreshing last-seen for live ones', async () => {
    const writes: unknown[] = [];
    let t = 1000;
    const s = createConnectionNameStore({
      now: () => t,
      isLive: (id) => id === 'ext#live',
      persist: async (saved) => {
        writes.push(saved);
      },
    });
    s.set('dave', 'ext#live');
    s.set('tab', 'cdp:h:1:T');
    expect(writes.at(-1)).toEqual([{ name: 'dave', connectionId: 'ext#live', lastSeenAt: 1000 }]);
    t = 5000;
    await s.checkpoint();
    expect(writes.at(-1)).toEqual([{ name: 'dave', connectionId: 'ext#live', lastSeenAt: 5000 }]);
    expect(s.list().map((n) => n.name)).toEqual(['dave', 'tab']);
  });

  it('a restored store resolves the name again; unloading drops it', () => {
    const s = createConnectionNameStore({ initial: [{ name: 'dave', connectionId: 'ext#bare', lastSeenAt: 1 }] });
    expect(s.list()).toEqual([{ name: 'dave', connectionId: 'ext#bare' }]);
    s.removeForConnections(['ext#bare']);
    expect(s.list()).toEqual([]);
  });
});
