/**
 * Minimal RFC 6455 framing for the host's WebSocket link (server side).
 * Pure: the handshake key transform, frame encoding (server frames are never
 * masked) and an incremental decoder that unmasks client frames and joins
 * fragmented messages. Only what the extension link needs: text messages,
 * ping/pong and close. No extensions (permessage-deflate is not negotiated).
 */
import { createHash } from 'node:crypto';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/** Max size of one message (frames joined); larger ones close the link. */
export const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;

export const OPCODE = Object.freeze({
  continuation: 0x0,
  text: 0x1,
  binary: 0x2,
  close: 0x8,
  ping: 0x9,
  pong: 0xa,
});

/** Sec-WebSocket-Accept for a client's Sec-WebSocket-Key. */
export const acceptKeyFor = (clientKey: string): string =>
  createHash('sha1').update(clientKey + WS_GUID).digest('base64');

/** One complete server frame (FIN set, unmasked). */
export const encodeFrame = (opcode: number, payload: Uint8Array): Buffer => {
  const len = payload.length;
  const head =
    len < 126
      ? Buffer.from([0x80 | opcode, len])
      : len < 0x10000
        ? Buffer.from([0x80 | opcode, 126, len >> 8, len & 0xff])
        : (() => {
            const b = Buffer.alloc(10);
            b[0] = 0x80 | opcode;
            b[1] = 127;
            b.writeBigUInt64BE(BigInt(len), 2);
            return b;
          })();
  return Buffer.concat([head, payload]);
};

export const encodeText = (text: string): Buffer => encodeFrame(OPCODE.text, Buffer.from(text, 'utf8'));

/** Close frame with a status code (and optional reason). */
export const encodeClose = (code: number, reason = ''): Buffer => {
  const r = Buffer.from(reason, 'utf8');
  const p = Buffer.alloc(2 + r.length);
  p.writeUInt16BE(code, 0);
  r.copy(p, 2);
  return encodeFrame(OPCODE.close, p);
};

/** A decoded message (fragments joined) or control frame. */
export type WsMessage =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'binary'; readonly data: Buffer }
  | { readonly kind: 'ping'; readonly data: Buffer }
  | { readonly kind: 'pong' }
  | { readonly kind: 'close'; readonly code?: number };

export type WsDecodeResult =
  | { readonly ok: true; readonly messages: readonly WsMessage[] }
  | { readonly ok: false; readonly error: string };

export type WsDecoder = { readonly push: (chunk: Buffer) => WsDecodeResult };

/**
 * Incremental client-frame decoder. Client frames must be masked (RFC 6455
 * 5.1); an unmasked one, an oversized message or a stray continuation is a
 * protocol error and the caller closes the link.
 */
export const createWsDecoder = (): WsDecoder => {
  let buf: Buffer = Buffer.alloc(0);
  let fragments: Buffer[] = [];
  let fragmentOpcode: number | null = null;
  let fragmentBytes = 0;

  const push = (chunk: Buffer): WsDecodeResult => {
    buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
    const messages: WsMessage[] = [];
    for (;;) {
      if (buf.length < 2) break;
      const b0 = buf[0]!;
      const b1 = buf[1]!;
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buf.length < 4) break;
        len = buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buf.length < 10) break;
        const big = buf.readBigUInt64BE(2);
        if (big > BigInt(MAX_MESSAGE_BYTES)) return { ok: false, error: 'frame too large' };
        len = Number(big);
        offset = 10;
      }
      if (!masked) return { ok: false, error: 'client frame not masked' };
      if (len > MAX_MESSAGE_BYTES) return { ok: false, error: 'frame too large' };
      if (buf.length < offset + 4 + len) break;
      const mask = buf.subarray(offset, offset + 4);
      const payload = Buffer.from(buf.subarray(offset + 4, offset + 4 + len));
      for (let i = 0; i < payload.length; i += 1) payload[i] = payload[i]! ^ mask[i % 4]!;
      buf = buf.subarray(offset + 4 + len);

      if (opcode === OPCODE.close) {
        messages.push({ kind: 'close', ...(payload.length >= 2 ? { code: payload.readUInt16BE(0) } : {}) });
        continue;
      }
      if (opcode === OPCODE.ping) {
        messages.push({ kind: 'ping', data: payload });
        continue;
      }
      if (opcode === OPCODE.pong) {
        messages.push({ kind: 'pong' });
        continue;
      }
      if (opcode === OPCODE.continuation) {
        if (fragmentOpcode === null) return { ok: false, error: 'continuation without a started message' };
      } else if (opcode === OPCODE.text || opcode === OPCODE.binary) {
        if (fragmentOpcode !== null) return { ok: false, error: 'new message before the previous one finished' };
        fragmentOpcode = opcode;
      } else {
        return { ok: false, error: `unsupported opcode ${opcode}` };
      }
      fragments.push(payload);
      fragmentBytes += payload.length;
      if (fragmentBytes > MAX_MESSAGE_BYTES) return { ok: false, error: 'message too large' };
      if (fin) {
        const data = Buffer.concat(fragments);
        messages.push(fragmentOpcode === OPCODE.text ? { kind: 'text', text: data.toString('utf8') } : { kind: 'binary', data });
        fragments = [];
        fragmentOpcode = null;
        fragmentBytes = 0;
      }
    }
    return { ok: true, messages };
  };

  return Object.freeze({ push });
};
