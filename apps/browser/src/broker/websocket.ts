// The server side of a WebSocket (RFC 6455), small enough to read whole: the broker takes connections only after the upgrade passed its checks
// (the browser-box spec, rule 7), so only something holding the start's secret ever reaches these frames. Messages arrive whole, as text or
// bytes; pings are answered here; a message past `maxMessage` bytes closes the connection with 1009.
import { createHash } from "node:crypto";
import type { Duplex } from "node:stream";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const OPCODE = { continuation: 0, text: 1, binary: 2, close: 8, ping: 9, pong: 10 } as const;
const CLOSE_TIMEOUT_MS = 2000;
export const CLOSE_CODES = { normal: 1000, protocol: 1002, badData: 1007, policy: 1008, tooBig: 1009, error: 1011 } as const;

/** The `Sec-WebSocket-Accept` that answers a client's `Sec-WebSocket-Key`. */
export function acceptKey(key: string): string {
  return createHash("sha1").update(`${key}${GUID}`).digest("base64");
}

export interface WebSocketEvents {
  message(data: string | Uint8Array): void;
  /** Once, when the connection is gone, with the code the peer sent or 1006 for none. */
  close(code: number): void;
}

/** Writes the 101 that opens a WebSocket on `socket`, naming `protocol`, and takes it over. `head` is what the HTTP parser read past the request. */
export function openWebSocket(socket: Duplex, head: Uint8Array, key: string, protocol: string | undefined, maxMessage: number): ServerWebSocket {
  const lines = ["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${acceptKey(key)}`];
  if (protocol !== undefined) {
    lines.push(`Sec-WebSocket-Protocol: ${protocol}`);
  }
  socket.write(`${lines.join("\r\n")}\r\n\r\n`);
  return new ServerWebSocket(socket, head, maxMessage);
}

/** One WebSocket the broker accepted. */
export class ServerWebSocket {
  readonly #socket: Duplex;
  readonly #maxMessage: number;
  #buffer: Buffer = Buffer.alloc(0);
  #fragments: Buffer[] = [];
  #fragmentType: number | undefined;
  #fragmentBytes = 0;
  #events: WebSocketEvents | undefined;
  #closeSent: boolean = false;
  #closed: boolean = false;
  #closeCode: number = 1006;

  constructor(socket: Duplex, head: Uint8Array, maxMessage: number) {
    this.#socket = socket;
    this.#maxMessage = maxMessage;
    socket.on("data", (chunk: Buffer) => this.#read(chunk));
    socket.on("close", () => this.#gone());
    socket.on("error", () => this.#gone());
    socket.on("end", () => socket.end());
    if (head.byteLength > 0) {
      queueMicrotask(() => this.#read(Buffer.from(head)));
    }
  }

  /** Where its messages and its close go: set once, right after it opens. */
  listen(events: WebSocketEvents): void {
    this.#events = events;
  }

  get open(): boolean {
    return !this.#closeSent && !this.#closed;
  }

  /** Bytes written to this connection that its peer's network has not taken yet: a sender that must not pile up waits for none. */
  get buffered(): number {
    return this.#socket.writableLength;
  }

  send(data: string | Uint8Array): void {
    if (this.open) {
      this.#socket.write(
        frame(typeof data === "string" ? OPCODE.text : OPCODE.binary, typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data)),
      );
    }
  }

  /** Sends a close with `code` and ends the connection once the peer answers, or after 2 seconds. */
  close(code: number = CLOSE_CODES.normal): void {
    if (this.#closeSent || this.#closed) {
      return;
    }
    this.#closeSent = true;
    this.#closeCode = code;
    const payload = Buffer.alloc(2);
    payload.writeUInt16BE(code);
    this.#socket.write(frame(OPCODE.close, payload));
    setTimeout(() => this.#socket.destroy(), CLOSE_TIMEOUT_MS).unref();
  }

  #read(chunk: Buffer): void {
    this.#buffer = this.#buffer.length === 0 ? chunk : Buffer.concat([this.#buffer, chunk]);
    while (!this.#closed) {
      const parsed = parseFrame(this.#buffer);
      if (parsed === undefined) {
        return;
      }
      if (parsed === "invalid" || parsed.length > this.#maxMessage) {
        this.#fail(parsed === "invalid" ? CLOSE_CODES.protocol : CLOSE_CODES.tooBig);
        return;
      }
      if (!parsed.complete) {
        return;
      }
      this.#buffer = this.#buffer.subarray(parsed.end);
      this.#frame(parsed.fin, parsed.opcode, parsed.payload);
    }
  }

  #frame(fin: boolean, opcode: number, payload: Buffer): void {
    if (opcode >= OPCODE.close) {
      this.#control(fin, opcode, payload);
      return;
    }
    if ((opcode === OPCODE.continuation) === (this.#fragmentType === undefined) || opcode > OPCODE.binary) {
      this.#fail(CLOSE_CODES.protocol);
      return;
    }
    const type = this.#fragmentType ?? opcode;
    this.#fragmentBytes += payload.length;
    if (this.#fragmentBytes > this.#maxMessage) {
      this.#fail(CLOSE_CODES.tooBig);
      return;
    }
    this.#fragments.push(payload);
    if (!fin) {
      this.#fragmentType = type;
      return;
    }
    const whole = Buffer.concat(this.#fragments);
    this.#fragments = [];
    this.#fragmentType = undefined;
    this.#fragmentBytes = 0;
    this.#deliver(type, whole);
  }

  #deliver(type: number, whole: Buffer): void {
    if (type === OPCODE.binary) {
      this.#events?.message(new Uint8Array(whole));
      return;
    }
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(whole);
    } catch {
      this.#fail(CLOSE_CODES.badData);
      return;
    }
    this.#events?.message(text);
  }

  #control(fin: boolean, opcode: number, payload: Buffer): void {
    if (!fin || payload.length > 125) {
      this.#fail(CLOSE_CODES.protocol);
      return;
    }
    if (opcode === OPCODE.ping) {
      if (this.open) {
        this.#socket.write(frame(OPCODE.pong, payload));
      }
      return;
    }
    if (opcode === OPCODE.close) {
      this.#closeCode = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
      if (!this.#closeSent) {
        this.#closeSent = true;
        this.#socket.write(frame(OPCODE.close, payload.subarray(0, 2)));
      }
      this.#socket.end();
    }
  }

  #fail(code: number): void {
    this.close(code);
    this.#buffer = Buffer.alloc(0);
  }

  #gone(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#events?.close(this.#closeCode);
  }
}

