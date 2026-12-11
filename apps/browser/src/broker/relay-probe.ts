// How the box reaches its relay, measured at `relay_set` (the browser-box spec, rule 48) so a deployed box says what its network passes: a STUN
// binding request to the relay's host over UDP on the TURN port, and the same over each stream address the relay names, each answered or not
// within half a second, while neko starts again (about 0.3 s on the rig), so a path that drops UDP silently delays relay_set by 0.2 s at most.
// Content-free: whether each was answered and how long it took; never an address, the credential, or what the relay answered.
import { randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { relayAddress } from "@sylo/protocol/box/ops";
import { dialRelay, type RelayDial, StreamFramer, streamRelay } from "./relay-bridge.ts";

/** How long each check waits for the relay's answer. */
export const PROBE_TIMEOUT_MS = 500;
/** The TURN port every relay serves over UDP (RFC 8656). */
const TURN_UDP_PORT = 3478;
const MAGIC_COOKIE = 0x2112a442;

/** What `relay_set` answers of the relay's reach: each a time in milliseconds, or null when nothing answered in time or there is no such address. */
export interface RelayReach {
  readonly udp: number | null;
  readonly tls: number | null;
}

/** A STUN binding request (RFC 8489): no attributes, a fresh transaction id. */
export function bindingRequest(): Buffer {
  const message = Buffer.alloc(20);
  message.writeUInt16BE(0x0001, 0);
  message.writeUInt16BE(0, 2);
  message.writeUInt32BE(MAGIC_COOKIE, 4);
  randomBytes(12).copy(message, 8);
  return message;
}

/** Whether `message` answers `request`: a success or error response to a binding request, with its transaction id. */
export function answers(message: Buffer, request: Buffer): boolean {
  if (message.length < 20 || message.readUInt32BE(4) !== MAGIC_COOKIE || !message.subarray(8, 20).equals(request.subarray(8, 20))) {
    return false;
  }
  const type = message.readUInt16BE(0);
  return type === 0x0101 || type === 0x0111;
}

/** The time a binding request to `host` over UDP took to be answered, or null. */
export function probeUdp(host: string, port = TURN_UDP_PORT, timeoutMs = PROBE_TIMEOUT_MS): Promise<number | null> {
  return new Promise((resolve) => {
    const socket = createSocket("udp4");
    const request = bindingRequest();
    const started = performance.now();
    let finished = false;
    const done = (ms: number | null): void => {
      if (finished) {
        return;
      }
      finished = true;
      clearTimeout(timer);
      socket.close();
      resolve(ms);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    socket.on("message", (message) => {
      if (answers(message, request)) {
        done(Math.round(performance.now() - started));
      }
    });
    socket.on("error", () => done(null));
    socket.send(request, port, host, (error) => {
      if (error) {
        done(null);
      }
    });
  });
}

/** The time a binding request over the stream address `url` took to be answered, connection included, or null. */
export function probeStream(url: string, dial: RelayDial = dialRelay, timeoutMs = PROBE_TIMEOUT_MS): Promise<number | null> {
  const relay = streamRelay(url);
  if (relay === undefined) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const request = bindingRequest();
    const framer = new StreamFramer();
    const started = performance.now();
    const socket = dial(relay);
    let finished = false;
    const done = (ms: number | null): void => {
      if (finished) {
        return;
      }
      finished = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(ms);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    socket.on("data", (chunk: Buffer) => {
      try {
        if (framer.push(chunk).some((frame) => answers(frame, request))) {
          done(Math.round(performance.now() - started));
        }
      } catch {
        done(null);
      }
    });
    socket.on("error", () => done(null));
    socket.on("close", () => done(null));
    socket.write(request);
  });
}

/** The host of a relay address, or undefined when it isn't a relay address of rule 48's form. */
function hostOf(url: string): string | undefined {
  return relayAddress(url)?.host;
}

/** The relay's reach from the box: UDP to its first address's host, and its first stream address. */
export async function probeRelay(urls: readonly string[], dial: RelayDial = dialRelay, timeoutMs = PROBE_TIMEOUT_MS): Promise<RelayReach> {
  const host = urls.map(hostOf).find((each) => each !== undefined);
  const stream = urls.find((url) => streamRelay(url) !== undefined);
  const [udp, tls] = await Promise.all([
    host === undefined ? null : probeUdp(host, TURN_UDP_PORT, timeoutMs).catch(() => null),
    stream === undefined ? null : probeStream(stream, dial, timeoutMs).catch(() => null),
  ]);
  return { udp, tls };
}
