import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextLinkKind, openNativeLink, openWebSocketLink } from '../../src/native_link/link_port.js';

describe('nextLinkKind', () => {
  it('switches to the WebSocket link after a native setup error', () => {
    expect(nextLinkKind('native', 'Access to native messaging is unauthorized for this extension.')).toBe('websocket');
    expect(nextLinkKind('native', 'Specified native messaging host not found.')).toBe('websocket');
  });
  it('keeps the kind for transient closes', () => {
    expect(nextLinkKind('native', 'Native host has exited.')).toBe('native');
    expect(nextLinkKind('websocket', 'websocket closed (1006)')).toBe('websocket');
  });
});

describe('openNativeLink', () => {
  it('reports a throwing connectNative as an immediate close', async () => {
    const link = openNativeLink(() => { throw new Error('no host'); }, () => '');
    const reason = await new Promise<string>((r) => link.onClose(r));
    expect(reason).toBe('no host');
    expect(() => link.post({})).toThrow();
  });
  it('relays messages and the lastError on disconnect', () => {
    let onMsg: ((m: unknown) => void) | null = null;
    let onDisc: (() => void) | null = null;
    const posted: unknown[] = [];
    const link = openNativeLink(
      () => ({
        postMessage: (m: unknown) => posted.push(m),
        onMessage: { addListener: (l: (m: unknown) => void) => { onMsg = l; } },
        onDisconnect: { addListener: (l: () => void) => { onDisc = l; } },
      }),
      () => 'Native host has exited.',
    );
    const got: unknown[] = [];
    const closes: string[] = [];
    link.onMessage((m) => got.push(m));
    link.onClose((r) => closes.push(r));
    link.post({ a: 1 });
    onMsg!({ b: 2 });
    onDisc!();
    expect(posted).toEqual([{ a: 1 }]);
    expect(got).toEqual([{ b: 2 }]);
    expect(closes).toEqual(['Native host has exited.']);
  });
});

describe('openWebSocketLink', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const fakeSocket = () => {
    const listeners: Record<string, ((ev: { data?: unknown; code?: number }) => void)[]> = {};
    const sent: string[] = [];
    const ws = {
      readyState: 0,
      send: (d: string) => { sent.push(d); },
      close: () => {},
      addEventListener: (t: string, l: (ev: { data?: unknown; code?: number }) => void) => { (listeners[t] ??= []).push(l); },
    };
    const fire = (t: string, ev: { data?: unknown; code?: number } = {}) => (listeners[t] ?? []).forEach((l) => l(ev));
    return { ws, sent, fire };
  };

  it('queues until open, then sends, relays JSON and keeps alive', () => {
    const f = fakeSocket();
    const link = openWebSocketLink('ws://x', () => f.ws);
    const got: unknown[] = [];
    link.onMessage((m) => got.push(m));
    link.post({ type: 'register' });
    expect(f.sent).toEqual([]);
    f.ws.readyState = 1;
    f.fire('open');
    expect(f.sent).toEqual(['{"type":"register"}']);
    f.fire('message', { data: '{"type":"event","tool":"settings_snapshot"}' });
    expect(got).toEqual([{ type: 'event', tool: 'settings_snapshot' }]);
    vi.advanceTimersByTime(20_000);
    expect(f.sent.at(-1)).toBe('{"type":"event","tool":"keepalive"}');
  });

  it('closes once with the code and stops keepalives', () => {
    const f = fakeSocket();
    const link = openWebSocketLink('ws://x', () => f.ws);
    const closes: string[] = [];
    link.onClose((r) => closes.push(r));
    f.ws.readyState = 1;
    f.fire('open');
    f.fire('close', { code: 1006 });
    f.fire('close', { code: 1006 });
    expect(closes).toEqual(['websocket closed (1006)']);
    const before = f.sent.length;
    vi.advanceTimersByTime(60_000);
    expect(f.sent.length).toBe(before);
    expect(() => link.post({})).toThrow();
  });
});