/** A frame whose header is read: whole, or still waiting for its payload, whose length is known already. */
type Parsed =
  | { readonly complete: true; readonly fin: boolean; readonly opcode: number; readonly payload: Buffer; readonly length: number; readonly end: number }
  | { readonly complete: false; readonly length: number };

// One frame from the front of `buffer`: undefined until its header is there, "invalid" for one a client may not send (unmasked, or with
// reserved bits). The length is known before the payload is waited for, so a huge length closes the connection at once.
export function parseFrame(buffer: Buffer): Parsed | "invalid" | undefined {
  if (buffer.length < 2) {
    return undefined;
  }
  const first = buffer[0] ?? 0;
  const second = buffer[1] ?? 0;
  if ((first & 0x70) !== 0 || (second & 0x80) === 0) {
    return "invalid";
  }
  const header = payloadLength(buffer, second & 0x7f);
  if (header === undefined) {
    return undefined;
  }
  const { length, at } = header;
  if (buffer.length < at + 4 + length) {
    return { complete: false, length };
  }
  const maskKey = buffer.subarray(at, at + 4);
  const payload = Buffer.from(buffer.subarray(at + 4, at + 4 + length));
  for (let index = 0; index < payload.length; index++) {
    payload[index] = (payload[index] ?? 0) ^ (maskKey[index % 4] ?? 0);
  }
  return { complete: true, fin: (first & 0x80) !== 0, opcode: first & 0x0f, payload, length, end: at + 4 + length };
}

// The payload's length and where the masking key starts, from the 7-bit length and the 16 or 64 bits after it; undefined until they're there.
function payloadLength(buffer: Buffer, short: number): { readonly length: number; readonly at: number } | undefined {
  if (short < 126) {
    return { length: short, at: 2 };
  }
  if (short === 126) {
    return buffer.length < 4 ? undefined : { length: buffer.readUInt16BE(2), at: 4 };
  }
  if (buffer.length < 10) {
    return undefined;
  }
  // A length past 32 bits is past any message the broker takes.
  return { length: buffer.readUInt32BE(2) === 0 ? buffer.readUInt32BE(6) : Number.MAX_SAFE_INTEGER, at: 10 };
}

/** A server frame: unmasked, whole. */
export function frame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length;
  let head: Buffer;
  if (length < 126) {
    head = Buffer.from([0x80 | opcode, length]);
  } else if (length < 65_536) {
    head = Buffer.alloc(4);
    head.writeUInt8(0x80 | opcode, 0);
    head.writeUInt8(126, 1);
    head.writeUInt16BE(length, 2);
  } else {
    head = Buffer.alloc(10);
    head.writeUInt8(0x80 | opcode, 0);
    head.writeUInt8(127, 1);
    head.writeUInt32BE(0, 2);
    head.writeUInt32BE(length, 6);
  }
  return Buffer.concat([head, payload]);
}
