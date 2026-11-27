import { isSwRequestEnvelope, routeRequest } from './request_router.js';
import {
  createEventSink,
  isPageEventSwMessage,
  type EventSink,
} from './sw_event_sink/sw_event_sink.js';
import { createSwLifecycleProducer } from './sw_lifecycle/sw_lifecycle.js';
import type { CapturedEvent } from './captures/types.js';
import { attachFrameId } from './frame_meta/attach_frame_id.js';
import {
  createSettingsCache,
  type ExtSettingsCache,
} from './ext_settings_cache/ext_settings_cache.js';
import { shouldCaptureEvent } from './capture_gate/capture_gate.js';
import {
  INSTANCE_ID_STORAGE_KEY,
  buildRegisterFrame,
  loadOrCreateInstanceId,
  reconnectDelayMs,
  type InstanceIdStore,
} from './native_link/native_link.js';
import {
  nextLinkKind,
  openNativeLink,
  openWebSocketLink,
  type LinkKind,
  type LinkPort,
} from './native_link/link_port.js';
import { wsLinkUrl } from '@pwa-debug/shared';

type SettingsEventMessage = {
  readonly type: 'event';
  readonly tool: 'settings_snapshot' | 'settings_changed';
  readonly payload?: unknown;
};

const isSettingsEventMessage = (msg: unknown): msg is SettingsEventMessage => {
  if (msg === null || typeof msg !== 'object') return false;
  const m = msg as Record<string, unknown>;
  return (
    m['type'] === 'event' &&
    (m['tool'] === 'settings_snapshot' || m['tool'] === 'settings_changed')
  );
};

const HOST_NAME = 'com.pwa_debug.host';
const CAPTURES_EVENT_TOOL = 'captures';

type PortRef = { current: LinkPort | null };

/**
 * Per-SW-lifetime link state: this profile's instance id, retry count, and
 * which link to use (native messaging until the browser refuses it).
 */
type LinkState = { readonly instanceId: string; attempts: number; kind: LinkKind };

const chromeInstanceIdStore: InstanceIdStore = Object.freeze({
  read: async (): Promise<unknown> => {
    const got = await chrome.storage.local.get(INSTANCE_ID_STORAGE_KEY);
    return got[INSTANCE_ID_STORAGE_KEY];
  },
  write: async (id: string): Promise<void> => {
    await chrome.storage.local.set({ [INSTANCE_ID_STORAGE_KEY]: id });
  },
});

const installEventSinkListener = (sink: EventSink): void => {
  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (!isPageEventSwMessage(msg)) return;
    sink.handle(attachFrameId(msg.event as CapturedEvent, sender.frameId));
  });
};

const logSetupHint = (extId: string, errorMessage: string): void => {
  console.warn(
    `[pwa-debug/sw] native messaging unavailable for this extension: ${errorMessage}\n` +
      `[pwa-debug/sw] Switching to the WebSocket link (${wsLinkUrl()}). On a phone the host maps it with adb reverse.\n` +
      `[pwa-debug/sw] For native messaging on desktop instead, ask the MCP client to call host_register_extension { extension_id: "${extId}" } and reload this extension.`,
  );
};

const openLink = (kind: LinkKind): LinkPort =>
  kind === 'native'
    ? openNativeLink(
        () => chrome.runtime.connectNative(HOST_NAME),
        () => chrome.runtime.lastError?.message ?? '',
      )
    : openWebSocketLink(wsLinkUrl(), (url) => new WebSocket(url));

