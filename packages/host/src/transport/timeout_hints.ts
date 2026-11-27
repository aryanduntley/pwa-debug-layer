import type { IpcResponseEnvelope } from '../mcp/ipc/envelope.js';
import type { Transport } from './types.js';

/** Explain a timeout on a connection, or null when there is nothing to add. */
export type TimeoutExplainer = (connectionId: string) => Promise<string | null>;

const TIMEOUT_RE = /timed out/i;

/** Pure: append a hint to a timed-out error message (unchanged otherwise). */
export const withTimeoutHint = (message: string, hint: string | null): string =>
  hint === null || !TIMEOUT_RE.test(message) ? message : `${message}. ${hint}`;

/**
 * Wrap a transport so a timed-out request carries the explainer's hint in its
 * error, whether the transport resolves with an error envelope or rejects.
 * Used for phone connections, where the usual cause is the browser sitting in
 * the background (Android freezes it), which the generic timeout hides.
 */
export const withTimeoutHints = (transport: Transport, explain: TimeoutExplainer): Transport => {
  const hintFor = async (id: string, message: string): Promise<string> =>
    TIMEOUT_RE.test(message) ? withTimeoutHint(message, await explain(id).catch(() => null)) : message;

  const request: Transport['request'] = async (id, env, opts) => {
    let response: IpcResponseEnvelope;
    try {
      response = await transport.request(id, env, opts);
    } catch (err) {
      throw new Error(await hintFor(id, (err as Error).message));
    }
    if (response.error === undefined) return response;
    const message = await hintFor(id, response.error.message);
    return message === response.error.message
      ? response
      : Object.freeze({ ...response, error: Object.freeze({ message }) });
  };

  return Object.freeze({ ...transport, request });
};
