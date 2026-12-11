// The packet the listen-in's media server takes over its WebSocket ingest: one Protocol Buffers message per binary WebSocket message,
//
//   message Packet { uint32 sequenceNumber = 1; uint32 timestamp = 2; bytes payload = 5; }
//
// with 48 kHz 16-bit little-endian stereo PCM as the payload, each serialized message at most 32 KB. Only the payload is read on ingest; the
// sequence number and the timestamp (in 48 kHz samples) are filled anyway, so a packet read back says where it was. Written by hand: three
// fields don't earn a protobuf dependency.

/** The largest serialized packet the server takes. */
export const MAX_PACKET_BYTES = 32 * 1024;
/** One 20 ms frame of 48 kHz 16-bit stereo: what each packet carries. */
export const FRAME_BYTES = (48_000 / 50) * 2 * 2;

export interface SfuPacket {
  readonly sequenceNumber: number;
  readonly timestamp: number;
  readonly payload: Uint8Array;
}

function varint(value: number, out: number[]): void {
  let rest = value >>> 0;
  while (rest >= 0x80) {
    out.push((rest & 0x7f) | 0x80);
    rest >>>= 7;
  }
  out.push(rest);
}

/** One packet as protobuf bytes; zero scalars are left out, as proto3 writes them. Throws past the size limit: a bug in the caller's framing. */
export function encodeSfuPacket(packet: SfuPacket): Uint8Array {
  const head: number[] = [];
  if (packet.sequenceNumber !== 0) {
    head.push(0x08);
    varint(packet.sequenceNumber, head);
  }
  if (packet.timestamp !== 0) {
    head.push(0x10);
    varint(packet.timestamp, head);
  }
  head.push(0x2a);
  varint(packet.payload.length, head);
  const out = new Uint8Array(head.length + packet.payload.length);
  out.set(head);
  out.set(packet.payload, head.length);
  if (out.length > MAX_PACKET_BYTES) {
    throw new Error(`a packet of ${out.length} bytes is over the ${MAX_PACKET_BYTES}-byte limit`);
  }
  return out;
}

/** A cursor over protobuf bytes: varints and length-delimited fields, undefined past the end. */
class Reader {
  readonly #bytes: Uint8Array;
  at = 0;

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
  }

  get done(): boolean {
    return this.at >= this.#bytes.length;
  }

  varint(): number | undefined {
    let value = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      const byte = this.#bytes[this.at++];
      if (byte === undefined) {
        return undefined;
      }
      value += (byte & 0x7f) * 2 ** shift;
      if ((byte & 0x80) === 0) {
        return value;
      }
    }
    return undefined;
  }

  /** A field's value by its wire type: a varint (0) or length-delimited bytes (2); undefined for the others, which a packet never holds. */
  value(wire: number): number | Uint8Array | undefined {
    if (wire === 0) {
      return this.varint();
    }
    return wire === 2 ? this.field() : undefined;
  }

  field(): Uint8Array | undefined {
    const length = this.varint();
    if (length === undefined || this.at + length > this.#bytes.length) {
      return undefined;
    }
    this.at += length;
    return this.#bytes.slice(this.at - length, this.at);
  }
}

/** Reads a packet's bytes; unknown fields are skipped, as protobuf readers do. Undefined for bytes that aren't a packet. */
export function decodeSfuPacket(bytes: Uint8Array): SfuPacket | undefined {
  const reader = new Reader(bytes);
  const fields = new Map<number, number | Uint8Array>();
  while (!reader.done) {
    const tag = reader.varint();
    const value = tag === undefined ? undefined : reader.value(tag % 8);
    if (tag === undefined || value === undefined) {
      return undefined;
    }
    fields.set(Math.floor(tag / 8), value);
  }
  const number = (field: number): number => {
    const value = fields.get(field);
    return typeof value === "number" ? value >>> 0 : 0;
  };
  const payload = fields.get(5);
  return { sequenceNumber: number(1), timestamp: number(2), payload: payload instanceof Uint8Array ? payload : new Uint8Array(0) };
}

/**
 * PCM cut into 20 ms packets, numbered on from `sequence` with timestamps on from `timestamp` (in 48 kHz samples per channel), the last packet
 * shorter when the PCM doesn't fill it. Returns the packets and where the next ones carry on.
 */
export function packetize(pcm: Uint8Array, sequence: number, timestamp: number): { packets: Uint8Array[]; sequence: number; timestamp: number } {
  const packets: Uint8Array[] = [];
  let seq = sequence;
  let time = timestamp;
  for (let from = 0; from < pcm.length; from += FRAME_BYTES) {
    const payload = pcm.subarray(from, Math.min(from + FRAME_BYTES, pcm.length));
    packets.push(encodeSfuPacket({ sequenceNumber: seq, timestamp: time, payload }));
    seq = (seq + 1) >>> 0;
    time = (time + payload.length / 4) >>> 0;
  }
  return { packets, sequence: seq, timestamp: time };
}