const connectHost = (
  sink: EventSink,
  portRef: PortRef,
  settingsCache: ExtSettingsCache,
  link: LinkState,
): void => {
  const extId = chrome.runtime.id;
  console.log(
    `[pwa-debug/sw] connecting to host over ${link.kind === 'native' ? `native messaging (${HOST_NAME})` : wsLinkUrl()} (instance ${link.instanceId})`,
  );
  const port = openLink(link.kind);
  portRef.current = port;

  // First frame: tells the host which browser profile this is, so it keeps
  // one connection per profile instead of one per extension id.
  try {
    port.post(buildRegisterFrame(extId, link.instanceId));
  } catch (err) {
    console.warn('[pwa-debug/sw] register post failed:', (err as Error).message);
  }

  port.onMessage((msg) => {
    // Anything from the host proves the link works: reset the backoff.
    link.attempts = 0;
    if (isSwRequestEnvelope(msg)) {
      routeRequest(msg, { sink }).then(
        (response) => {
          try {
            port.post(response);
          } catch (err) {
            console.warn('[pwa-debug/sw] post failed:', (err as Error).message);
          }
        },
        (err: Error) => {
          console.warn('[pwa-debug/sw] routeRequest rejected (should not happen):', err.message);
        },
      );
      return;
    }
    if (isSettingsEventMessage(msg)) {
      if (msg.tool === 'settings_snapshot') {
        const r = settingsCache.applySnapshot(msg.payload);
        console.log(`[pwa-debug/sw] settings_snapshot applied (${r.applied} keys)`);
      } else {
        const r = settingsCache.applyChange(msg.payload);
        if (!r.applied) {
          console.warn('[pwa-debug/sw] settings_changed dropped (invalid payload):', msg.payload);
        }
      }
      return;
    }
    console.log('[pwa-debug/sw] from host:', msg);
  });

  port.onClose((reason) => {
    if (portRef.current === port) portRef.current = null;
    const next = nextLinkKind(link.kind, reason);
    if (next !== link.kind) {
      logSetupHint(extId, reason);
      link.kind = next;
      link.attempts = 0;
      connectHost(sink, portRef, settingsCache, link);
      return;
    }
    console.log(`[pwa-debug/sw] ${link.kind} link closed${reason ? `: ${reason}` : ' (clean)'}`);
    // Host restarted or not running yet: retry with capped backoff. If the SW
    // is torn down first, the next SW start connects anyway.
    const delay = reconnectDelayMs(link.attempts);
    link.attempts += 1;
    console.log(`[pwa-debug/sw] reconnecting in ${delay}ms`);
    setTimeout(() => {
      if (portRef.current === null) connectHost(sink, portRef, settingsCache, link);
    }, delay);
  });
};

export const bootstrap = (): void => {
  chrome.runtime.onInstalled.addListener((details) => {
    console.log('[pwa-debug/sw] installed:', details.reason);
  });
  console.log(`[pwa-debug/sw] id=${chrome.runtime.id}`);
  console.log('[pwa-debug/sw] up');

  const portRef: PortRef = { current: null };
  const extensionId = chrome.runtime.id;

  const sendEventEnvelope = (events: readonly CapturedEvent[]): void => {
    const port = portRef.current;
    if (port === null) return;
    try {
      port.post({
        type: 'event',
        tool: CAPTURES_EVENT_TOOL,
        extensionId,
        payload: { events },
      });
    } catch (err) {
      console.warn(
        '[pwa-debug/sw] event flush post failed:',
        (err as Error).message,
      );
    }
  };

  const settingsCache = createSettingsCache();
  const sink = createEventSink({
    logger: (event) => {
      console.log('[pwa-debug/sw] event', event.kind, event);
    },
    forwardEvents: sendEventEnvelope,
    // Re-reads settings on every event so live host pushes (T3) take effect
    // without an extension reload (M7 acceptance).
    shouldRecord: (event) => shouldCaptureEvent(event, settingsCache.getAll()),
  });
  installEventSinkListener(sink);
  createSwLifecycleProducer({ sink });
  void loadOrCreateInstanceId(chromeInstanceIdStore, () =>
    crypto.randomUUID(),
  ).then((instanceId) => {
    connectHost(sink, portRef, settingsCache, { instanceId, attempts: 0, kind: 'native' });
  });
};

bootstrap();
